import { describe, expect, it } from 'vitest'
import { PROTOCOL, type ServerMessage } from '../src/protocol.ts'
import { open, OPTIONS, start } from './helpers.ts'

describe('compañeros y estadísticas', () => {
  const CATS = Array.from('352041', (r, c) => Number(r) * 6 + c)
  const key = (name: string) => name.padEnd(43, '-')
  type Client = Awaited<ReturnType<typeof open>>
  type Me = Extract<ServerMessage, { t: 'me' }>
  const me = (c: Client) => c.inbox.findLast((m) => m.t === 'me') as Me | undefined

  async function home(address: string, name: string, ip: string, hidden = false) {
    const c = await open(address, { ip })
    c.send({ t: 'hello', v: PROTOCOL, key: key(name), hidden })
    await c.until('me')
    return c
  }

  /** Ana y Beto juegan una partida, que gana Ana. */
  async function match(address: string) {
    const a = await open(address, { ip: '1.1.1.1' })
    a.send({ t: 'create', v: PROTOCOL, nick: 'Ana', options: OPTIONS, key: key('ana') })
    const { code } = await a.until('joined')
    const b = await open(address, { ip: '2.2.2.2' })
    b.send({ t: 'join', v: PROTOCOL, code, nick: 'Beto', key: key('beto') })
    await b.until('joined')
    a.send({ t: 'start' })
    const phase = (p: string) =>
      expect.poll(() => (a.inbox.findLast((m) => m.t === 'room') as { room: { phase: string } }).room.phase, { timeout: 5000 }).toBe(p)
    await phase('playing')
    for (const cell of CATS) a.send({ t: 'move', round: 1, move: { cell } })
    await phase('finished')
    return { a, b, code }
  }

  it('tras jugar juntos se ven, con sus resultados, y se pueden invitar', async () => {
    const address = await start()
    const { a, b } = await match(address)
    b.send({ t: 'leave' })
    const ana = await home(address, 'ana', '1.1.1.1')
    await expect.poll(() => me(ana)?.friends[0]).toMatchObject({ nick: 'Beto', won: 1, lost: 0, state: 'off' })
    expect(me(ana)!.stats).toMatchObject({ played: 1, won: 1, score: 6 })
    const beto = await home(address, 'beto', '2.2.2.2')
    await expect.poll(() => me(ana)?.friends[0].state).toBe('on')
    // Ana sigue en la sala
    await expect.poll(() => me(beto)?.friends[0]).toMatchObject({ nick: 'Ana', won: 0, lost: 1, state: 'busy' })
    const pid = me(ana)!.friends[0].pid
    a.send({ t: 'invite', to: pid })
    a.send({ t: 'invite', to: pid }) // sin insistir
    a.send({ t: 'invite', to: 'nadie' })
    expect(await beto.until('invite')).toMatchObject({ nick: 'Ana', options: OPTIONS, pid: me(ana)!.pid })
    // La clave no la ve nadie
    expect(JSON.stringify([ana.inbox, beto.inbox, a.inbox, b.inbox])).not.toContain('ana--')
    beto.ws.close()
    await expect.poll(() => me(ana)?.friends[0].state).toBe('off')
    expect(beto.inbox.filter((m) => m.t === 'invite')).toHaveLength(1)
  }, 15_000)

  it('oculto no se ve ni recibe invitaciones; quitado, desaparece', async () => {
    const address = await start()
    const { a, b } = await match(address)
    b.send({ t: 'leave' })
    const beto = await home(address, 'beto', '2.2.2.2', true)
    const ana = await home(address, 'ana', '1.1.1.1')
    await expect.poll(() => me(ana)?.friends[0].state).toBe('off')
    a.send({ t: 'invite', to: me(ana)!.friends[0].pid })
    await new Promise((done) => setTimeout(done, 300))
    expect(beto.inbox.some((m) => m.t === 'invite')).toBe(false)
    beto.send({ t: 'hello', v: PROTOCOL, key: key('beto'), hidden: false })
    await expect.poll(() => me(ana)?.friends[0].state).toBe('on')
    ana.send({ t: 'remove', pid: me(ana)!.friends[0].pid })
    await expect.poll(() => [me(ana)?.friends, me(beto)?.friends]).toEqual([[], []])
  }, 15_000)

  it('cambiar de móvil con un código de un solo uso, y borrarlo todo', async () => {
    const address = await start()
    const { a, b } = await match(address)
    a.send({ t: 'leave' })
    b.send({ t: 'leave' })
    const old = await home(address, 'ana', '1.1.1.1')
    old.send({ t: 'link' })
    const { code } = await old.until('link')
    const fresh = await home(address, 'nuevo', '3.3.3.3')
    expect(me(fresh)).toMatchObject({ pid: null, friends: [] })
    fresh.send({ t: 'claim', code: 'AAAAAAAA' })
    expect((await fresh.until('claimed')).ok).toBe(false)
    fresh.send({ t: 'claim', code: code.toLowerCase() })
    await expect.poll(() => me(fresh)?.stats.played).toBe(1)
    const thief = await home(address, 'ladron', '4.4.4.4')
    thief.send({ t: 'claim', code })
    expect((await thief.until('claimed')).ok).toBe(false)
    const beto = await home(address, 'beto', '2.2.2.2')
    fresh.send({ t: 'wipe' })
    await fresh.until('wiped')
    await expect.poll(() => [me(fresh)?.pid, me(old)?.pid, me(beto)?.friends]).toEqual([null, null, []])
    expect(me(beto)!.stats.played).toBe(1)
  }, 15_000)

  it('sin clave se juega igual, y una app sin partidas no ocupa el sitio de las que juegan', async () => {
    const address = await start({ maxOnline: 1 })
    const a = await open(address)
    a.send({ t: 'create', v: PROTOCOL, nick: 'Ana', options: OPTIONS })
    expect((await a.until('room')).room.players[0].pid).toBeNull()
    const first = await home(address, 'ana', '1.1.1.1')
    const second = await open(address)
    second.send({ t: 'hello', v: PROTOCOL, key: key('beto'), hidden: false })
    expect((await second.until('error')).error).toBe('busy')
    first.ws.close()
    await first.closed()
    await home(address, 'beto', '1.1.1.1')
    const bad = await open(address)
    bad.send({ t: 'hello', v: PROTOCOL, key: 'corta', hidden: false })
    expect(await bad.closed()).toBe(1008)
  })
})
