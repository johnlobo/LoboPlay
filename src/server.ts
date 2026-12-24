/**
 * La parte de red: HTTP solo para /health y un WebSocket por juego, en
 * /partidas/<juego>. Aquí están los límites. Lo que llega es de cualquiera: nada se usa sin comprobar.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { randomInt } from 'node:crypto'
import { cleanNick, CODE_ALPHABET, LINK_LENGTH, parseCode, PROTOCOL, type ServerMessage } from './protocol.ts'
import { Limiter } from './limits.ts'
import { Presence, type Session } from './presence.ts'
import { Rooms, type Game, type Player, type Room } from './rooms.ts'
import { fingerprint, type Account, type Store } from './store.ts'

/** Un juego y las webs que pueden conectarse a él (cabecera Origin). */
export interface Entry {
  game: Game
  origins: string[]
}

export interface Config {
  maxConnections: number
  /** Cada móvil usa dos: la de la app y la de la partida. */
  maxPerIp: number
  /** Apps abiertas: el resto de las conexiones queda para jugar. */
  maxOnline: number
  /** De cada juego. */
  maxRooms: number
}

export const DEFAULTS: Config = { maxConnections: 600, maxPerIp: 32, maxOnline: 300, maxRooms: 100 }

const PATH = '/partidas/'
/** El mensaje más largo de la app no llega a 200 bytes. */
const MAX_PAYLOAD = 512
const MAX_BUFFERED = 256 * 1024
const HELLO_MS = 10_000
const TICK_MS = 100
const PING_MS = 25_000
/** Los que se piden de golpe al crear la sala: el tope de verdad es el del modo. */
const MAX_BOTS = 8
const LINK_MS = 10 * 60_000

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
  store: Store,
  port: number,
  host?: string,
): { http: Server; stop: () => void } {
  const lounges = new Map(
    Object.entries(games).map(([name, { game, origins }]) => {
      const presence = new Presence(name, store)
      const rooms = new Rooms(game, config.maxRooms, (report) => {
        try {
          store.record(name, report, Date.now())
        } catch (e) {
          // La partida sigue: solo se pierde este resultado
          console.error('No se ha podido guardar una partida:', e)
        }
        for (const { account } of report.players) presence.reload(account)
      })
      return [PATH + name, { origins, rooms, presence }]
    }),
  )
  type Lounge = typeof lounges extends Map<string, infer L> ? L : never
  const perIp = new Map<string, number>()
  const creations = new Limiter(20, 10 * 60_000)
  /** Códigos equivocados: que no se puedan probar a miles. */
  const misses = new Limiter(15, 60_000)
  /** Jugadores nuevos: que nadie llene la base de datos. */
  const newcomers = new Limiter(20, 60 * 60_000)
  const invites = new Limiter(1, 10_000)
  /** Códigos para cambiar de móvil. */
  const links = new Map<string, { account: number; until: number }>()
  let online = 0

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
    wss.handleUpgrade(req, socket, head, (ws) => connected(ws, ip, lounge))
  })

  const alive = new WeakSet<WebSocket>()

  function connected(ws: WebSocket, ip: string, { rooms, presence }: Lounge): void {
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1)
    alive.add(ws)
    const rate = new Limiter(20, 2000)
    let seat: { room: Room; player: Player } | null = null
    let session: Session | null = null
    const hello = setTimeout(() => {
      if (!seat && !session) ws.close(1008)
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
      if (player.account) presence.changed(player.account.id)
    }

    const identify = (key: unknown, nick: string, now: number): Account | null => {
      const hash = fingerprint(key)
      if (!hash) return null
      try {
        const known = store.find(hash)
        if (known) store.seen(known.id, now, nick)
        return known ?? (newcomers.hit(ip, now) ? store.create(hash, nick, now) : null)
      } catch (e) {
        console.error('No se ha podido guardar un jugador:', e)
        return null
      }
    }

    const enter = (message: Record<string, unknown>, now: number) => {
      if (message.v !== PROTOCOL) return send({ t: 'error', error: 'version' })
      const nick = cleanNick(message.nick) || 'Jugador'
      if (message.t === 'create') {
        const room = creations.hit(ip, now) ? rooms.create(message.options, now) : null
        if (!room) return send({ t: 'error', error: 'busy' })
        const player = room.join(nick, send, now, identify(message.key, nick, now))
        if (Array.isArray(message.bots) && message.bots.length) {
          for (const level of message.bots.slice(0, MAX_BOTS)) room.setBot(player, level, undefined, now)
          room.start(player, now)
        }
        return sit(room, player)
      }
      if (misses.blocked(ip, now)) return send({ t: 'error', error: 'busy' })
      const room = rooms.map.get(parseCode(message.code) ?? '')
      if (room && message.t === 'join') {
        const account = identify(message.key, nick, now)
        const back = room.players.some((p) => account && p.account?.id === account.id && !p.send)
        if (room.isFull() && !back) return send({ t: 'error', error: 'full' })
        return sit(room, room.join(nick, send, now, account))
      }
      const player = room && typeof message.token === 'string' ? room.resume(message.token, send, now) : null
      if (room && player) return sit(room, player)
      misses.hit(ip, now)
      send({ t: 'error', error: 'gone' })
    }

    const greet = (message: Record<string, unknown>, now: number) => {
      const hash = fingerprint(message.key)
      if (message.v !== PROTOCOL) return send({ t: 'error', error: 'version' })
      if (!hash) return ws.close(1008)
      if (!session) {
        if (online >= config.maxOnline) return send({ t: 'error', error: 'busy' })
        online++
      } else presence.leave(session)
      session = { send, hash, hidden: message.hidden === true, account: null }
      presence.enter(session, now)
    }

    /** La conexión de la app: lo suyo, sus compañeros y cambiar de móvil. */
    const atHome = (me: Session, message: Record<string, unknown>, now: number) => {
      if (message.t === 'hello') return greet(message, now)
      if (message.t === 'claim') {
        const code = parseCode(message.code, LINK_LENGTH)
        const link = code && !misses.blocked(ip, now) ? links.get(code) : undefined
        if (!code || !link || link.until < now) {
          misses.hit(ip, now)
          return send({ t: 'claimed', ok: false })
        }
        links.delete(code)
        const before = me.account
        store.adopt(me.hash, link.account)
        if (before !== null && before !== link.account) presence.reenter(before, now)
        else presence.enter(me, now)
        presence.reload(link.account)
        return send({ t: 'claimed', ok: true })
      }
      const id = me.account
      if (id === null) {
        // Sin partidas no hay nada que borrar ni que llevarse
        if (message.t === 'wipe') send({ t: 'wiped' })
        return
      }
      if (message.t === 'link') {
        for (const [code, link] of links) if (link.account === id || link.until < now) links.delete(code)
        const code = Array.from({ length: LINK_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')
        links.set(code, { account: id, until: now + LINK_MS })
        send({ t: 'link', code, left: LINK_MS })
      } else if (message.t === 'remove') {
        const friend = presence.friend(id, message.pid)
        if (!friend) return
        store.remove(id, friend.id)
        presence.reload(id)
        presence.reload(friend.id)
      } else if (message.t === 'wipe') {
        store.wipe(id)
        for (const [code, link] of links) if (link.account === id) links.delete(code)
        send({ t: 'wiped' })
        presence.reenter(id, now)
      }
    }

    const invite = ({ room, player }: { room: Room; player: Player }, to: unknown, now: number) => {
      const from = player.account
      const friend = from && presence.friend(from.id, to)
      if (!from || !friend || !invites.hit(`${from.id}>${friend.id}`, now)) return
      if (rooms.busy().has(friend.id)) return
      presence.notify(from.id, friend, { t: 'invite', pid: from.pid, nick: player.nick, code: room.code, options: room.options })
    }

    const received = (message: Record<string, unknown>, now: number) => {
      if (message.t === 'ping') return send({ t: 'pong' })
      if (session) return atHome(session, message, now)
      if (!seat) {
        if (message.t === 'hello') return greet(message, now)
        if (message.t === 'create' || message.t === 'join' || message.t === 'resume') return enter(message, now)
        return ws.close(1008)
      }
      const { room, player } = seat
      if (player.send !== send) return // ya juega desde otra conexión
      if (message.t === 'move') room.move(player, message.round, message.move, now)
      else if (message.t === 'options') room.setOptions(player, message.options, now)
      else if (message.t === 'start') room.start(player, now)
      else if (message.t === 'team') room.switchTeam(player, now)
      else if (message.t === 'bot') room.setBot(player, message.level, message.id, now)
      else if (message.t === 'lobby') room.backToLobby(player, now)
      else if (message.t === 'invite') invite(seat, message.to, now)
      else if (message.t === 'leave') {
        seat = null
        room.leave(player, now)
        if (player.account) presence.changed(player.account.id)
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
      try {
        received(message as Record<string, unknown>, now)
      } catch (e) {
        // Un fallo con uno no puede tirar las partidas de los demás
        console.error(e)
        ws.close(1011)
      }
    })
    ws.on('pong', () => alive.add(ws))
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      clearTimeout(hello)
      const count = (perIp.get(ip) ?? 1) - 1
      if (count > 0) perIp.set(ip, count)
      else perIp.delete(ip)
      if (session) {
        online--
        presence.leave(session)
      }
      // Si ya ha vuelto por otra conexión, el sitio es de esa
      if (seat && seat.player.send === send) {
        seat.room.disconnect(seat.player, Date.now())
        seat.room.flush(Date.now())
        if (seat.player.account) presence.changed(seat.player.account.id)
      }
    })
  }

  const ticker = setInterval(() => {
    for (const { rooms, presence } of lounges.values()) {
      rooms.tick(Date.now())
      presence.flush(() => rooms.busy())
    }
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
    newcomers.sweep(Date.now())
    invites.sweep(Date.now())
  }, PING_MS)

  http.listen(port, host)

  return {
    http,
    stop() {
      clearInterval(ticker)
      clearInterval(pinger)
      for (const { rooms } of lounges.values())
        for (const room of rooms.map.values()) for (const p of room.players) p.send?.({ t: 'error', error: 'restart' })
      for (const ws of wss.clients) ws.close(1012)
      wss.close()
      http.close()
    },
  }
}
