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
export const PROTOCOL = 3

export const NICK_MAX = 12
export const CODE_LENGTH = 5
/** El de cambiar de móvil: más largo, porque da acceso a un jugador. */
export const LINK_LENGTH = 8
/** Sin 0/O ni 1/I/L: el código se lee en voz alta y se escribe en el móvil. */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'

/** Ajustes de una partida. Cada juego añade los suyos. */
export interface BaseOptions {
  /** Rondas que hay que ganar para llevarse la partida. */
  wins: number
}

export type ClientMessage<Options extends BaseOptions = BaseOptions, Move = unknown> =
  /** `key` es la clave de este móvil (32 bytes al azar, en base64url). Sin ella se juega igual, pero no cuenta. */
  /** Con `bots` (el nivel de cada uno) no hay sala de espera: se empieza a jugar contra ellos. */
  | { t: 'create'; v: number; nick: string; options: Options; key?: string; bots?: number[] }
  | { t: 'join'; v: number; code: string; nick: string; key?: string }
  | { t: 'resume'; v: number; code: string; token: string }
  | { t: 'options'; options: Options }
  /** Empieza la partida, o la revancha. Solo quien manda en la sala. */
  | { t: 'start' }
  /** Pasarse al otro equipo, en la sala de espera. */
  | { t: 'team' }
  /** En la sala de espera, quien manda: añadir un bot, cambiar el nivel de uno (`id`) o quitarlo (`level` null). */
  | { t: 'bot'; level: number | null; id?: number }
  /** De los resultados a la sala de espera, para cambiar los ajustes. */
  | { t: 'lobby' }
  | { t: 'move'; round: number; move: Move }
  /** Desde una sala: que un compañero que está en línea reciba la invitación. */
  | { t: 'invite'; to: string }
  | { t: 'leave' }
  | { t: 'ping' }

/** Por la otra conexión, la que está abierta mientras lo esté la app. */
export type HomeMessage =
  | { t: 'hello'; v: number; key: string; hidden: boolean }
  /** Quitar a un compañero. */
  | { t: 'remove'; pid: string }
  /** Un código para seguir siendo el mismo en otro móvil, y usarlo allí. */
  | { t: 'link' }
  | { t: 'claim'; code: string }
  /** Borrar todo lo que el servidor sabe de este jugador. */
  | { t: 'wipe' }
  | { t: 'ping' }

export interface Stats {
  played: number
  won: number
  rounds: number
  roundsWon: number
  /** Gatos, fichas... de todas las partidas. */
  score: number
  misses: number
  /** Partidas ganadas seguidas. */
  streak: number
  bestStreak: number
  modes: { mode: string; played: number; won: number }[]
  /** Mejor tiempo por tamaño de tablero. */
  best: { size: number; ms: number }[]
}

export interface FriendView {
  pid: string
  nick: string
  /** `busy`: en una sala. */
  state: 'on' | 'busy' | 'off'
  /** Veces que cada uno ha quedado por delante del otro. */
  won: number
  lost: number
}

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
  /** Quién es, de una sala a otra. Null si sus partidas no se guardan. */
  pid: string | null
  nick: string
  /** El nivel, desde 0, si es un bot. */
  bot: number | null
  /** 0..7: nadie lo comparte en una sala. */
  color: number
  online: boolean
  /** Juega la ronda en curso. Quien llega tarde espera a la siguiente. */
  playing: boolean
  /** 0 o 1, o null si el modo no va por equipos. */
  team: number | null
  /** Eliminación: la ronda en la que cayó. 0 si sigue. */
  out: number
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
  /** Están todos los que hacen falta para empezar. */
  ready: boolean
  round: number
  /** Milisegundos hasta que acabe la fase, si tiene final. */
  left: number | null
  /** La ronda, tal como la puede ver este jugador. */
  match: Match | null
  /** Quién ha ganado la última ronda. */
  roundWinners: number[]
  /** Al terminar: quién ha ganado. Más de uno es un empate, un equipo o el grupo entero. */
  champions: number[]
}

export type ServerMessage<Options extends BaseOptions = BaseOptions, Match = unknown, Event = unknown> =
  | { t: 'joined'; code: string; you: number; token: string }
  | { t: 'room'; room: RoomView<Options, Match> }
  /** Algo de la ronda que solo le importa a quien lo recibe. */
  | { t: 'event'; event: Event }
  | { t: 'error'; error: ErrorCode }
  /** Todo lo de este jugador, cada vez que algo cambia. `pid` es null si aún no ha jugado. */
  | { t: 'me'; pid: string | null; stats: Stats; friends: FriendView[] }
  | { t: 'invite'; pid: string; nick: string; code: string; options: Options }
  | { t: 'link'; code: string; left: number }
  | { t: 'claimed'; ok: boolean }
  | { t: 'wiped' }
  | { t: 'pong' }

/** El código como se guarda: sin espacios y en mayúsculas. Null si no puede ser uno. */
export function parseCode(raw: unknown, length = CODE_LENGTH): string | null {
  if (typeof raw !== 'string' || raw.length > 20) return null
  const code = raw.replace(/[\s-]/g, '').toUpperCase()
  return code.length === length && [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null
}

/** Apodo de hasta 12 caracteres: letras, cifras, espacios y . _ - */
export function cleanNick(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const text = raw.slice(0, 100).normalize('NFC').replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/ +/g, ' ').trim()
  return [...text].slice(0, NICK_MAX).join('').trim()
}
