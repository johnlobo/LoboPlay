/** Lo propio de CatDoku en una partida. La app lleva una copia de este fichero. */
export const MODES = ['race', 'conquest'] as const
export type Mode = (typeof MODES)[number]
export const SIZES = [6, 7, 8, 9] as const
/** Rondas que hay que ganar. */
export const WINS = [1, 2, 3, 4] as const
export const MAX_PLAYERS: Record<Mode, number> = { race: 8, conquest: 4 }

export interface Options {
  mode: Mode
  n: number
  wins: number
}

/** Poner un gato. */
export interface Move {
  cell: number
}

/** Un gato equivocado: `blocked` ms sin poder poner otro. */
export interface Wrong {
  wrong: number
  blocked: number
}

export interface MatchView {
  n: number
  /** Un dígito por casilla, por filas. */
  regions: string
  /** [casilla, jugador]. En carrera, solo los propios. */
  cats: [number, number][]
  /** Casillas en las que este jugador ha fallado. */
  wrong: number[]
  /** Milisegundos que le quedan sin poder poner gatos. */
  blocked: number
  /** Al acabar la ronda, las casillas de todos los gatos. */
  solution: number[] | null
}
