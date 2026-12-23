import { describe, expect, it } from 'vitest'
import { BLOCK_MS, catdoku, MARATHON_MINUTES, type PackedBoard } from '../src/games/catdoku/game.ts'
import { LIVES, type MatchView, type Move, type Options } from '../src/games/catdoku/protocol.ts'
import type { RoomView as AnyRoom, ServerMessage } from '../src/protocol.ts'
import { COUNTDOWN_MS, ROUND_END_MS, Rooms, type Player, type Report } from '../src/rooms.ts'

type RoomView = AnyRoom<Options, MatchView>
const RAW = '222335222245022244011444114444111444'
// Para maratón hacen falta varios: el mismo, con los colores cambiados de número
const turn = (k: number): PackedBoard => [6, Array.from(RAW, (d) => (Number(d) + k) % 6).join(''), '352041']
const SIX = [0, 1, 2].map(turn)
// Un 8×8 cualquiera: el servidor solo mira la solución
const EIGHT: PackedBoard = [8, '0'.repeat(64), '13570246']
const CATS = Array.from('352041', (r, c) => Number(r) * 6 + c)
const WRONG = Array.from({ length: 36 }, (_, i) => i).filter((i) => !CATS.includes(i))
const BIG = Array.from(EIGHT[2], (r, c) => Number(r) * 8 + c)

function table(options: Partial<Options>, count: number) {
  let now = 1_000_000
  const reports: Report[] = []
  const rooms = new Rooms(catdoku([...SIX, EIGHT]), 10, (r) => reports.push(r))
  const room = rooms.create({ mode: 'race', n: 6, wins: 1, ...options }, now)!
  const seen: ServerMessage[][] = []
  const add = (nick: string) => {
    const box: ServerMessage[] = []
    const id = 101 + seen.length
    seen.push(box)
    return room.join(nick, (m) => box.push(structuredClone(m)), now, { id, pid: `p${id}` })
  }
  const players = Array.from({ length: count }, (_, k) => add(`J${k + 1}`))
  const t = {
    room, players, reports, add,
    now: () => now,
    pass(ms: number) {
      const end = now + ms
      while (now < end) rooms.tick((now = Math.min(end, now + 100)))
    },
    view(k: number): RoomView {
      room.flush(now)
      return (seen[k].findLast((m) => m.t === 'room') as { room: unknown }).room as RoomView
    },
    do(p: Player, move: Move) {
      room.move(p, room.round, move, now)
      room.flush(now)
    },
    solve(p: Player, cells = CATS) {
      for (const cell of cells) t.do(p, { cell })
    },
    begin() {
      room.start(players[0], now)
      t.pass(COUNTDOWN_MS)
    },
    next: () => t.pass(ROUND_END_MS + COUNTDOWN_MS),
    leave: (p: Player) => room.leave(p, now),
  }
  return t
}
const places = (r: Report) => r.players.map((p) => [p.account, p.place, p.won])

describe('ajustes', () => {
  it('cada modo tiene sus tamaños, y sin rondas se juega a una', () => {
    const { parseOptions } = catdoku([])
    expect(parseOptions({ mode: 'coop', n: 11, wins: 3 })).toEqual({ mode: 'coop', n: 11, wins: 1 })
    expect(parseOptions({ mode: 'knockout', n: 6, wins: 4 })).toEqual({ mode: 'knockout', n: 6, wins: 1 })
    expect(parseOptions({ mode: 'teams', n: 9, wins: 4 })).toEqual({ mode: 'teams', n: 9, wins: 4 })
    for (const bad of [{ mode: 'race', n: 11, wins: 1 }, { mode: 'coop', n: 6, wins: 1 }, { mode: 'marathon', n: 9, wins: 1 }, { mode: 'constructor', n: 6, wins: 1 }])
      expect(parseOptions(bad)).toBeNull()
  })
})

describe('cooperativo', () => {
  const coop = (count = 2) => {
    const t = table({ mode: 'coop', n: 8 }, count)
    t.begin()
    return t
  }

  it('todos ven los gatos y las X de todos, y ganan juntos', () => {
    const t = coop(3)
    const [a, b, c] = t.players
    t.do(a, { x: [0, 1, 2], on: true })
    t.do(b, { x: [1], on: false })
    t.do(b, { cell: BIG[0] })
    expect(t.view(2).match).toMatchObject({ xs: [0, 2], cats: [[BIG[0], b.id]], lives: LIVES, wrong: [] })
    t.do(c, { x: [BIG[0], 5], on: true }) // sobre un gato no
    expect(t.view(0).match!.xs).toEqual([0, 2, 5])
    t.solve(a, BIG.slice(1))
    expect(t.view(1)).toMatchObject({ phase: 'finished', champions: [a.id, b.id, c.id] })
    expect(t.reports[0]).toMatchObject({ mode: 'coop', size: 8 })
    expect(places(t.reports[0])).toEqual([[101, 1, true], [102, 1, true], [103, 1, true]])
    expect(t.reports[0].players.map((p) => p.score)).toEqual([7, 1, 0])
  })

  it('las vidas son de todos: el fallo que sobra acaba la partida', () => {
    const t = coop()
    const wrong = [...Array(64).keys()].filter((i) => !BIG.includes(i))
    t.do(t.players[1], { cell: BIG[0] })
    for (let k = 0; k < LIVES; k++) t.do(t.players[k % 2], { cell: wrong[k] })
    t.do(t.players[1], { cell: wrong[0] }) // ya fallada por el otro: no cuesta
    expect(t.view(0)).toMatchObject({ phase: 'playing', match: { lives: 0, wrong: expect.arrayContaining(wrong.slice(0, LIVES)) } })
    t.do(t.players[0], { cell: wrong[5] })
    expect(t.view(0)).toMatchObject({ phase: 'finished', champions: [], match: { lives: -1 } })
    expect(places(t.reports[0])).toEqual([[101, 1, false], [102, 1, false]])
  })

  it('si uno se va, el otro puede seguir; y las X raras no entran', () => {
    const t = coop()
    t.leave(t.players[0])
    expect(t.room.phase).toBe('playing')
    for (const x of [[-1], [64], [1.5], ['a'], Array(61).fill(1), 'xx', null, {}]) t.do(t.players[1], { x, on: true } as Move)
    expect(t.view(1).match!.xs).toEqual([])
    t.solve(t.players[1], BIG)
    expect(t.view(1).champions).toEqual([t.players[1].id])
    expect(places(t.reports[0])).toEqual([[101, 1, false], [102, 1, true]])
  })
})

describe('equipos', () => {
  it('no empieza hasta que son dos contra dos', () => {
    const t = table({ mode: 'teams' }, 4)
    expect(t.view(0).players.map((p) => p.team)).toEqual([0, 1, 0, 1])
    t.room.switchTeam(t.players[1], t.now())
    expect(t.view(0).ready).toBe(false)
    t.begin()
    expect(t.room.phase).toBe('lobby')
    t.room.switchTeam(t.players[0], t.now())
    expect(t.view(0).ready).toBe(true)
    t.begin()
    expect(t.room.phase).toBe('playing')
  })

  it('suman los dos, y gana el equipo entero aunque uno no ponga nada', () => {
    const t = table({ mode: 'teams', wins: 2 }, 4)
    const [a, b, c, d] = t.players
    t.begin()
    t.solve(b, CATS.slice(0, 2)) // el que más lleva, pero en el equipo que pierde
    t.solve(a, CATS.slice(2, 4))
    t.solve(c, CATS.slice(4))
    expect(t.view(0)).toMatchObject({ phase: 'roundEnd', roundWinners: [a.id, c.id] })
    t.next()
    t.solve(a)
    expect(t.view(3).champions).toEqual([a.id, c.id])
    expect(places(t.reports[0])).toEqual([[101, 1, true], [102, 3, false], [103, 1, true], [104, 3, false]])
    expect(d.points).toBe(0)
  })

  it('en empate a gatos gana el equipo que ha fallado menos', () => {
    const t = table({ mode: 'teams' }, 4)
    t.begin()
    t.do(t.players[2], { cell: WRONG[0] })
    t.solve(t.players[0], CATS.slice(0, 3))
    t.solve(t.players[1], CATS.slice(3))
    expect(t.view(0).champions).toEqual([t.players[1].id, t.players[3].id])
  })

  it('sigue mientras quede alguien en cada equipo', () => {
    const t = table({ mode: 'teams' }, 4)
    t.begin()
    t.solve(t.players[1], CATS.slice(0, 1))
    t.leave(t.players[0])
    expect(t.room.phase).toBe('playing')
    t.leave(t.players[2])
    expect(t.view(1).champions).toEqual([t.players[1].id, t.players[3].id])
  })
})

describe('maratón', () => {
  it('al completar uno sale el siguiente, el mismo para todos', () => {
    const t = table({ mode: 'marathon' }, 2)
    const [a, b] = t.players
    t.begin()
    const first = t.view(0).match!
    expect(t.view(1).match!.regions).toBe(first.regions)
    for (const cell of CATS) t.do(a, { cell, board: 0 })
    t.do(a, { cell: CATS[0], board: 0 }) // tarde: era del anterior
    expect(t.view(0).match).toMatchObject({ board: 1, cats: [] })
    expect(t.view(0).players.map((p) => p.score)).toEqual([1, 0])
    for (const cell of CATS) t.do(b, { cell, board: 0 })
    expect(t.view(1).match!.regions).toBe(t.view(0).match!.regions)
    t.do(b, { cell: CATS[0], board: 1 })
    t.pass(MARATHON_MINUTES[6] * 60_000)
    expect(t.view(0)).toMatchObject({ phase: 'finished', champions: [b.id] })
    expect(t.reports[0].players.map((p) => [p.score, p.best])).toEqual([[6, null], [7, null]])
  })

  it('saltarse un tablero cuesta unos segundos y no suma', () => {
    const t = table({ mode: 'marathon' }, 2)
    const [a] = t.players
    t.begin()
    t.do(a, { cell: CATS[0], board: 0 })
    t.do(a, { skip: 0 })
    t.do(a, { skip: 0 }) // dos toques seguidos no saltan dos
    expect(t.view(0).match).toMatchObject({ board: 1, blocked: BLOCK_MS, cats: [] })
    t.do(a, { cell: CATS[0], board: 1 })
    expect(t.view(0).match!.cats).toEqual([])
    t.pass(BLOCK_MS)
    t.do(a, { cell: CATS[0], board: 1 })
    expect(t.view(0).match!.cats).toHaveLength(1)
    expect(t.view(0).players[0].score).toBe(0)
  })
})

describe('eliminación', () => {
  it('cada ronda cae el último, que se queda mirando, hasta que gana uno', () => {
    const t = table({ mode: 'knockout' }, 4)
    const [a, b, c, d] = t.players
    t.begin()
    t.solve(d, CATS.slice(0, 3))
    t.solve(a)
    t.solve(b)
    expect(t.room.phase).toBe('playing')
    t.solve(c)
    expect(t.view(3)).toMatchObject({ phase: 'roundEnd', roundWinners: [a.id] })
    expect(t.view(3).players.map((p) => [p.playing, p.out])).toEqual([[true, 0], [true, 0], [true, 0], [false, 1]])
    const late = t.add('Tarde')
    t.next()
    expect(late.playing).toBe(false)
    t.do(d, { cell: CATS[0] })
    t.solve(c, CATS.slice(0, 2))
    expect(t.view(3).match!.cats).toEqual(CATS.slice(0, 2).map((i) => [i, c.id]))
    expect(t.view(0).match!.cats).toEqual([])
    t.leave(d) // ya estaba fuera: no cambia nada
    expect(t.room.phase).toBe('playing')
    t.solve(b)
    t.solve(a)
    t.next()
    t.solve(b)
    expect(t.view(0)).toMatchObject({ phase: 'finished', round: 3, champions: [b.id] })
    expect(places(t.reports[0])).toEqual([[101, 2, false], [102, 1, true], [103, 3, false], [104, 4, false]])
  })

  it('si se va el que faltaba por acabar, la ronda no se queda esperando', () => {
    const t = table({ mode: 'knockout' }, 4)
    const [a, b, c, d] = t.players
    t.begin()
    t.solve(a)
    t.solve(b)
    t.leave(c)
    expect(t.view(0)).toMatchObject({ phase: 'roundEnd' })
    expect(d.out).toBe(1)
    t.next()
    t.leave(a)
    expect(t.view(1).champions).toEqual([b.id])
  })

  it('si nadie pone un gato, se acaba', () => {
    const t = table({ mode: 'knockout' }, 3)
    t.begin()
    t.pass(5 * 60_000)
    expect(t.view(0)).toMatchObject({ phase: 'finished', champions: [] })
    expect(t.reports).toEqual([])
  })
})
