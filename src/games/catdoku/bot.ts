/**
 * Un bot delante de un tablero. El servidor sabe la solución, pero el bot no va
 * poniendo gatos sin más: razona con las reglas de las pistas (hint.ts), y cada razonamiento
 * cuesta un tiempo según lo difícil que sea y su nivel. Por eso los tableros
 * difíciles se le atascan, como a una persona.
 */
import { applyHint, compute, FIT, hint, NONE, ONE, RULED, type Hint } from './hint.ts'

export const BOT_NAMES = ['Bigotes', 'Pelusa', 'Garfio', 'Nube', 'Trasto', 'Canela', 'Tigre', 'Croqueta', 'Mochi', 'Zarpas'] as const

/**
 * `pace`: ms, a más, más lento. `hard`: cuánto más le cuesta lo difícil.
 * `slip`: de cada gato, probabilidad de poner antes otro equivocado.
 * Ajustado con partidas de verdad: en 7×7, una ronda rápida son unos 40 s.
 */
export const LEVELS = [
  { pace: 9000, hard: 1.2, slip: 0.16 },
  { pace: 5200, hard: 1.15, slip: 0.08 },
  { pace: 3200, hard: 1, slip: 0.035 },
  { pace: 1900, hard: 0.9, slip: 0.01 },
] as const

/** Esfuerzo de cada razonamiento. En los tableros grandes hay más que mirar. */
function effort(h: Hint, hard: number): number {
  if (h.kind === ONE) return 1
  if (h.kind === RULED) return 0.2
  return (h.kind === FIT ? 0.5 + 0.5 * h.fit!.k : 2.5) * hard
}

export class Bot {
  readonly board: number
  private readonly n: number
  private readonly grid: number[]
  private readonly solution: ReadonlySet<number>
  private readonly cats: [number, number][]
  private readonly level: (typeof LEVELS)[number]
  /** Sus notas: 0 vacía, 1 gato, 2 X. */
  private readonly marks: number[]
  private plan: { cell: number; at: number } | null = null
  private clock: number

  constructor(n: number, regions: string, solution: ReadonlySet<number>, level: number, board: number, now: number) {
    this.n = n
    this.grid = Array.from(regions, (d) => parseInt(d, 36))
    this.solution = solution
    this.cats = [...solution].map((i) => [Math.floor(i / n), i % n])
    this.level = LEVELS[level]
    this.board = board
    this.marks = new Array<number>(n * n).fill(0)
    // Lo que tarda en hacerse una idea del tablero
    this.clock = now + this.level.pace * this.jitter()
  }

  /** La casilla en la que pone un gato ahora, o null. `cats` son los que ya están puestos. */
  think(cats: ReadonlySet<number>, wrong: ReadonlySet<number>, now: number): number | null {
    for (const i of cats) this.marks[i] = 1
    for (const i of wrong) this.marks[i] = 2
    // Le han quitado el que iba a poner: a buscar otro
    if (this.plan && this.marks[this.plan.cell] !== 0) {
      this.clock = now
      this.plan = null
    }
    // No piensa hasta que le toca: así las cuentas de todos los bots no caen a la vez
    if (!this.plan && now < this.clock) return null
    this.plan ??= this.next(now)
    if (!this.plan || now < this.plan.at) return null
    const { cell } = this.plan
    this.plan = null
    this.clock = now
    return cell
  }

  private jitter(): number {
    // Entre la mitad y el doble, casi siempre cerca de 1
    return 2 ** (Math.random() + Math.random() - 1)
  }

  private next(from: number): Bot['plan'] {
    let work = 0
    for (;;) {
      const h = hint(this.n, this.grid, this.cats, this.marks)
      if (h.kind === NONE) return null
      work += effort(h, this.level.hard)
      if (h.kind === ONE) break
      applyHint(this.n, this.grid, this.marks, h)
    }
    // Casi todo se deduce antes del primer gato. Sin suavizarlo, el bot estaría medio
    // tablero parado y luego los pondría todos seguidos
    const at = from + 2 * work ** 0.35 * this.level.pace * (this.n / 7) * this.jitter()
    const slip = Math.random() < this.level.slip ? this.mistake() : null
    return { cell: slip ?? this.certain(), at }
  }

  /** Uno de los gatos que ya se saben: no siempre el mismo, para que dos bots no vayan a la par. */
  private certain(): number {
    const { has, count, last } = this.look()
    const known = count.flatMap((units, f) => units.flatMap((c, u) => (c === 1 && !has[f][u] ? [last[f][u]] : [])))
    return known[Math.floor(Math.random() * known.length)]
  }

  /** Una casilla que aún podría parecer buena. */
  private mistake(): number | null {
    const { cand } = this.look()
    const doubts = cand.flatMap((c, i) => (c && !this.solution.has(i) ? [i] : []))
    return doubts.length ? doubts[Math.floor(Math.random() * doubts.length)] : null
  }

  private look() {
    return compute(this.n, this.grid, this.marks, this.marks.map((m) => m === 1))
  }
}
