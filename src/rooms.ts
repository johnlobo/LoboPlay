/**
 * Las salas: quién está, quién manda, las rondas y los puntos. Valen para
 * cualquier juego: lo propio de cada uno está detrás de `Game` (ver games/).
 *
 * No hay relojes aquí dentro: cada función recibe la hora, y main.ts llama a
 * tick() varias veces por segundo.
 */
import { randomBytes, randomInt } from 'node:crypto'
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  type BaseOptions,
  type Phase,
  type RoomView,
  type ServerMessage,
} from './protocol.ts'
import type { Account } from './store.ts'

/** Una ronda en juego. */
export interface Match {
  /** Jugada de un jugador. Devuelve lo que solo ve él, si hay algo. */
  move(player: number, move: Record<string, unknown>, now: number): { changed: boolean; event?: unknown }
  /** La ronda para este jugador: aquí no puede ir nada que no deba saber. */
  view(player: number, now: number): unknown
  /** Lo que lleva cada uno: gatos, fichas... */
  score(player: number): number
  /** `players`: los que siguen jugando. */
  isOver(players: number[]): boolean
  /** Se acaba el tiempo. */
  stop(): void
  /** Quién gana la ronda de estos jugadores: uno, un equipo, el grupo entero... o nadie. */
  winners(players: number[]): number[]
  /** El último, que es quien cae en eliminación. */
  last(players: number[]): number | null
  /** Para las estadísticas: gatos (o fichas...), fallos, y lo que tardó en acabar si es un tiempo que se pueda comparar. */
  detail(player: number): { made: number; misses: number; ms: number | null }
}

/** Quien juega una ronda. */
export interface Seat {
  id: number
  team: number
}

/**
 * - solo: cada uno por su cuenta, a rondas ganadas.
 * - teams: lo mismo, entre dos equipos.
 * - coop: todos juntos, a una ronda.
 * - knockout: cada ronda cae el último, hasta que queda uno.
 */
export type Format = 'solo' | 'teams' | 'coop' | 'knockout'

export interface Game<Options extends BaseOptions = BaseOptions> {
  /** Los ajustes que manda la app, comprobados. Null si no valen. */
  parseOptions(raw: unknown): Options | null
  minPlayers(options: Options): number
  maxPlayers(options: Options): number
  format(options: Options): Format
  roundMs(options: Options): number
  /** `used` es de la sala: el juego apunta ahí lo que no quiere repetir. */
  start(options: Options, seats: Seat[], used: Set<number>, now: number): Match
  /** Cómo se agrupan sus partidas en las estadísticas. */
  kind(options: Options): { mode: string; size: number }
}

/** El resultado de una partida, para guardarlo. */
export interface Report {
  mode: string
  size: number
  players: {
    account: number
    place: number
    /** Ha ganado, y no ha sido un empate. */
    won: boolean
    rounds: number
    roundsWon: number
    score: number
    misses: number
    best: number | null
  }[]
}

/** Lo que lleva alguien en la partida. Sigue aquí aunque se vaya. */
interface Tally {
  player: Player
  /** La última ronda que ha jugado. */
  last: number
  rounds: number
  made: number
  misses: number
  best: number | null
}

export type Send = (message: ServerMessage) => void

export interface Player {
  id: number
  /** De quién son los resultados. Null: no se guardan. */
  account: Account | null
  nick: string
  color: number
  /** El secreto que permite volver a este sitio. */
  token: string
  send: Send | null
  offlineSince: number
  playing: boolean
  /** 0 o 1. Solo cuenta en los modos por equipos. */
  team: number
  /** Eliminación: la ronda en la que cayó. */
  out: number
  points: number
  /** Suma de todas las rondas: desempata. */
  total: number
}

export const COUNTDOWN_MS = 3500
export const ROUND_END_MS = 8000
/** Con la partida en marcha hay un minuto para volver. */
export const GRACE_MS = 60_000
/** En la espera, más: al compartir el enlace el móvil duerme la app. */
export const LOBBY_GRACE_MS = 5 * 60_000
export const HOST_GRACE_MS = 15_000
export const IDLE_MS = 10 * 60_000
export const COLORS = 8

export class Room {
  readonly code: string
  readonly game: Game
  options: BaseOptions
  phase: Phase = 'lobby'
  players: Player[] = []
  round = 0
  private match: Match | null = null
  private phaseUntil: number | null = null
  private roundWinners: number[] = []
  private champions: number[] = []
  private used = new Set<number>()
  private tallies = new Map<number, Tally>()
  /** Al terminar una partida, si hay algo que guardar. */
  onReport: (report: Report) => void = () => {}
  private nextId = 1
  private lastHost = 0
  private activity: number
  private dirty = false

  constructor(code: string, game: Game, options: BaseOptions, now: number) {
    this.code = code
    this.game = game
    this.options = options
    this.activity = now
  }

  isFull(): boolean {
    return this.players.length >= this.game.maxPlayers(this.options)
  }

  join(nick: string, send: Send, now: number, account: Account | null = null): Player {
    const before = account && this.players.find((p) => p.account?.id === account.id)
    // Quien vuelve a entrar con el código recupera su sitio. Si lo tiene ocupado
    // (dos móviles suyos en la misma sala), el segundo juega sin contar.
    if (before && !before.send) return this.resume(before.token, send, now)!
    const taken = new Set(this.players.map((p) => p.color))
    const player: Player = {
      id: this.nextId++,
      account: before ? null : account,
      nick,
      color: Array.from({ length: COLORS }, (_, k) => k).find((k) => !taken.has(k)) ?? 0,
      token: randomBytes(16).toString('base64url'),
      send,
      offlineSince: 0,
      playing: false,
      team: this.side(0) > this.side(1) ? 1 : 0,
      out: 0,
      points: 0,
      total: 0,
    }
    this.players.push(player)
    this.touch(now)
    return player
  }

  private side(team: number): number {
    return this.players.filter((p) => p.team === team).length
  }

  private get format(): Format {
    return this.game.format(this.options)
  }

  switchTeam(player: Player, now: number): void {
    if (this.phase !== 'lobby') return
    player.team = 1 - player.team
    this.touch(now)
  }

  /** Están los que hacen falta, y repartidos por igual si es por equipos. */
  private ready(): boolean {
    const here = this.players.filter((p) => p.send)
    if (here.length < this.game.minPlayers(this.options)) return false
    return this.format !== 'teams' || here.filter((p) => p.team === 0).length * 2 === here.length
  }

  /** Vuelve a su sitio quien tenga el secreto. */
  resume(token: string, send: Send, now: number): Player | null {
    const player = this.players.find((p) => p.token === token)
    if (!player) return null
    player.send?.({ t: 'error', error: 'replaced' })
    player.send = send
    this.touch(now)
    return player
  }

  /** Conexión cortada: guarda el sitio un rato. */
  disconnect(player: Player, now: number): void {
    player.send = null
    player.offlineSince = now
    this.dirty = true
  }

  leave(player: Player, now: number): void {
    this.players = this.players.filter((p) => p !== player)
    this.touch(now)
    this.checkEnough(now)
  }

  /** Manda el más antiguo que siga conectado (o que acabe de cortarse). */
  host(now: number): number {
    const present = this.players.find((p) => p.send || now - p.offlineSince < HOST_GRACE_MS)
    return (present ?? this.players[0])?.id ?? 0
  }

  setOptions(player: Player, raw: unknown, now: number): void {
    if (player.id !== this.host(now) || this.phase !== 'lobby') return
    const options = this.game.parseOptions(raw)
    if (options && this.players.length <= this.game.maxPlayers(options)) this.options = options
    this.touch(now) // también si no vale: la app vuelve a ver los buenos
  }

  start(player: Player, now: number): void {
    if (player.id !== this.host(now) || (this.phase !== 'lobby' && this.phase !== 'finished')) return
    if (!this.ready()) return
    for (const p of this.players) {
      p.points = p.total = p.out = 0
      p.playing = false
    }
    this.champions = []
    this.tallies.clear()
    this.round = 0
    this.nextRound(now)
  }

  backToLobby(player: Player, now: number): void {
    if (player.id !== this.host(now) || this.phase !== 'finished') return
    this.enter('lobby', null)
    this.match = null
    this.touch(now)
  }

  move(player: Player, round: unknown, move: unknown, now: number): void {
    // Una jugada de la ronda anterior puede llegar tarde: no cuenta
    if (this.phase !== 'playing' || !player.playing || round !== this.round) return
    if (!move || typeof move !== 'object') return
    const { changed, event } = this.match!.move(player.id, move as Record<string, unknown>, now)
    this.activity = now
    if (event) player.send?.({ t: 'event', event })
    if (changed) this.dirty = true
    if (this.match!.isOver(this.ids())) this.endRound(now)
  }

  /** Lo que toca por la hora que es. Devuelve false si la sala ya no hace falta. */
  tick(now: number): boolean {
    const grace = this.phase === 'lobby' || this.phase === 'finished' ? LOBBY_GRACE_MS : GRACE_MS
    const kept = this.players.filter((p) => p.send || now - p.offlineSince < grace)
    if (kept.length !== this.players.length) {
      this.players = kept
      this.dirty = true
      this.checkEnough(now)
    }
    if (!this.players.length) return false
    const waiting = this.phase === 'lobby' || this.phase === 'finished'
    if (waiting && now - this.activity >= IDLE_MS) return false

    if (this.phaseUntil !== null && now >= this.phaseUntil) {
      if (this.phase === 'countdown') this.beginRound(now)
      else if (this.phase === 'playing') {
        this.match!.stop()
        this.endRound(now)
      } else if (this.phase === 'roundEnd') this.nextRound(now)
    }
    if (this.host(now) !== this.lastHost) this.dirty = true
    return true
  }

  /** Manda la sala a todos si algo ha cambiado. */
  flush(now: number): void {
    if (!this.dirty) return
    this.dirty = false
    this.lastHost = this.host(now)
    for (const p of this.players) p.send?.({ t: 'room', room: this.view(p, now) })
  }

  close(): void {
    for (const p of this.players) p.send?.({ t: 'error', error: 'gone' })
    this.players = []
  }

  view(player: Player, now: number): RoomView {
    // El tablero no sale del servidor hasta que empieza la ronda
    const match = this.phase === 'countdown' ? null : this.match
    return {
      code: this.code,
      phase: this.phase,
      options: this.options,
      host: this.host(now),
      players: this.players.map((p) => ({
        id: p.id,
        pid: p.account?.pid ?? null,
        nick: p.nick,
        color: p.color,
        online: p.send !== null,
        playing: p.playing,
        team: this.format === 'teams' ? p.team : null,
        out: p.out,
        points: p.points,
        score: match ? match.score(p.id) : 0,
      })),
      ready: this.ready(),
      round: this.round,
      left: this.phaseUntil === null ? null : Math.max(0, this.phaseUntil - now),
      match: match?.view(player.id, now) ?? null,
      roundWinners: this.roundWinners,
      champions: this.champions,
    }
  }

  private touch(now: number): void {
    this.activity = now
    this.dirty = true
  }

  private enter(phase: Phase, until: number | null): void {
    this.phase = phase
    this.phaseUntil = until
    this.dirty = true
  }

  private active(): Player[] {
    return this.players.filter((p) => p.playing)
  }

  private ids(): number[] {
    return this.active().map((p) => p.id)
  }

  private nextRound(now: number): void {
    this.round++
    // Juegan los que están: también quien ha llegado con la partida empezada,
    // menos en eliminación, donde ya no puede entrar nadie
    const closed = this.format === 'knockout' && this.round > 1
    for (const p of this.players) if (!closed) p.playing = p.send !== null || p.playing
    this.roundWinners = []
    this.match = null
    this.activity = now
    this.enter('countdown', now + COUNTDOWN_MS)
  }

  private beginRound(now: number): void {
    const active = this.active()
    this.match = this.game.start(this.options, active.map(({ id, team }) => ({ id, team })), this.used, now)
    for (const player of active) {
      const tally = this.tallies.get(player.id) ?? { player, last: 0, rounds: 0, made: 0, misses: 0, best: null }
      tally.last = this.round
      tally.rounds++
      this.tallies.set(player.id, tally)
    }
    this.enter('playing', now + this.game.roundMs(this.options))
  }

  private endRound(now: number): void {
    this.match!.stop()
    const active = this.active()
    this.roundWinners = this.match!.winners(this.ids())
    this.count()
    for (const p of active) if (this.roundWinners.includes(p.id)) p.points++
    this.activity = now
    // Si nadie ha hecho nada en toda la ronda, no hay nadie jugando: sin esto,
    // una sala abandonada con la app abierta no acabaría nunca
    const nobody = !this.roundWinners.length
    if (this.format === 'coop') this.end(nobody ? [] : active)
    else if (this.format === 'knockout' && !nobody) {
      const loser = active.find((p) => p.id === this.match!.last(this.ids()))!
      loser.playing = false
      loser.out = this.round
      const left = this.active()
      if (left.length === 1) this.end(left)
      else this.enter('roundEnd', now + ROUND_END_MS)
    } else if (nobody || active.some((p) => p.points >= this.options.wins)) this.finish()
    else this.enter('roundEnd', now + ROUND_END_MS)
  }

  /** Suma la ronda a lo que llevaba cada uno, también a quien la dejó a medias. */
  private count(): void {
    for (const tally of this.tallies.values()) {
      if (tally.last !== this.round) continue
      const { made, misses, ms } = this.match!.detail(tally.player.id)
      tally.player.total += this.match!.score(tally.player.id)
      tally.made += made
      tally.misses += misses
      if (ms !== null) tally.best = Math.min(ms, tally.best ?? Infinity)
    }
  }

  private finish(): void {
    const active = this.active()
    const best = (values: number[]) => Math.max(0, ...values)
    let top = active.filter((p) => p.points === best(active.map((q) => q.points)))
    // Los de un equipo van juntos: cuenta lo que han sumado entre todos
    const total = (p: Player) =>
      this.format === 'teams' ? active.filter((q) => q.team === p.team).reduce((sum, q) => sum + q.total, 0) : p.total
    top = top.filter((p) => total(p) === best(top.map(total)))
    top = top.filter((p) => p.points + total(p) > 0)
    // Gana el equipo entero, también quien entró a mitad de partida
    this.end(this.format === 'teams' ? active.filter((p) => top.some((q) => q.team === p.team)) : top)
  }

  private end(champions: Player[]): void {
    this.champions = champions.map((p) => p.id)
    this.enter('finished', null)
    const report = this.report(champions)
    if (report) this.onReport(report)
  }

  private report(champions: Player[]): Report | null {
    const tallies = [...this.tallies.values()]
    // Sin una sola jugada buena, o con todos fuera, no ha habido partida
    if (!this.active().length || tallies.length < 2 || !tallies.some((t) => t.made)) return null
    const { format } = this
    const together = format === 'coop' || (format === 'teams' && new Set(champions.map((p) => p.team)).size === 1)
    // Primero quien gana; luego, quien sigue en la sala, por rondas y por lo que ha sumado
    // Eliminado, se puede ir sin perder el puesto: solo cuenta hasta dónde llegó
    const rank = ({ player: p, last }: Tally) => {
      const [won, here] = [Number(champions.includes(p)), Number(this.players.includes(p))]
      if (format === 'coop') return [0]
      if (format === 'knockout') return [won, last, here, p.points, p.total]
      // Los dos de un equipo quedan igual
      return format === 'teams' ? [won, here, p.points] : [won, here, p.points, p.total]
    }
    const beats = (a: Tally, b: Tally) => {
      const [x, y] = [rank(a), rank(b)]
      const k = x.findIndex((v, i) => v !== y[i])
      return k >= 0 && x[k] > y[k]
    }
    const players = new Map<number, Report['players'][number]>()
    for (const t of tallies) {
      if (!t.player.account) continue
      const account = t.player.account.id
      // Quien se fue y volvió a entrar tiene dos sitios: vale cómo acabó en el último
      const before = players.get(account)
      players.set(account, {
        account,
        place: 1 + tallies.filter((o) => beats(o, t)).length,
        won: champions.includes(t.player) && (champions.length === 1 || together),
        rounds: t.rounds + (before?.rounds ?? 0),
        roundsWon: t.player.points + (before?.roundsWon ?? 0),
        score: t.made + (before?.score ?? 0),
        misses: t.misses + (before?.misses ?? 0),
        best: t.best === null ? (before?.best ?? null) : Math.min(t.best, before?.best ?? Infinity),
      })
    }
    return players.size ? { ...this.game.kind(this.options), players: [...players.values()] } : null
  }

  /** Alguien se ha ido: puede que ya no haya contra quién jugar, o que solo se le esperara a él. */
  private checkEnough(now: number): void {
    if (this.phase === 'lobby' || this.phase === 'finished') return
    const active = this.active()
    const sides = this.format === 'teams' ? new Set(active.map((p) => p.team)).size : active.length
    if (sides >= (this.format === 'coop' ? 1 : 2)) {
      if (this.phase === 'playing' && this.match!.isOver(this.ids())) this.endRound(now)
      return
    }
    if (this.phase === 'playing') this.count()
    this.end(this.format === 'coop' ? [] : active)
  }
}

export class Rooms {
  readonly map = new Map<string, Room>()
  private readonly game: Game
  private readonly max: number
  private readonly onReport: (report: Report) => void

  constructor(game: Game, max: number, onReport: (report: Report) => void = () => {}) {
    this.onReport = onReport
    this.game = game
    this.max = max
  }

  create(rawOptions: unknown, now: number): Room | null {
    const options = this.game.parseOptions(rawOptions)
    if (!options || this.map.size >= this.max) return null
    let code: string
    do code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')
    while (this.map.has(code))
    const room = new Room(code, this.game, options, now)
    room.onReport = this.onReport
    this.map.set(code, room)
    return room
  }

  /** Las cuentas que están ahora en una sala. */
  busy(): Set<number> {
    const seated = [...this.map.values()].flatMap((room) => room.players.filter((p) => p.send && p.account))
    return new Set(seated.map((p) => p.account!.id))
  }

  tick(now: number): void {
    for (const room of this.map.values()) {
      if (room.tick(now)) room.flush(now)
      else {
        room.close()
        this.map.delete(room.code)
      }
    }
  }
}
