import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Bot, LEVELS } from '../src/games/catdoku/bot.ts'
import { BLOCK_MS, catdoku, type PackedBoard } from '../src/games/catdoku/game.ts'
import type { Options } from '../src/games/catdoku/protocol.ts'
import type { RoomView, ServerMessage } from '../src/protocol.ts'
import { COUNTDOWN_MS, GRACE_MS, Rooms, type Player, type Report } from '../src/rooms.ts'
import { open, OPTIONS, start } from './helpers.ts'

const BOARDS = JSON.parse(readFileSync(new URL('../src/games/catdoku/boards.json', import.meta.url), 'utf8')) as PackedBoard[]

function table(options: Partial<Options>, humans = 1) {
  let now = 1_000_000
  const reports: Report[] = []
  const rooms = new Rooms(catdoku(BOARDS), 10, (r) => reports.push(r))
  const room = rooms.create({ mode: 'race', n: 6, wins: 1, ...options }, now)!
  const add = (k: number) => room.join(`J${k}`, () => {}, now, { id: k, pid: `p${k}` })
  const players = Array.from({ length: humans }, (_, k) => add(k + 1))
  return {
    rooms, room, players, reports, add,
    now: () => now,
    bot: (level: unknown, id?: unknown, by: Player = players[0]) => room.setBot(by, level, id, now),
    bots: () => room.players.filter((p) => p.bot !== null),
    start: () => room.start(players[0], now),
    pass(ms: number, done = () => false) {
      const end = now + ms
      while (now < end && !done()) rooms.tick((now += 100))
    },
  }
}

/** Lo que tarda un bot él solo, en segundos, y sus fallos. */
function solo([n, regions, rows]: PackedBoard, level: number) {
  const solution = new Set(Array.from(rows, (r, c) => parseInt(r, 36) * n + c))
  const [cats, wrong] = [new Set<number>(), new Set<number>()]
  const bot = new Bot(n, regions, solution, level, 0, 0)
  let now = 0
  while (cats.size < n && now < 3_600_000) {
    const cell = bot.think(cats, wrong, (now += 100))
    if (cell === null) continue
    expect(cats.has(cell) || wrong.has(cell)).toBe(false)
    if (solution.has(cell)) cats.add(cell)
    else {
      wrong.add(cell)
      now += BLOCK_MS
    }
  }
  expect(cats.size).toBe(n)
  return { seconds: now / 1000, misses: wrong.size }
}
const median = (list: number[]) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)]

describe('cómo juega un bot', () => {
  it('acaba cualquier tablero, y cada nivel es más rápido que el anterior', () => {
    const boards = BOARDS.filter(([n]) => n === 7)
    const times = LEVELS.map((_, level) => median(boards.map((b) => solo(b, level).seconds)))
    for (let k = 1; k < times.length; k++) expect(times[k]).toBeLessThan(times[k - 1] * 0.8)
    // Las rondas buenas de verdad en 7×7 son de unos 40 s
    expect(times[3]).toBeGreaterThan(25)
    expect(times[3]).toBeLessThan(50)
  })

  it('el más fácil se equivoca más que el más difícil', () => {
    const boards = BOARDS.filter(([n]) => n === 6)
    const misses = (level: number) => boards.reduce((sum, b) => sum + solo(b, level).misses, 0)
    expect(misses(0)).toBeGreaterThan(misses(3) + 20)
  })
})

describe('bots en la sala', () => {
  it('solo los toca quien manda, en la espera y con un nivel que exista', () => {
    const t = table({}, 2)
    t.bot(1, undefined, t.players[1])
    for (const level of [-1, 4, 1.5, '1', null, undefined]) t.bot(level)
    expect(t.bots()).toHaveLength(0)
    t.bot(1)
    const [bot] = t.bots()
    t.bot(3, bot.id)
    expect(bot.bot).toBe(3)
    t.bot(null, t.players[1].id) // a una persona no se la quita así
    expect(t.room.players).toHaveLength(3)
    t.start()
    t.bot(null, bot.id)
    t.bot(1)
    expect(t.bots()).toEqual([bot])
  })

  it('no caben más de los del modo, y dejan el sitio a quien llega', () => {
    const t = table({ mode: 'conquest' })
    for (let k = 0; k < 6; k++) t.bot(0)
    expect(t.room.players).toHaveLength(4)
    expect(new Set(t.room.players.map((p) => p.nick)).size).toBe(4)
    expect(t.room.isFull()).toBe(false)
    t.add(2)
    expect(t.bots()).toHaveLength(2)
    expect(t.room.players).toHaveLength(4)
  })

  it('al cambiar de modo se van los que sobran, y todos si no los admite', () => {
    const t = table({}, 2)
    for (let k = 0; k < 6; k++) t.bot(0)
    t.room.setOptions(t.players[0], { mode: 'conquest', n: 6, wins: 1 }, t.now())
    expect(t.bots()).toHaveLength(2)
    t.room.setOptions(t.players[0], { mode: 'coop', n: 8, wins: 1 }, t.now())
    expect(t.bots()).toHaveLength(0)
    t.bot(0)
    expect(t.bots()).toHaveLength(0)
  })

  it('nunca mandan, y la sala se cierra si no queda nadie', () => {
    const t = table({}, 2)
    t.bot(1)
    t.room.leave(t.players[0], t.now())
    expect(t.room.host(t.now())).toBe(t.players[1].id)
    t.room.leave(t.players[1], t.now())
    t.pass(100)
    expect(t.rooms.map.size).toBe(0)
  })

  it('si se corta la conexión siguen jugando, pero no para siempre', () => {
    const t = table({ mode: 'marathon' })
    t.bot(0)
    t.start()
    t.pass(COUNTDOWN_MS)
    t.room.disconnect(t.players[0], t.now())
    t.pass(GRACE_MS - 1000)
    expect(t.rooms.map.size).toBe(1)
    t.pass(2000)
    expect(t.rooms.map.size).toBe(0)
    expect(t.reports).toEqual([])
  })
})

describe('partidas con bots', () => {
  for (const [mode, count] of [['race', 1], ['conquest', 3], ['marathon', 7], ['knockout', 2]] as const)
    it(`${mode}: juegan, alguien gana y no se guarda`, () => {
      const t = table({ mode })
      for (let k = 0; k < count; k++) t.bot(k % 4)
      t.start()
      t.pass(30 * 60_000, () => t.room.phase === 'finished')
      expect(t.room.phase).toBe('finished')
      const view = t.room.view(t.players[0], t.now())
      expect(view.champions.length).toBeGreaterThan(0)
      expect(view.champions).not.toContain(t.players[0].id)
      expect(t.reports).toEqual([])
    })

  it('eliminación: si cae la última persona, no hay que mirar a los bots', () => {
    const t = table({ mode: 'knockout' })
    for (let k = 0; k < 7; k++) t.bot(3)
    t.start()
    t.pass(10 * 60_000, () => t.room.phase !== 'countdown' && t.room.phase !== 'playing')
    expect(t.room.phase).toBe('finished')
    expect(t.room.round).toBe(1)
    expect(t.room.view(t.players[0], t.now()).champions).toHaveLength(1)
  })
})

it('crear con bots empieza sin sala de espera', async () => {
  const c = await open(await start())
  c.send({ t: 'create', v: 3, nick: 'Ana', options: OPTIONS as Options, bots: [0, 3] })
  const room = (await c.until('room')).room as RoomView
  expect(room.phase).toBe('countdown')
  expect(room.players.map((p) => p.bot)).toEqual([null, 0, 3])
  expect(c.inbox.some((m: ServerMessage) => m.t === 'error')).toBe(false)
  c.ws.close()
})
