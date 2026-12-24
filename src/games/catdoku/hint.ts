/**
 * Pistas: traducción regla a regla de generator/hint_model.py (el modelo de
 * hint.s del juego de CPC). Las pruebas comparan las dos con estados
 * aleatorios y con partidas resueltas enteras (tests/fixtures/hints.json).
 *
 * Una casilla es candidata si está vacía y ningún gato comparte su fila,
 * columna o región ni la toca. Unidades: filas, columnas y regiones, por ese
 * orden (familias 0, 1, 2). La pista es la primera que se cumple de:
 *
 *   RULED  casillas vacías que no son candidatas (un gato las descarta)
 *   ONE    una unidad sin gato con una sola candidata
 *   FIT    k unidades de la familia A (k = 1, 2, 3) sin gato cuyas candidatas
 *          caben en k unidades de la familia B, si eso descarta candidatas
 *   TRIAL  la primera candidata que no es de la solución en la que un gato
 *          lleva, poniendo una tras otra las candidatas únicas, a una unidad
 *          sin candidatas; si no hay, la primera que no es de la solución.
 *
 * Las X son notas del jugador: una X en una casilla de la solución se trata
 * como si no estuviera.
 *
 * LoboPlay lleva una copia de este fichero para sus bots: aquí no se importa nada.
 * Las marcas son 0 vacía, 1 gato, 2 X.
 */
export const NONE = 0
export const ERR = 1
export const RULED = 2
export const ONE = 3
export const FIT = 4
export const TRIAL = 5
export type HintKind = typeof NONE | typeof RULED | typeof ONE | typeof FIT | typeof TRIAL

export const ROW = 0
export const COLUMN = 1
export const REGION = 2
export type Family = typeof ROW | typeof COLUMN | typeof REGION

const PAIRS: [Family, Family][] = [
  [REGION, ROW],
  [REGION, COLUMN],
  [ROW, REGION],
  [COLUMN, REGION],
]

export interface Hint {
  kind: HintKind
  /** ONE: la casilla libre; TRIAL: la casilla a descartar; RULED y FIT: el primer gato que falta. */
  target: number | null
  /** Casillas que parpadean, en orden. */
  blink: number[]
  /** ONE: la familia de la unidad. */
  family?: Family
  /** FIT: k y las dos familias. */
  fit?: { k: number; a: Family; b: Family }
}

function family(n: number, grid: readonly number[], i: number, f: Family): number {
  return f === ROW ? Math.floor(i / n) : f === COLUMN ? i % n : grid[i]
}

interface Computed {
  cand: boolean[]
  has: boolean[][]
  count: number[][]
  last: number[][]
}

export function compute(n: number, grid: readonly number[], marks: readonly number[], cats: readonly boolean[]): Computed {
  const has = [0, 1, 2].map(() => new Array<boolean>(n).fill(false))
  for (let i = 0; i < n * n; i++) {
    if (cats[i]) for (let f = 0; f < 3; f++) has[f][family(n, grid, i, f as Family)] = true
  }
  const cand = new Array<boolean>(n * n).fill(false)
  const count = [0, 1, 2].map(() => new Array<number>(n).fill(0))
  const last = [0, 1, 2].map(() => new Array<number>(n).fill(0))
  for (let i = 0; i < n * n; i++) {
    if (marks[i] || cats[i]) continue
    let ruled = false
    for (let f = 0; f < 3; f++) if (has[f][family(n, grid, i, f as Family)]) ruled = true
    if (ruled) continue
    const r = Math.floor(i / n)
    const c = i % n
    let touches = false
    for (let rr = r - 1; rr <= r + 1 && !touches; rr++) {
      for (let cc = c - 1; cc <= c + 1; cc++) {
        if (rr < 0 || rr >= n || cc < 0 || cc >= n || (rr === r && cc === c)) continue
        if (cats[rr * n + cc]) {
          touches = true
          break
        }
      }
    }
    if (touches) continue
    cand[i] = true
    for (let f = 0; f < 3; f++) {
      const u = family(n, grid, i, f as Family)
      count[f][u]++
      last[f][u] = i
    }
  }
  return { cand, has, count, last }
}

function single(n: number, { has, count, last }: Computed): [Family, number, number] | null {
  for (let f = 0; f < 3; f++) {
    for (let u = 0; u < n; u++) {
      if (!has[f][u] && count[f][u] === 1) return [f as Family, u, last[f][u]]
    }
  }
  return null
}

function contradiction(n: number, { has, count }: Computed): boolean {
  for (let f = 0; f < 3; f++) for (let u = 0; u < n; u++) if (!has[f][u] && count[f][u] === 0) return true
  return false
}

function bits(x: number): number {
  let c = 0
  while (x) {
    x &= x - 1
    c++
  }
  return c
}

/** Las marcas con las que razona la pista: una X sobre la solución cuenta como vacía. */
function hintMarks(marks: readonly number[], solution: ReadonlySet<number>): number[] {
  return marks.map((m, i) => (m === 2 && solution.has(i) ? 0 : m))
}

export function hint(n: number, grid: readonly number[], cats: readonly [number, number][], rawMarks: readonly number[]): Hint {
  const solutionList = cats.map(([r, c]) => r * n + c)
  const solution = new Set(solutionList)
  const missing = solutionList.find((i) => rawMarks[i] !== 1) ?? null
  const marks = hintMarks(rawMarks, solution)
  const placed = marks.map((m) => m === 1)
  const computed = compute(n, grid, marks, placed)
  const { cand, has } = computed

  const ruled: number[] = []
  for (let i = 0; i < n * n; i++) if (marks[i] === 0 && !cand[i]) ruled.push(i)
  if (ruled.length) return { kind: RULED, target: missing, blink: ruled }

  const found = single(n, computed)
  if (found) {
    const [f, u, i] = found
    const blink: number[] = []
    for (let j = 0; j < n * n; j++) if (family(n, grid, j, f) === u) blink.push(j)
    return { kind: ONE, target: i, blink, family: f }
  }

  for (const k of [1, 2, 3]) {
    for (const [fa, fb] of PAIRS) {
      const mask = new Array<number>(n).fill(0)
      for (let i = 0; i < n * n; i++) {
        if (cand[i]) mask[family(n, grid, i, fa)] |= 1 << family(n, grid, i, fb)
      }
      let valid = 0
      for (let a = 0; a < n; a++) if (!has[fa][a] && mask[a]) valid |= 1 << a
      for (let s = 1; s < 1 << n; s++) {
        if (s & ~valid || bits(s) !== k) continue
        let union = 0
        for (let a = 0; a < n; a++) if ((s >> a) & 1) union |= mask[a]
        if (bits(union) !== k) continue
        let rules = false
        for (let i = 0; i < n * n; i++) {
          if (cand[i] && (union >> family(n, grid, i, fb)) & 1 && !((s >> family(n, grid, i, fa)) & 1)) {
            rules = true
            break
          }
        }
        if (rules) {
          const blink: number[] = []
          for (let i = 0; i < n * n; i++) if ((s >> family(n, grid, i, fa)) & 1) blink.push(i)
          return { kind: FIT, target: missing, blink, fit: { k, a: fa, b: fb } }
        }
      }
    }
  }

  let first: number | null = null
  for (let i = 0; i < n * n; i++) {
    if (!cand[i] || solution.has(i)) continue
    if (first === null) first = i
    const trial = placed.slice()
    trial[i] = true
    for (;;) {
      const t = compute(n, grid, marks, trial)
      if (contradiction(n, t)) return { kind: TRIAL, target: i, blink: [i] }
      const step = single(n, t)
      if (!step) break
      trial[step[2]] = true
    }
  }
  if (first !== null) return { kind: TRIAL, target: first, blink: [first] }
  return { kind: NONE, target: null, blink: [] }
}

/**
 * Juega una pista como un jugador que la ha entendido: RULED y FIT ponen sus X,
 * ONE pone el gato y TRIAL pone la X en la casilla probada. Cambia marks.
 */
export function applyHint(n: number, grid: readonly number[], marks: number[], h: Hint): void {
  if (h.kind === RULED) {
    for (const i of h.blink) marks[i] = 2
  } else if (h.kind === ONE) {
    marks[h.target!] = 1
  } else if (h.kind === TRIAL) {
    marks[h.target!] = 2
  } else if (h.kind === FIT) {
    const { a, b } = h.fit!
    const { cand } = compute(n, grid, marks, marks.map((m) => m === 1))
    const chosen = new Set(h.blink.map((i) => family(n, grid, i, a)))
    const inside = new Set<number>()
    for (let i = 0; i < n * n; i++) if (cand[i] && chosen.has(family(n, grid, i, a))) inside.add(family(n, grid, i, b))
    for (let i = 0; i < n * n; i++) {
      if (cand[i] && inside.has(family(n, grid, i, b)) && !chosen.has(family(n, grid, i, a))) marks[i] = 2
    }
  }
}

const UNIT_NAMES: Record<Family, [string, string]> = {
  [ROW]: ['fila', 'filas'],
  [COLUMN]: ['columna', 'columnas'],
  [REGION]: ['región', 'regiones'],
}

/** El texto de la franja de ayuda, como en el CPC. */
export function hintText(h: Hint): string {
  switch (h.kind) {
    case RULED:
      return 'Un gato descarta estas casillas'
    case ONE:
      return `Solo queda un sitio en esta ${UNIT_NAMES[h.family!][0]}`
    case FIT: {
      const { k, a, b } = h.fit!
      if (k === 1) return `Esta ${UNIT_NAMES[a][0]} cabe en una sola ${UNIT_NAMES[b][0]}`
      return `Estas ${k} ${UNIT_NAMES[a][1]} caben en ${k} ${UNIT_NAMES[b][1]}`
    }
    case TRIAL:
      return 'Un gato aquí lleva a una contradicción'
    default:
      return 'No hay nada más que ver'
  }
}
