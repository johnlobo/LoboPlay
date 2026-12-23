import { describe, expect, it } from 'vitest'
import { BLOCK_MS, catdoku, type PackedBoard } from '../src/games/catdoku/game.ts'
import { COUNTDOWN_MS, GRACE_MS, HOST_GRACE_MS, IDLE_MS, LOBBY_GRACE_MS, ROUND_END_MS, Rooms, type Player, type Report } from '../src/rooms.ts'
import type { MatchView, Options } from '../src/games/catdoku/protocol.ts'
import { cleanNick, parseCode, type RoomView as AnyRoom, type ServerMessage } from '../src/protocol.ts'

type RoomView = AnyRoom<Options, MatchView>

// Dos tableros de verdad (los primeros retos): solución = fila del gato de cada columna
const BOARDS: PackedBoard[] = [
  [6, '222335222245022244011444114444111444', '352041'],
  [7, '0044444044444422444552223556222355622335551133355', '1635024'],
]
const solution = ([n, , rows]: PackedBoard) => Array.from(rows, (r, c) => Number(r) * n + c)
const CATS = solution(BOARDS[0])
const WRONG = Array.from({ length: 36 }, (_, i) => i).filter((i) => !CATS.includes(i))

/** Una sala con su reloj y lo último que ha visto cada uno. */
function table(options: Partial<Options>, count: number) {
  let now = 1_000_000
  const reports: Report[] = []
  const rooms = new Rooms(catdoku(BOARDS), 10, (r) => reports.push(r))
  const room = rooms.create({ mode: 'race', n: 6, wins: 1, ...options }, now)!
  const seen: ServerMessage[][] = []
  const add = (nick: string) => {
    const box: ServerMessage[] = []
    seen.push(box)
    const id = 100 + seen.length
    return room.join(nick, (m) => box.push(structuredClone(m)), now, { id, pid: `p${id}` })
  }
  const players = Array.from({ length: count }, (_, k) => add(`J${k + 1}`))
  const t = {
    rooms,
    reports,
    room,
    players,
    add,
    now: () => now,
    pass(ms: number) {
      // a pasos, como el reloj del servidor
      const end = now + ms
      while (now < end) {
        now = Math.min(end, now + 100)
        rooms.tick(now)
      }
    },
    view(k: number): RoomView {
      room.flush(now)
      return (seen[k].findLast((m) => m.t === 'room') as { room: unknown }).room as RoomView
    },
    last: (k: number) => seen[k].at(-1),
    cat(p: Player, cell: number, round = room.round) {
      room.move(p, round, { cell }, now)
      room.flush(now)
    },
    begin() {
      room.start(players[0], now)
      t.pass(COUNTDOWN_MS)
    },
    drop: (p: Player) => room.disconnect(p, now),
  }
  return t
}

describe('carrera', () => {
  it('el tablero no se ve hasta que acaba la cuenta atrás', () => {
    const t = table({}, 2)
    t.room.start(t.players[0], t.now())
    expect(t.view(1)).toMatchObject({ phase: 'countdown', match: null, round: 1, left: COUNTDOWN_MS })
    t.pass(COUNTDOWN_MS)
    expect(t.view(1)).toMatchObject({ phase: 'playing', match: { n: 6, regions: BOARDS[0][1], cats: [], solution: null } })
  })

  it('de los rivales se sabe cuántos gatos llevan, pero no dónde', () => {
    const t = table({}, 2)
    t.begin()
    t.cat(t.players[0], CATS[0])
    t.cat(t.players[0], CATS[1])
    t.cat(t.players[1], CATS[0])
    expect(t.view(1).players.map((p) => p.score)).toEqual([2, 1])
    expect(t.view(1).match!.cats).toEqual([[CATS[0], t.players[1].id]])
    expect(JSON.stringify(t.view(1))).not.toContain('token')
  })

  it('gana quien antes completa el tablero', () => {
    const t = table({}, 3)
    t.begin()
    for (const cell of CATS.slice(1)) t.cat(t.players[0], cell)
    for (const cell of CATS) t.cat(t.players[1], cell)
    const view = t.view(0)
    expect(view).toMatchObject({ phase: 'finished', roundWinners: [t.players[1].id], champions: [t.players[1].id] })
    expect(view.match!.solution!.toSorted()).toEqual(CATS.toSorted())
    t.cat(t.players[0], CATS[0]) // tarde
    expect(t.view(0).players[0].score).toBe(5)
  })

  it('al acabarse el tiempo gana quien lleva más, y nadie si nadie ha puesto ninguno', () => {
    const t = table({}, 2)
    t.begin()
    t.cat(t.players[1], CATS[3])
    t.pass(5 * 60_000)
    expect(t.view(0)).toMatchObject({ phase: 'finished', champions: [t.players[1].id] })
    const empty = table({}, 2)
    empty.begin()
    empty.pass(5 * 60_000)
    expect(empty.view(0)).toMatchObject({ phase: 'finished', roundWinners: [], champions: [] })
  })
})

describe('conquista', () => {
  it('el gato es de quien llega primero, y todos lo ven', () => {
    const t = table({ mode: 'conquest' }, 2)
    t.begin()
    t.cat(t.players[1], CATS[0])
    t.cat(t.players[0], CATS[0]) // ya no cuenta, ni castiga
    t.cat(t.players[0], CATS[1])
    expect(t.view(0).match!.cats).toEqual([[CATS[1], t.players[0].id], [CATS[0], t.players[1].id]])
    expect(t.view(0).match!.wrong).toEqual([])
    expect(t.view(0).players.map((p) => p.score)).toEqual([1, 1])
  })

  it('acaba con el último gato; si empatan, gana quien ha fallado menos', () => {
    const t = table({ mode: 'conquest' }, 2)
    t.begin()
    t.cat(t.players[0], WRONG[0])
    t.pass(BLOCK_MS)
    CATS.forEach((cell, k) => t.cat(t.players[k % 2 ? 1 : 0], cell))
    expect(t.view(0)).toMatchObject({ phase: 'finished', roundWinners: [t.players[1].id] })
  })

  it('si empatan también en fallos, gana quien llegó antes a esa cuenta', () => {
    const t = table({ mode: 'conquest' }, 2)
    t.begin()
    CATS.forEach((cell, k) => {
      t.pass(100)
      t.cat(t.players[k < 3 ? 1 : 0], cell)
    })
    expect(t.view(0).roundWinners).toEqual([t.players[1].id])
  })
})

describe('gato equivocado', () => {
  it('bloquea unos segundos, solo a quien falla y solo se lo dice a él', () => {
    const t = table({ mode: 'conquest' }, 2)
    t.begin()
    t.view(1)
    t.cat(t.players[0], WRONG[0])
    expect(t.last(0)).toEqual({ t: 'event', event: { wrong: WRONG[0], blocked: BLOCK_MS } })
    expect(t.last(1)).toMatchObject({ t: 'room' })
    t.cat(t.players[0], CATS[0])
    t.cat(t.players[1], CATS[1])
    expect(t.view(0).players.map((p) => p.score)).toEqual([0, 1])
    expect(t.view(0).match).toMatchObject({ wrong: [WRONG[0]], blocked: BLOCK_MS })
    t.pass(BLOCK_MS)
    t.cat(t.players[0], CATS[0])
    expect(t.view(0).players.map((p) => p.score)).toEqual([1, 1])
  })

  it('no hace caso a casillas que no existen ni a jugadas de otra ronda', () => {
    const t = table({}, 2)
    t.begin()
    for (const cell of [-1, 36, 1.5, '3', null, NaN]) t.room.move(t.players[0], 1, { cell }, t.now())
    for (const move of [null, 7, 'x', [], {}]) t.room.move(t.players[0], 1, move, t.now())
    t.cat(t.players[0], CATS[0], 2)
    expect(t.view(0).match).toMatchObject({ cats: [], wrong: [], blocked: 0 })
  })
})

describe('rondas', () => {
  const win = (t: ReturnType<typeof table>, k: number) => CATS.forEach((cell) => t.cat(t.players[k], cell))

  it('gana la partida quien antes gane las rondas pedidas', () => {
    for (const wins of [1, 2, 3, 4]) {
      const t = table({ wins }, 3)
      t.begin()
      // antes de que el primero llegue, los otros se quedan a una
      const order = [...Array(wins - 1).fill(1), ...Array(wins - 1).fill(2), ...Array(wins).fill(0)] as number[]
      order.forEach((k, i) => {
        win(t, k)
        const last = i === order.length - 1
        expect(t.view(0)).toMatchObject({
          phase: last ? 'finished' : 'roundEnd',
          round: i + 1,
          roundWinners: [t.players[k].id],
          champions: last ? [t.players[0].id] : [],
        })
        if (last) return
        t.pass(ROUND_END_MS)
        expect(t.view(0)).toMatchObject({ phase: 'countdown', round: i + 2, match: null })
        t.pass(COUNTDOWN_MS)
      })
      expect(t.view(0).players.map((p) => p.points)).toEqual([wins, wins - 1, wins - 1])
    }
  })

  it('una ronda en la que nadie pone un gato acaba la partida: gana quien vaya por delante', () => {
    const t = table({ wins: 4 }, 2)
    t.begin()
    win(t, 1)
    t.pass(ROUND_END_MS + COUNTDOWN_MS + 5 * 60_000)
    expect(t.view(0)).toMatchObject({ phase: 'finished', round: 2, roundWinners: [], champions: [t.players[1].id] })
  })

  it('la revancha empieza de cero, y se puede volver a los ajustes', () => {
    const t = table({}, 2)
    t.begin()
    win(t, 0)
    t.room.start(t.players[1], t.now()) // no manda
    expect(t.view(0).phase).toBe('finished')
    t.room.start(t.players[0], t.now())
    expect(t.view(0)).toMatchObject({ phase: 'countdown', round: 1, champions: [] })
    expect(t.view(0).players.map((p) => p.points)).toEqual([0, 0])
    t.pass(COUNTDOWN_MS)
    win(t, 1)
    t.room.backToLobby(t.players[0], t.now())
    expect(t.view(0)).toMatchObject({ phase: 'lobby', match: null })
  })
})

describe('la sala', () => {
  it('hacen falta dos y solo empieza quien manda', () => {
    const t = table({}, 1)
    t.room.start(t.players[0], t.now())
    expect(t.view(0).phase).toBe('lobby')
    const b = t.add('B')
    t.room.start(b, t.now())
    expect(t.view(0).phase).toBe('lobby')
    t.room.start(t.players[0], t.now())
    expect(t.view(0).phase).toBe('countdown')
  })

  it('cada uno tiene su color, y el que queda libre se reaprovecha', () => {
    const t = table({}, 3)
    expect(t.players.map((p) => p.color)).toEqual([0, 1, 2])
    t.room.leave(t.players[1], t.now())
    expect(t.add('Nuevo').color).toBe(1)
  })

  it('no deja pasar a conquista con más jugadores de los que caben', () => {
    const t = table({}, 5)
    t.room.setOptions(t.players[0], { mode: 'conquest', n: 6, wins: 1 }, t.now())
    expect(t.view(0).options.mode).toBe('race')
    t.room.setOptions(t.players[0], { mode: 'race', n: 9, wins: 4 }, t.now())
    t.room.setOptions(t.players[1], { mode: 'race', n: 6, wins: 1 }, t.now())
    t.room.setOptions(t.players[0], { mode: 'race', n: 40, wins: 4 }, t.now())
    expect(t.view(0).options).toEqual({ mode: 'race', n: 9, wins: 4 })
  })

  it('quien vuelve a tiempo recupera su sitio y su tablero', () => {
    const t = table({}, 3)
    t.begin()
    t.cat(t.players[0], CATS[2])
    t.drop(t.players[0])
    t.pass(GRACE_MS - 1000)
    expect(t.view(1).players[0]).toMatchObject({ online: false, score: 1 })
    const box: ServerMessage[] = []
    expect(t.room.resume('otro', (m) => box.push(m), t.now())).toBeNull()
    expect(t.room.resume(t.players[0].token, (m) => box.push(m), t.now())).toBe(t.players[0])
    t.room.flush(t.now())
    expect(box.at(-1)).toMatchObject({ t: 'room', room: { match: { cats: [[CATS[2], t.players[0].id]] } } })
  })

  it('si con la partida en marcha queda uno solo, gana', () => {
    const t = table({}, 2)
    t.begin()
    t.drop(t.players[0])
    t.pass(GRACE_MS)
    expect(t.view(1)).toMatchObject({ phase: 'finished', champions: [t.players[1].id] })
    const left = table({ wins: 3 }, 2)
    left.begin()
    left.room.leave(left.players[1], left.now())
    expect(left.view(0)).toMatchObject({ phase: 'finished', champions: [left.players[0].id] })
  })

  it('si quien manda se corta, pasa a otro, y al volver manda de nuevo', () => {
    const t = table({}, 2)
    t.drop(t.players[0])
    expect(t.view(1).host).toBe(t.players[0].id)
    t.pass(HOST_GRACE_MS)
    expect(t.view(1).host).toBe(t.players[1].id)
    t.room.resume(t.players[0].token, () => {}, t.now())
    expect(t.view(1).host).toBe(t.players[0].id)
  })

  it('quien llega con la partida empezada juega desde la ronda siguiente', () => {
    const t = table({ wins: 3, mode: 'race' }, 2)
    t.begin()
    const late = t.add('Tarde')
    t.cat(late, CATS[0])
    expect(t.view(2).players[2]).toMatchObject({ playing: false, score: 0 })
    expect(t.view(2).match!.cats).toEqual([])
    CATS.forEach((cell) => t.cat(t.players[0], cell))
    t.pass(ROUND_END_MS + COUNTDOWN_MS)
    t.cat(late, CATS[0])
    expect(t.view(2).players[2]).toMatchObject({ playing: true, score: 1 })
  })

  it('se borra sin nadie o sin actividad, pero no en plena partida', () => {
    const t = table({}, 2)
    t.players.forEach(t.drop)
    t.pass(LOBBY_GRACE_MS)
    expect(t.rooms.map.size).toBe(0)
    const idle = table({ n: 7 }, 2)
    idle.pass(IDLE_MS - 1000)
    expect(idle.rooms.map.size).toBe(1)
    idle.pass(1000)
    expect(idle.rooms.map.size).toBe(0)
    expect(idle.last(0)).toEqual({ t: 'error', error: 'gone' })
  })

  it('hay un máximo de salas, y no se crean con ajustes raros', () => {
    const rooms = new Rooms(catdoku(BOARDS), 2)
    const options = { mode: 'race', n: 6, wins: 1 }
    for (const bad of [null, 'x', {}, { ...options, n: 5 }, { ...options, mode: '__proto__' }, { ...options, wins: '1' }, { ...options, wins: 5 }, { mode: 'race', n: 6, rounds: 1 }])
      expect(rooms.create(bad, 0)).toBeNull()
    expect(rooms.create(options, 0)).not.toBeNull()
    expect(rooms.create(options, 0)).not.toBeNull()
    expect(rooms.create(options, 0)).toBeNull()
  })
})

describe('códigos y apodos', () => {
  it('el código se acepta como lo escribe la gente', () => {
    expect(parseCode(' k7p-qm ')).toBe('K7PQM')
    for (const bad of ['K7PQ', 'K7PQMM', 'K7PQ0', '', null, 5, 'K7PQM'.repeat(9)]) expect(parseCode(bad)).toBeNull()
  })

  it('el apodo se limpia y se acorta', () => {
    expect(cleanNick('  Peña   López ')).toBe('Peña López')
    expect(cleanNick('<b>Miau</b>\u202e\u0000')).toBe('bMiaub')
    expect(cleanNick('x'.repeat(50))).toHaveLength(12)
    expect(cleanNick('🐱')).toBe('')
    expect(cleanNick({})).toBe('')
  })
})

describe('lo que se guarda de cada partida', () => {
  it('rondas, gatos, fallos, puesto y mejor tiempo', () => {
    const t = table({ wins: 2 }, 2)
    const [a, b] = t.players
    t.begin()
    t.cat(b, CATS[0])
    t.cat(b, WRONG[0])
    t.pass(20_000)
    for (const c of CATS) t.cat(a, c)
    t.pass(ROUND_END_MS + COUNTDOWN_MS)
    t.pass(9000)
    for (const c of CATS) t.cat(a, c)
    expect(t.reports).toEqual([
      {
        mode: 'race',
        size: 6,
        players: [
          { account: 101, place: 1, won: true, rounds: 2, roundsWon: 2, score: 12, misses: 0, best: 9000 },
          { account: 102, place: 2, won: false, rounds: 2, roundsWon: 0, score: 1, misses: 1, best: null },
        ],
      },
    ])
  })

  it('irse a media partida es perderla, aunque se fuera ganando', () => {
    const t = table({}, 2)
    t.begin()
    t.cat(t.players[0], CATS[0])
    t.room.leave(t.players[0], t.now())
    expect(t.reports).toHaveLength(1)
    expect(t.reports[0].players).toMatchObject([
      { account: 101, place: 2, won: false, score: 1 },
      { account: 102, place: 1, won: true, score: 0 },
    ])
  })

  it('no se apunta si nadie ha puesto un gato', () => {
    const t = table({}, 2)
    t.begin()
    t.room.leave(t.players[0], t.now())
    expect(t.view(1).phase).toBe('finished')
    expect(t.reports).toEqual([])
  })

  it('en conquista no hay mejor tiempo, y un empate no lo gana nadie', () => {
    const t = table({ mode: 'conquest' }, 3)
    t.begin()
    CATS.forEach((c, k) => t.cat(t.players[k % 2], c))
    expect(t.reports[0].players.map((p) => p.best)).toEqual([null, null, null])
    expect(t.reports[0].players.map((p) => p.place)).toEqual([1, 2, 3])
  })

  it('cada revancha es otra partida', () => {
    const t = table({}, 2)
    for (let k = 0; k < 2; k++) {
      t.begin()
      for (const c of CATS) t.cat(t.players[1], c)
    }
    expect(t.reports.map((r) => r.players.map((p) => p.score))).toEqual([[0, 6], [0, 6]])
  })

  it('quien se corta y entra con el código recupera su sitio; dos móviles suyos a la vez, no', () => {
    const t = table({}, 2)
    const me = { id: 102, pid: 'p102' }
    const twin = t.room.join('Yo', () => {}, t.now(), me)
    expect(twin.account).toBeNull()
    t.room.leave(twin, t.now())
    t.drop(t.players[1])
    expect(t.room.join('Yo', () => {}, t.now(), me)).toBe(t.players[1])
    expect(t.room.players).toHaveLength(2)
  })
})
