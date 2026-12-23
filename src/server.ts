/**
 * La parte de red: HTTP solo para /health y un WebSocket por juego, en
 * /partidas/<juego>. Aquí están los límites. Lo que llega es de cualquiera: nada se usa sin comprobar.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { cleanNick, parseCode, PROTOCOL, type ServerMessage } from './protocol.ts'
import { Limiter } from './limits.ts'
import { Rooms, type Game, type Player, type Room } from './rooms.ts'

/** Un juego y las webs que pueden conectarse a él (cabecera Origin). */
export interface Entry {
  game: Game
  origins: string[]
}

export interface Config {
  maxConnections: number
  maxPerIp: number
  /** De cada juego. */
  maxRooms: number
}

export const DEFAULTS: Config = { maxConnections: 300, maxPerIp: 16, maxRooms: 100 }

const PATH = '/partidas/'
/** El mensaje más largo de la app no llega a 200 bytes. */
const MAX_PAYLOAD = 512
const MAX_BUFFERED = 256 * 1024
const HELLO_MS = 10_000
const TICK_MS = 100
const PING_MS = 25_000

/** Caddy pone la IP real al final de X-Forwarded-For, y nadie más llega aquí. */
function ipOf(req: IncomingMessage): string {
  const header = req.headers['x-forwarded-for']
  const last = (Array.isArray(header) ? header.join(',') : header)?.split(',').at(-1)?.trim()
  const ip = last || req.socket.remoteAddress || '?'
  // Una casa tiene un /64 entero de IPv6: cuenta como una
  return ip.includes(':') && !ip.includes('.') ? ip.split(':').slice(0, 4).join(':') : ip
}

export function startServer(
  games: Record<string, Entry>,
  config: Config,
  port: number,
  host?: string,
): { http: Server; stop: () => void } {
  const lounges = new Map(
    Object.entries(games).map(([name, { game, origins }]) => [PATH + name, { origins, rooms: new Rooms(game, config.maxRooms) }]),
  )
  const perIp = new Map<string, number>()
  const creations = new Limiter(20, 10 * 60_000)
  /** Códigos equivocados: que no se puedan probar a miles. */
  const misses = new Limiter(15, 60_000)

  const http = createServer((req, res) => {
    const ok = req.method === 'GET' && req.url === '/health'
    res.writeHead(ok ? 200 : 404, { 'content-type': 'text/plain' }).end(ok ? 'ok' : '')
  })
  http.maxHeadersCount = 50
  http.headersTimeout = 10_000
  http.requestTimeout = 10_000

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false })

  http.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    const lounge = lounges.get(req.url ?? '')
    if (!lounge) return refuse('404 Not Found')
    if (!lounge.origins.includes(req.headers.origin ?? '')) return refuse('403 Forbidden')
    const ip = ipOf(req)
    if (wss.clients.size >= config.maxConnections || (perIp.get(ip) ?? 0) >= config.maxPerIp)
      return refuse('429 Too Many Requests')
    wss.handleUpgrade(req, socket, head, (ws) => connected(ws, ip, lounge.rooms))
  })

  const alive = new WeakSet<WebSocket>()

  function connected(ws: WebSocket, ip: string, rooms: Rooms): void {
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1)
    alive.add(ws)
    const rate = new Limiter(20, 2000)
    let seat: { room: Room; player: Player } | null = null
    const hello = setTimeout(() => {
      if (!seat) ws.close(1008)
    }, HELLO_MS)

    const send = (message: ServerMessage) => {
      if (ws.readyState !== WebSocket.OPEN) return
      // Quien no lee lo que se le manda no puede llenar la memoria
      if (ws.bufferedAmount > MAX_BUFFERED) return ws.terminate()
      ws.send(JSON.stringify(message))
      if (message.t === 'error') ws.close(1000)
    }

    const sit = (room: Room, player: Player) => {
      seat = { room, player }
      send({ t: 'joined', code: room.code, you: player.id, token: player.token })
      room.flush(Date.now())
    }

    const enter = (message: Record<string, unknown>, now: number) => {
      if (message.v !== PROTOCOL) return send({ t: 'error', error: 'version' })
      const nick = cleanNick(message.nick) || 'Jugador'
      if (message.t === 'create') {
        const room = creations.hit(ip, now) ? rooms.create(message.options, now) : null
        return room ? sit(room, room.join(nick, send, now)) : send({ t: 'error', error: 'busy' })
      }
      if (misses.blocked(ip, now)) return send({ t: 'error', error: 'busy' })
      const room = rooms.map.get(parseCode(message.code) ?? '')
      if (room && message.t === 'join') {
        if (room.isFull()) return send({ t: 'error', error: 'full' })
        return sit(room, room.join(nick, send, now))
      }
      const player = room && typeof message.token === 'string' ? room.resume(message.token, send, now) : null
      if (room && player) return sit(room, player)
      misses.hit(ip, now)
      send({ t: 'error', error: 'gone' })
    }

    const received = (message: Record<string, unknown>, now: number) => {
      if (message.t === 'ping') return send({ t: 'pong' })
      if (!seat) {
        if (message.t === 'create' || message.t === 'join' || message.t === 'resume') return enter(message, now)
        return ws.close(1008)
      }
      const { room, player } = seat
      if (player.send !== send) return // ya juega desde otra conexión
      if (message.t === 'move') room.move(player, message.round, message.move, now)
      else if (message.t === 'options') room.setOptions(player, message.options, now)
      else if (message.t === 'start') room.start(player, now)
      else if (message.t === 'lobby') room.backToLobby(player, now)
      else if (message.t === 'leave') {
        seat = null
        room.leave(player, now)
        ws.close(1000)
      }
      room.flush(now)
    }

    ws.on('message', (data, binary) => {
      const now = Date.now()
      if (binary || !rate.hit('', now)) return ws.close(1008)
      let message: unknown
      try {
        message = JSON.parse(String(data))
      } catch {
        return ws.close(1008)
      }
      if (!message || typeof message !== 'object' || Array.isArray(message)) return ws.close(1008)
      received(message as Record<string, unknown>, now)
    })
    ws.on('pong', () => alive.add(ws))
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      clearTimeout(hello)
      const count = (perIp.get(ip) ?? 1) - 1
      if (count > 0) perIp.set(ip, count)
      else perIp.delete(ip)
      // Si ya ha vuelto por otra conexión, el sitio es de esa
      if (seat && seat.player.send === send) {
        seat.room.disconnect(seat.player, Date.now())
        seat.room.flush(Date.now())
      }
    })
  }

  const ticker = setInterval(() => {
    for (const { rooms } of lounges.values()) rooms.tick(Date.now())
  }, TICK_MS)
  // Un móvil sin cobertura no avisa de que se va: si no contesta, fuera
  const pinger = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) ws.terminate()
      else {
        alive.delete(ws)
        ws.ping()
      }
    }
    creations.sweep(Date.now())
    misses.sweep(Date.now())
  }, PING_MS)

  http.listen(port, host)

  return {
    http,
    stop() {
      clearInterval(ticker)
      clearInterval(pinger)
      for (const { rooms } of lounges.values())
        for (const room of rooms.map.values()) for (const p of room.players) p.send?.({ t: 'error', error: 'restart' })
      wss.close()
      http.close()
    },
  }
}
