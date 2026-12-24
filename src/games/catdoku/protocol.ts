/** Lo propio de CatDoku en una partida. La app lleva una copia de este fichero. */
export const MODES = ['race', 'conquest', 'coop', 'teams', 'marathon', 'knockout'] as const
export type Mode = (typeof MODES)[number]

interface Rules {
  sizes: readonly number[]
  min: number
  max: number
  /** Se juega a rondas ganadas. Si no, la partida acaba sola. */
  rounds: boolean
  /** Pueden jugar bots. */
  bots: boolean
}

export const RULES: Record<Mode, Rules> = {
  race: { sizes: [6, 7, 8, 9], min: 2, max: 8, rounds: true, bots: true },
  conquest: { sizes: [6, 7, 8, 9], min: 2, max: 4, rounds: true, bots: true },
  coop: { sizes: [8, 9, 10, 11], min: 2, max: 4, rounds: false, bots: false },
  teams: { sizes: [6, 7, 8, 9], min: 4, max: 4, rounds: true, bots: false },
  marathon: { sizes: [6, 7, 8], min: 2, max: 8, rounds: true, bots: true },
  knockout: { sizes: [6, 7, 8, 9], min: 3, max: 8, rounds: false, bots: true },
}
/** Niveles de los bots, del más fácil (0) al más difícil. */
export const BOT_LEVELS = 4
/** Rondas que hay que ganar. */
export const WINS = [1, 2, 3, 4] as const
/** Fallos que se le perdonan al grupo en cooperativo: con uno más se pierde. */
export const LIVES = 3

export interface Options {
  mode: Mode
  n: number
  /** 1 en los modos que no van a rondas. */
  wins: number
}

export type Move =
  /** Poner un gato. En maratón, `board` dice en qué tablero. */
  | { cell: number; board?: number }
  /** Cooperativo: poner o quitar X, que ven todos. */
  | { x: number[]; on: boolean }
  /** Maratón: dejar este tablero y pasar al siguiente. */
  | { skip: number }

/** Las X que caben en una jugada. */
export const MAX_X = 60

/** Un gato equivocado: `blocked` ms sin poder poner otro. */
export interface Wrong {
  wrong: number
  blocked: number
}

export interface MatchView {
  n: number
  /** Un dígito por casilla, por filas. En 11×11, la región 10 es una «a». */
  regions: string
  /** [casilla, jugador]. En carrera, solo los propios; quien está eliminado ve los de quien va primero. */
  cats: [number, number][]
  /** Casillas en las que ha fallado este jugador, o el grupo en cooperativo. */
  wrong: number[]
  /** Milisegundos que le quedan sin poder poner gatos. */
  blocked: number
  /** Al acabar la ronda, las casillas de todos los gatos. */
  solution: number[] | null
  /** Cooperativo: las X de todos. */
  xs: number[] | null
  /** Cooperativo: fallos que aún se pueden cometer. -1 es la derrota. */
  lives: number | null
  /** Maratón: el número de tablero, desde 0. */
  board: number
}
