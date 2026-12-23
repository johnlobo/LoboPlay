/**
 * CatDoku para varios:
 *
 * - Carrera: cada uno su tablero. Gana quien antes lo complete; si se acaba el
 *   tiempo, quien lleve más gatos.
 * - Conquista: un tablero para todos. El gato es de quien lo encuentra primero
 *   y los demás ya no lo pueden sumar. Gana quien tenga más.
 *
 * Un gato equivocado deja BLOCK_MS sin poder poner más. En los empates gana
 * quien haya fallado menos y, si no, quien llegó antes a esa cuenta.
 */
import { randomInt } from 'node:crypto'
import { MAX_PLAYERS, MODES, SIZES, WINS, type MatchView, type Options, type Wrong } from './protocol.ts'
import type { Game, Match } from '../../rooms.ts'

/** [n, regiones por filas, fila del gato de cada columna], como en daily.json. */
export type PackedBoard = [number, string, string]

export const BLOCK_MS = 5000
const MINUTES: Record<number, number> = { 6: 5, 7: 7, 8: 10, 9: 15 }

interface Runner {
  cats: Set<number>
  wrong: Set<number>
  blockedUntil: number
  lastCat: number
}

class CatdokuMatch implements Match {
  private readonly n: number
  private readonly regions: string
  private readonly solution: Set<number>
  private readonly shared: boolean
  private readonly runners: Map<number, Runner>
  private readonly started: number
  private over = false

  constructor([n, regions, rows]: PackedBoard, options: Options, players: number[], now: number) {
    this.n = n
    this.started = now
    this.regions = regions
    this.solution = new Set(Array.from(rows, (r, c) => Number(r) * n + c))
    this.shared = options.mode === 'conquest'
    this.runners = new Map(
      players.map((id) => [id, { cats: new Set(), wrong: new Set(), blockedUntil: 0, lastCat: 0 }]),
    )
  }

  move(player: number, { cell }: Record<string, unknown>, now: number): ReturnType<Match['move']> {
    const me = this.runners.get(player)
    if (!me || this.over || typeof cell !== 'number' || !Number.isInteger(cell) || cell < 0 || cell >= this.n ** 2)
      return { changed: false }
    if (now < me.blockedUntil || this.taken(me, cell) || me.wrong.has(cell)) return { changed: false }
    if (!this.solution.has(cell)) {
      me.wrong.add(cell)
      me.blockedUntil = now + BLOCK_MS
      return { changed: false, event: { wrong: cell, blocked: BLOCK_MS } satisfies Wrong }
    }
    me.cats.add(cell)
    me.lastCat = now
    const found = this.shared ? [...this.runners.values()].reduce((sum, r) => sum + r.cats.size, 0) : me.cats.size
    this.over = found === this.n
    return { changed: true }
  }

  private taken(me: Runner, cell: number): boolean {
    return this.shared ? [...this.runners.values()].some((r) => r.cats.has(cell)) : me.cats.has(cell)
  }

  view(player: number, now: number): MatchView {
    const me = this.runners.get(player)
    // En carrera nadie ve dónde están los gatos de los demás. Quien ha llegado
    // tarde a una conquista sí puede mirarla.
    const visible = [...this.runners].filter(([id]) => this.shared || id === player)
    return {
      n: this.n,
      regions: this.regions,
      cats: visible.flatMap(([id, r]) => [...r.cats].map((cell): [number, number] => [cell, id])),
      wrong: [...(me?.wrong ?? [])],
      blocked: Math.max(0, (me?.blockedUntil ?? 0) - now),
      solution: this.over ? [...this.solution] : null,
    }
  }

  score(player: number): number {
    return this.runners.get(player)?.cats.size ?? 0
  }

  detail(player: number): ReturnType<Match['detail']> {
    const me = this.runners.get(player)
    // Solo se puede comparar el tiempo de quien completa él solo el tablero
    const complete = !this.shared && me?.cats.size === this.n
    return { misses: me?.wrong.size ?? 0, ms: complete ? me.lastCat - this.started : null }
  }

  isOver(): boolean {
    return this.over
  }

  stop(): void {
    this.over = true
  }

  winner(players: number[]): number | null {
    const ranking = players
      .map((id) => ({ id, ...this.runners.get(id)! }))
      .filter((r) => r.cats.size > 0)
      .sort((a, b) => b.cats.size - a.cats.size || a.wrong.size - b.wrong.size || a.lastCat - b.lastCat)
    return ranking[0]?.id ?? null
  }
}

export function catdoku(boards: PackedBoard[]): Game<Options> {
  return {
    parseOptions(raw) {
      if (!raw || typeof raw !== 'object') return null
      const { mode, n, wins } = raw as Partial<Options>
      const valid =
        MODES.some((m) => m === mode) && SIZES.some((s) => s === n) && WINS.some((w) => w === wins)
      return valid ? { mode: mode!, n: n!, wins: wins! } : null
    },
    maxPlayers: ({ mode }) => MAX_PLAYERS[mode],
    roundMs: ({ n }) => MINUTES[n] * 60_000,
    kind: ({ mode, n }) => ({ mode, size: n }),
    start(options, players, used, now) {
      const fits = boards.flatMap(([n], i) => (n === options.n ? [i] : []))
      let fresh = fits.filter((i) => !used.has(i))
      if (!fresh.length) {
        for (const i of fits) used.delete(i)
        fresh = fits
      }
      const pick = fresh[randomInt(fresh.length)]
      used.add(pick)
      return new CatdokuMatch(boards[pick], options, players, now)
    },
  }
}
