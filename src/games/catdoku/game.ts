/**
 * CatDoku para varios:
 *
 * - Carrera: cada uno su tablero. Gana quien antes lo complete; si se acaba el
 *   tiempo, quien lleve más gatos.
 * - Conquista: un tablero para todos. El gato es de quien lo encuentra primero
 *   y los demás ya no lo pueden sumar. Gana quien tenga más.
 * - Equipos: conquista de dos contra dos, sumando los gatos de cada equipo.
 * - Cooperativo: un tablero grande entre todos, con las X a la vista de todos y
 *   unas vidas comunes. Se gana o se pierde a la vez.
 * - Maratón: tableros seguidos, los mismos para todos. Gana quien complete más
 *   antes de que se acabe el tiempo.
 * - Eliminación: carreras en las que cae el último, hasta que queda uno.
 *
 * Un gato equivocado deja BLOCK_MS sin poder poner más (menos en cooperativo,
 * que cuesta una vida). En los empates gana quien haya fallado menos y, si no,
 * quien llegó antes a esa cuenta.
 */
import { randomInt } from 'node:crypto'
import { Bot, BOT_NAMES } from './bot.ts'
import { BOT_LEVELS, LIVES, MAX_X, MODES, RULES, WINS, type MatchView, type Move, type Options, type Wrong } from './protocol.ts'
import type { Game, Match, Seat } from '../../rooms.ts'

/** [n, regiones por filas, fila del gato de cada columna], como en daily.json. */
export type PackedBoard = [number, string, string]

export const BLOCK_MS = 5000
const MINUTES: Record<number, number> = { 6: 5, 7: 7, 8: 10, 9: 15 }
const COOP_MINUTES: Record<number, number> = { 8: 8, 9: 12, 10: 16, 11: 20 }
export const MARATHON_MINUTES: Record<number, number> = { 6: 3, 7: 4, 8: 6 }

interface Runner extends Seat {
  cats: Set<number>
  wrong: Set<number>
  blockedUntil: number
  lastCat: number
  /** Maratón: por qué tablero va, cuántos ha completado y lo que sumó en ellos. */
  board: number
  done: number
  catsBefore: number
  missesBefore: number
}

type Result = { cats: number; done: number; misses: number; lastCat: number }

class CatdokuMatch implements Match {
  private readonly boards: PackedBoard[]
  private readonly solutions: Set<number>[]
  private readonly mode: Options['mode']
  /** Un solo tablero para todos. */
  private readonly shared: boolean
  private readonly runners: Map<number, Runner>
  private readonly started: number
  private readonly xs = new Set<number>()
  private lives: number | null
  private over = false
  private readonly bots = new Map<number, Bot>()

  constructor(boards: PackedBoard[], { mode }: Options, seats: Seat[], now: number) {
    this.boards = boards
    this.solutions = boards.map(([n, , rows]) => new Set(Array.from(rows, (r, c) => parseInt(r, 36) * n + c)))
    this.mode = mode
    this.shared = mode === 'conquest' || mode === 'teams' || mode === 'coop'
    this.lives = mode === 'coop' ? LIVES : null
    this.started = now
    this.runners = new Map(
      seats.map((seat) => [
        seat.id,
        { ...seat, cats: new Set(), wrong: new Set(), blockedUntil: 0, lastCat: 0, board: 0, done: 0, catsBefore: 0, missesBefore: 0 },
      ]),
    )
  }

  move(player: number, move: Record<string, unknown>, now: number): ReturnType<Match['move']> {
    const me = this.runners.get(player)
    if (!me || this.over) return { changed: false }
    if (move.x !== undefined) return { changed: this.mark(move.x, move.on === true) }
    if (now < me.blockedUntil) return { changed: false }
    if (move.skip !== undefined) return { changed: this.skip(me, move.skip, now) }
    const { cell } = move
    const n = this.boards[0][0]
    if (typeof cell !== 'number' || !Number.isInteger(cell) || cell < 0 || cell >= n ** 2) return { changed: false }
    // Un toque en el tablero anterior puede llegar tarde: no cuenta
    if (this.mode === 'marathon' && move.board !== me.board) return { changed: false }
    if (this.taken(me, cell) || this.failed(me).has(cell)) return { changed: false }
    if (!this.solutions[me.board].has(cell)) return this.miss(me, cell, now)
    me.cats.add(cell)
    me.lastCat = now
    this.xs.delete(cell)
    if (this.mode === 'marathon' && me.cats.size === n) {
      me.done++
      this.next(me)
    }
    return { changed: true }
  }

  think(player: number, level: number, now: number): Move | null {
    const me = this.runners.get(player)
    if (!me || this.over || now < me.blockedUntil) return null
    let bot = this.bots.get(player)
    // En maratón, cada tablero se empieza a mirar de cero
    if (!bot || bot.board !== me.board) {
      const [n, regions] = this.boards[me.board]
      bot = new Bot(n, regions, this.solutions[me.board], level, me.board, now)
      this.bots.set(player, bot)
    }
    const cell = bot.think(this.shared ? this.found() : me.cats, me.wrong, now)
    if (cell === null) return null
    return this.mode === 'marathon' ? { cell, board: me.board } : { cell }
  }

  private miss(me: Runner, cell: number, now: number): ReturnType<Match['move']> {
    me.wrong.add(cell)
    if (this.lives !== null) {
      this.lives--
      this.xs.delete(cell)
      if (this.lives < 0) this.over = true
      return { changed: true, event: { wrong: cell, blocked: 0 } satisfies Wrong }
    }
    me.blockedUntil = now + BLOCK_MS
    return { changed: false, event: { wrong: cell, blocked: BLOCK_MS } satisfies Wrong }
  }

  private mark(cells: unknown, on: boolean): boolean {
    if (this.mode !== 'coop' || !Array.isArray(cells) || cells.length > MAX_X) return false
    const n = this.boards[0][0]
    const cats = this.found()
    let changed = false
    for (const i of cells) {
      if (!Number.isInteger(i) || i < 0 || i >= n ** 2 || cats.has(i) || this.xs.has(i) === on) continue
      if (on) this.xs.add(i)
      else this.xs.delete(i)
      changed = true
    }
    return changed
  }

  private skip(me: Runner, board: unknown, now: number): boolean {
    if (this.mode !== 'marathon' || board !== me.board) return false
    this.next(me)
    me.blockedUntil = now + BLOCK_MS
    return true
  }

  private next(me: Runner): void {
    me.catsBefore += me.cats.size
    me.missesBefore += me.wrong.size
    me.cats = new Set()
    me.wrong = new Set()
    // Con cientos de tableros no se llega al final, pero por si acaso se da la vuelta
    me.board = (me.board + 1) % this.boards.length
  }

  /** Los gatos que ya tienen dueño, sea quien sea. */
  private found(): Set<number> {
    return new Set([...this.runners.values()].flatMap((r) => [...r.cats]))
  }

  private taken(me: Runner, cell: number): boolean {
    return this.shared ? this.found().has(cell) : me.cats.has(cell)
  }

  private failed(me: Runner): Set<number> {
    return this.mode === 'coop' ? new Set([...this.runners.values()].flatMap((r) => [...r.wrong])) : me.wrong
  }

  view(player: number, now: number): MatchView {
    const me = this.runners.get(player)
    // Mientras se juega, en carrera nadie ve dónde están los gatos de los demás.
    // Quien ha llegado tarde a un tablero común sí puede mirarlo, y quien está
    // eliminado mira a quien va primero.
    const [leader] = this.mode === 'knockout' && !me ? this.ranking([...this.runners.keys()]) : []
    const visible = [...this.runners.values()].filter((r) => this.shared || r === me || r.id === leader)
    const [n, regions] = this.boards[me?.board ?? 0]
    return {
      n,
      regions,
      cats: visible.flatMap((r) => [...r.cats].map((cell): [number, number] => [cell, r.id])),
      wrong: me ? [...this.failed(me)] : this.mode === 'coop' ? [...this.runners.values()].flatMap((r) => [...r.wrong]) : [],
      blocked: Math.max(0, (me?.blockedUntil ?? 0) - now),
      solution: this.over ? [...this.solutions[me?.board ?? 0]] : null,
      xs: this.mode === 'coop' ? [...this.xs] : null,
      lives: this.lives,
      board: me?.board ?? 0,
    }
  }

  score(player: number): number {
    const me = this.runners.get(player)
    return (this.mode === 'marathon' ? me?.done : me?.cats.size) ?? 0
  }

  detail(player: number): ReturnType<Match['detail']> {
    const me = this.runners.get(player)
    if (!me) return { made: 0, misses: 0, ms: null }
    // Solo se puede comparar el tiempo de quien completa él solo un tablero
    const complete = (this.mode === 'race' || this.mode === 'knockout') && me.cats.size === this.boards[0][0]
    return {
      made: me.catsBefore + me.cats.size,
      misses: me.missesBefore + me.wrong.size,
      ms: complete ? me.lastCat - this.started : null,
    }
  }

  isOver(players: number[]): boolean {
    if (this.over) return true
    const n = this.boards[0][0]
    if (this.shared) this.over = this.found().size === n
    else if (this.mode !== 'marathon') {
      // En eliminación se sigue hasta que solo falta el último
      const pending = players.filter((id) => this.runners.get(id)!.cats.size < n).length
      this.over = this.mode === 'knockout' ? pending <= 1 : pending < players.length
    }
    return this.over
  }

  stop(): void {
    this.over = true
  }

  winners(players: number[]): number[] {
    if (this.mode === 'coop') return this.found().size === this.boards[0][0] ? players : []
    const [best] = this.ranking(players)
    if (best === undefined || !this.detail(best).made) return []
    if (this.mode !== 'teams') return [best]
    const { team } = this.runners.get(best)!
    return players.filter((id) => this.runners.get(id)!.team === team)
  }

  last(players: number[]): number | null {
    return this.ranking(players).at(-1) ?? null
  }

  private result(r: Runner): Result {
    // En equipos cuenta lo de los dos, también lo de quien se haya ido
    const group = this.mode === 'teams' ? [...this.runners.values()].filter((o) => o.team === r.team) : [r]
    return {
      cats: group.reduce((sum, o) => sum + o.cats.size, 0),
      done: r.done,
      misses: group.reduce((sum, o) => sum + o.missesBefore + o.wrong.size, 0),
      lastCat: Math.max(...group.map((o) => o.lastCat)),
    }
  }

  private ranking(players: number[]): number[] {
    return players
      .map((id) => ({ id, ...this.result(this.runners.get(id)!) }))
      .sort((a, b) => b.done - a.done || b.cats - a.cats || a.misses - b.misses || a.lastCat - b.lastCat)
      .map(({ id }) => id)
  }
}

export function catdoku(boards: PackedBoard[]): Game<Options> {
  const pick = (n: number, used: Set<number>): PackedBoard => {
    const fits = boards.flatMap(([size], i) => (size === n ? [i] : []))
    let fresh = fits.filter((i) => !used.has(i))
    if (!fresh.length) {
      for (const i of fits) used.delete(i)
      fresh = fits
    }
    const chosen = fresh[randomInt(fresh.length)]
    used.add(chosen)
    return boards[chosen]
  }
  return {
    parseOptions(raw) {
      if (!raw || typeof raw !== 'object') return null
      const { mode, n, wins } = raw as Partial<Options>
      if (!MODES.some((m) => m === mode)) return null
      const { sizes, rounds } = RULES[mode!]
      if (!sizes.some((s) => s === n) || !WINS.some((w) => w === wins)) return null
      return { mode: mode!, n: n!, wins: rounds ? wins! : 1 }
    },
    minPlayers: ({ mode }) => RULES[mode].min,
    maxPlayers: ({ mode }) => RULES[mode].max,
    bots: ({ mode }) => (RULES[mode].bots ? { levels: BOT_LEVELS, names: BOT_NAMES } : null),
    format: ({ mode }) => (mode === 'coop' || mode === 'teams' || mode === 'knockout' ? mode : 'solo'),
    roundMs: ({ mode, n }) => (mode === 'coop' ? COOP_MINUTES : mode === 'marathon' ? MARATHON_MINUTES : MINUTES)[n] * 60_000,
    kind: ({ mode, n }) => ({ mode, size: n }),
    start(options, seats, used, now) {
      const first = pick(options.n, used)
      const deck = [first]
      if (options.mode === 'marathon') {
        const rest = boards.filter((b) => b[0] === options.n && b !== first)
        while (rest.length) deck.push(rest.splice(randomInt(rest.length), 1)[0])
      }
      return new CatdokuMatch(deck, options, seats, now)
    },
  }
}
