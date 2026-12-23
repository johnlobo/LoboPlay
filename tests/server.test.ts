import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { catdoku } from '../src/games/catdoku/game.ts'
import { DEFAULTS, startServer, type Config } from '../src/server.ts'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../src/protocol.ts'

const ORIGIN = 'https://catdoku.test'
const OPTIONS = { mode: 'race', n: 6, rounds: 1 }
let running: ReturnType<typeof startServer>[] = []
afterEach(() => {
  for (const s of running) s.stop()
  running = []
})

async function start(config: Partial<Config> = {}): Promise<string> {
  const server = startServer(
    {
      catdoku: { game: catdoku([[6, '222335222245022244011444114444111444', '352041']]), origins: [ORIGIN] },
      otro: { game: catdoku([[6, '222335222245022244011444114444111444', '352041']]), origins: ['https://otro.test'] },
    },
    { ...DEFAULTS, ...config },
    0,
    '127.0.0.1',
  )
  running.push(server)
  await new Promise((done) => server.http.once('listening', done))
  return `127.0.0.1:${(server.http.address() as AddressInfo).port}`
}

/** Un cliente que guarda lo que recibe. */
async function open(address: string, { origin = ORIGIN, ip = '1.1.1.1', path = '/partidas/catdoku' } = {}) {
  const ws = new WebSocket(`ws://${address}${path}`, { origin, headers: { 'x-forwarded-for': ip } })
  const inbox: ServerMessage[] = []
  let closed: number | null = null
  ws.on('message', (data) => inbox.push(JSON.parse(String(data)) as ServerMessage))
  ws.on('close', (code) => (closed = code))
  await new Promise<void>((done, fail) => {
    ws.once('open', () => done())
    ws.once('error', fail)
  })
  return {
    ws,
    inbox,
    send: (message: ClientMessage) => ws.send(JSON.stringify(message)),
    until: <T extends ServerMessage['t']>(t: T) =>
      expect.poll(() => inbox.find((m) => m.t === t)).toBeTruthy().then(() => inbox.find((m) => m.t === t) as Extract<ServerMessage, { t: T }>),
    closed: () => expect.poll(() => closed).not.toBeNull().then(() => closed),
  }
}

describe('servidor de partidas', () => {
  it('crear, entrar, cortarse y volver', async () => {
    const address = await start()
    const a = await open(address)
    a.send({ t: 'create', v: PROTOCOL, nick: 'Ana', options: OPTIONS })
    const { code } = await a.until('joined')
    const b = await open(address, { ip: '2.2.2.2' })
    b.send({ t: 'join', v: PROTOCOL, code: code.toLowerCase(), nick: 'Beto' })
    const seat = await b.until('joined')
    await expect.poll(() => (a.inbox.at(-1) as { room: { players: { nick: string }[] } }).room.players.map((p) => p.nick)).toEqual(['Ana', 'Beto'])
    // El secreto de cada uno no lo ve nadie más
    expect(JSON.stringify(a.inbox)).not.toContain(seat.token)
    b.ws.terminate()
    await expect.poll(() => (a.inbox.at(-1) as { room: { players: { online: boolean }[] } }).room.players[1].online).toBe(false)
    const back = await open(address, { ip: '2.2.2.2' })
    back.send({ t: 'resume', v: PROTOCOL, code, token: seat.token })
    expect((await back.until('joined')).you).toBe(seat.you)
    back.send({ t: 'ping' })
    await back.until('pong')
  })

  it('la misma partida en otra pestaña echa a la primera', async () => {
    const address = await start()
    const a = await open(address)
    a.send({ t: 'create', v: PROTOCOL, nick: 'Ana', options: OPTIONS })
    const { code, token } = await a.until('joined')
    const other = await open(address)
    other.send({ t: 'resume', v: PROTOCOL, code, token })
    await other.until('joined')
    expect(await a.until('error')).toEqual({ t: 'error', error: 'replaced' })
    await a.closed()
    expect((await other.until('room')).room.players[0].online).toBe(true)
  })

  it('solo entra quien viene de la web del juego', async () => {
    const address = await start()
    await expect(open(address, { origin: 'https://otra.test' })).rejects.toThrow('403')
    await expect(open(address, { path: '/partidas/__proto__' })).rejects.toThrow('404')
    // Cada juego, con su web y sus salas
    await expect(open(address, { path: '/partidas/otro' })).rejects.toThrow('403')
    const a = await open(address)
    a.send({ t: 'create', v: PROTOCOL, nick: 'Ana', options: OPTIONS })
    const { code } = await a.until('joined')
    const b = await open(address, { path: '/partidas/otro', origin: 'https://otro.test' })
    b.send({ t: 'join', v: PROTOCOL, code, nick: 'Beto' })
    expect((await b.until('error')).error).toBe('gone')
    expect((await fetch(`http://${address}/health`)).status).toBe(200)
    expect((await fetch(`http://${address}/`)).status).toBe(404)
  })

  it('limita las conexiones por IP y en total', async () => {
    const address = await start({ maxPerIp: 2, maxConnections: 3 })
    await open(address)
    const second = await open(address)
    await expect(open(address)).rejects.toThrow('429')
    await open(address, { ip: '2.2.2.2' })
    await expect(open(address, { ip: '3.3.3.3' })).rejects.toThrow('429')
    second.ws.close()
    await second.closed()
    await expect.poll(() => open(address).then(() => true, () => false)).toBe(true)
  })

  it('corta los mensajes enormes, los que no se entienden y las ráfagas', async () => {
    const address = await start()
    const bad = [
      (ws: WebSocket) => ws.send('x'.repeat(5000)),
      (ws: WebSocket) => ws.send('{'),
      (ws: WebSocket) => ws.send('[]'),
      (ws: WebSocket) => ws.send('null'),
      (ws: WebSocket) => ws.send(Buffer.from([1, 2, 3])),
      (ws: WebSocket) => ws.send('{"t":"start"}'), // sin haber entrado
      (ws: WebSocket) => {
        for (let k = 0; k < 40; k++) ws.send('{"t":"ping"}')
      },
    ]
    for (const attack of bad) {
      const c = await open(address)
      attack(c.ws)
      expect([1008, 1009]).toContain(await c.closed())
    }
    const fine = await open(address)
    fine.send({ t: 'create', v: PROTOCOL, nick: 'Ana', options: OPTIONS })
    await fine.until('joined')
  })

  it('no deja probar códigos al azar ni crear salas sin parar', async () => {
    const address = await start()
    const errors: string[] = []
    for (let k = 0; k < 17; k++) {
      const c = await open(address)
      c.send({ t: 'join', v: PROTOCOL, code: 'AAAAA', nick: 'X' })
      errors.push((await c.until('error')).error)
      await c.closed()
    }
    expect(errors.slice(0, 15)).toEqual(Array(15).fill('gone'))
    expect(errors.at(-1)).toBe('busy')
    const other = await open(address, { ip: '9.9.9.9' })
    other.send({ t: 'join', v: PROTOCOL, code: 'AAAAA', nick: 'X' })
    expect((await other.until('error')).error).toBe('gone')
    const results: string[] = []
    for (let k = 0; k < 22; k++) {
      const c = await open(address, { ip: '8.8.8.8' })
      c.send({ t: 'create', v: PROTOCOL, nick: 'X', options: OPTIONS })
      await expect.poll(() => c.inbox.length).toBeGreaterThan(0)
      results.push(c.inbox[0].t)
      c.ws.close()
      await c.closed()
    }
    expect(results.filter((t) => t === 'joined')).toHaveLength(20)
  })

  it('avisa a una app antigua y al reiniciarse', async () => {
    const address = await start()
    const old = await open(address)
    old.send({ t: 'create', v: 0, nick: 'X', options: OPTIONS })
    expect((await old.until('error')).error).toBe('version')
    const a = await open(address)
    a.send({ t: 'create', v: PROTOCOL, nick: 'Ana', options: OPTIONS })
    await a.until('joined')
    running.at(-1)!.stop()
    expect((await a.until('error')).error).toBe('restart')
  })
})
