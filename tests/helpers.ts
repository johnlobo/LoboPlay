/** Un servidor de verdad en un puerto libre, y clientes para hablar con él. */
import type { AddressInfo } from 'node:net'
import { afterEach, expect } from 'vitest'
import { WebSocket } from 'ws'
import { catdoku } from '../src/games/catdoku/game.ts'
import { DEFAULTS, startServer, type Config } from '../src/server.ts'
import { Store } from '../src/store.ts'
import { type ClientMessage, type HomeMessage, type ServerMessage } from '../src/protocol.ts'

export const ORIGIN = 'https://catdoku.test'
export const OPTIONS = { mode: 'race', n: 6, wins: 1 }
export let running: ReturnType<typeof startServer>[] = []
afterEach(() => {
  for (const s of running) s.stop()
  running = []
})

export async function start(config: Partial<Config> = {}, store = new Store(':memory:')): Promise<string> {
  const server = startServer(
    {
      catdoku: { game: catdoku([[6, '222335222245022244011444114444111444', '352041']]), origins: [ORIGIN] },
      otro: { game: catdoku([[6, '222335222245022244011444114444111444', '352041']]), origins: ['https://otro.test'] },
    },
    { ...DEFAULTS, ...config },
    store,
    0,
    '127.0.0.1',
  )
  running.push(server)
  await new Promise((done) => server.http.once('listening', done))
  return `127.0.0.1:${(server.http.address() as AddressInfo).port}`
}

/** Un cliente que guarda lo que recibe. */
export async function open(address: string, { origin = ORIGIN, ip = '1.1.1.1', path = '/partidas/catdoku' } = {}) {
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
    send: (message: ClientMessage | HomeMessage) => ws.send(JSON.stringify(message)),
    until: <T extends ServerMessage['t']>(t: T) =>
      expect.poll(() => inbox.find((m) => m.t === t)).toBeTruthy().then(() => inbox.find((m) => m.t === t) as Extract<ServerMessage, { t: T }>),
    closed: () => expect.poll(() => closed).not.toBeNull().then(() => closed),
  }
}
