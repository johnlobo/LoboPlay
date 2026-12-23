/**
 * Lo que se dicen una app y LoboPlay: un mensaje JSON por trama. Es igual para
 * todos los juegos; lo propio de cada uno (ajustes, tablero, jugadas) está en
 * games/<juego>/protocol.ts.
 *
 * Las apps llevan una copia de los dos ficheros: aquí no puede haber nada de
 * Node ni del navegador. Si un cambio rompe las apps ya instaladas, sube PROTOCOL.
 *
 * El servidor manda la sala entera en cada cambio: reconectar es recibirla otra vez.
 */
export const PROTOCOL = 2

export const MIN_PLAYERS = 2

export const NICK_MAX = 12
export const CODE_LENGTH = 5
/** Sin 0/O ni 1/I/L: el código se lee en voz alta y se escribe en el móvil. */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'

/** Ajustes de una partida. Cada juego añade los suyos. */
export interface BaseOptions {
  /** Rondas que hay que ganar para llevarse la partida. */
  wins: number
}

export type ClientMessage<Options extends BaseOptions = BaseOptions, Move = unknown> =
  | { t: 'create'; v: number; nick: string; options: Options }
  | { t: 'join'; v: number; code: string; nick: string }
  | { t: 'resume'; v: number; code: string; token: string }
  | { t: 'options'; options: Options }
  /** Empieza la partida, o la revancha. Solo quien manda en la sala. */
  | { t: 'start' }
  /** De los resultados a la sala de espera, para cambiar los ajustes. */
  | { t: 'lobby' }
  | { t: 'move'; round: number; move: Move }
  | { t: 'leave' }
  | { t: 'ping' }

export type ErrorCode =
  | 'version'
  | 'gone' // la sala (o el sitio en ella) ya no existe
  | 'full'
  | 'busy' // demasiadas salas o intentos: hay que esperar
  | 'replaced' // la misma partida se ha abierto en otra pestaña
  | 'restart' // el servidor se reinicia

export type Phase = 'lobby' | 'countdown' | 'playing' | 'roundEnd' | 'finished'

export interface PlayerView {
  id: number
  nick: string
  /** 0..7: nadie lo comparte en una sala. */
  color: number
  online: boolean
  /** Juega la ronda en curso. Quien llega tarde espera a la siguiente. */
  playing: boolean
  /** Rondas ganadas. */
  points: number
  /** Lo que lleva en esta ronda: gatos, fichas... */
  score: number
}

export interface RoomView<Options extends BaseOptions = BaseOptions, Match = unknown> {
  code: string
  phase: Phase
  options: Options
  host: number
  players: PlayerView[]
  round: number
  /** Milisegundos hasta que acabe la fase, si tiene final. */
  left: number | null
  /** La ronda, tal como la puede ver este jugador. */
  match: Match | null
  /** Quién ha ganado la última ronda. */
  roundWinner: number | null
  /** Al terminar: quién ha ganado. Más de uno es un empate. */
  champions: number[]
}

export type ServerMessage<Options extends BaseOptions = BaseOptions, Match = unknown, Event = unknown> =
  | { t: 'joined'; code: string; you: number; token: string }
  | { t: 'room'; room: RoomView<Options, Match> }
  /** Algo de la ronda que solo le importa a quien lo recibe. */
  | { t: 'event'; event: Event }
  | { t: 'error'; error: ErrorCode }
  | { t: 'pong' }

/** El código como se guarda: sin espacios y en mayúsculas. Null si no puede ser uno. */
export function parseCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 20) return null
  const code = raw.replace(/[\s-]/g, '').toUpperCase()
  return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null
}

/** Apodo de hasta 12 caracteres: letras, cifras, espacios y . _ - */
export function cleanNick(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const text = raw.slice(0, 100).normalize('NFC').replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/ +/g, ' ').trim()
  return [...text].slice(0, NICK_MAX).join('').trim()
}
