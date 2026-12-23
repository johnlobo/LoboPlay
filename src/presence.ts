/**
 * Quién tiene la app abierta. Cada una mantiene una conexión aparte de la de
 * la partida, por la que recibe sus estadísticas, sus compañeros y las
 * invitaciones. Solo se ven los que han jugado juntos, y no quien se oculta.
 */
import type { Friend, Store } from './store.ts'
import type { ServerMessage, Stats } from './protocol.ts'

export interface Session {
  send: (message: ServerMessage) => void
  hash: string
  hidden: boolean
  account: number | null
}

interface Online {
  pid: string
  sessions: Set<Session>
  stats: Stats
  friends: Friend[]
}

const NOTHING: Stats = { played: 0, won: 0, rounds: 0, roundsWon: 0, score: 0, misses: 0, streak: 0, bestStreak: 0, modes: [], best: [] }

export class Presence {
  private readonly online = new Map<number, Online>()
  private readonly dirty = new Set<number>()
  private readonly game: string
  private readonly store: Store

  constructor(game: string, store: Store) {
    this.game = game
    this.store = store
  }

  /** Alguien abre la app, o cambia si se oculta. */
  enter(session: Session, now: number): void {
    this.leave(session)
    const account = this.store.find(session.hash)
    if (!account) return session.send({ t: 'me', pid: null, stats: NOTHING, friends: [] })
    session.account = account.id
    this.store.seen(account.id, now)
    const known = this.online.get(account.id)
    if (known) known.sessions.add(session)
    else this.online.set(account.id, { pid: account.pid, sessions: new Set([session]), ...this.load(account.id) })
    this.changed(account.id)
  }

  leave(session: Session): void {
    const id = session.account
    if (id === null) return
    session.account = null
    this.changed(id)
    const online = this.online.get(id)
    online?.sessions.delete(session)
    if (online && !online.sessions.size) this.online.delete(id)
  }

  /** Cambia lo que ven de él: conectado, jugando, oculto... */
  changed(id: number): void {
    this.dirty.add(id)
    for (const friend of this.online.get(id)?.friends ?? []) this.dirty.add(friend.id)
  }

  /** Cambian sus resultados o sus compañeros: a leerlos otra vez. */
  reload(id: number): void {
    const online = this.online.get(id)
    if (!online) return
    this.changed(id)
    Object.assign(online, this.load(id))
    this.changed(id)
  }

  /** La cuenta ya no existe, o es otra: sus conexiones vuelven a entrar. */
  reenter(id: number, now: number): void {
    const online = this.online.get(id)
    for (const friend of online?.friends ?? []) this.reload(friend.id)
    for (const session of Array.from(online?.sessions ?? [])) this.enter(session, now)
  }

  private load(id: number): Pick<Online, 'stats' | 'friends'> {
    return { stats: this.store.stats(id, this.game), friends: this.store.friends(id, this.game) }
  }

  private visible(id: number): boolean {
    return [...(this.online.get(id)?.sessions ?? [])].some((s) => !s.hidden)
  }

  friend(id: number, pid: unknown): Friend | null {
    const friends = this.online.get(id)?.friends ?? this.store.friends(id, this.game)
    return friends.find((f) => f.pid === pid) ?? null
  }

  /** Manda un aviso a un compañero que está a la vista. */
  notify(from: number, to: Friend, message: ServerMessage): void {
    const online = this.online.get(to.id)
    if (!online?.friends.some((f) => f.id === from)) return
    for (const session of online.sessions) if (!session.hidden) session.send(message)
  }

  /** `busy` son los que están en una sala. */
  flush(busy: () => Set<number>): void {
    if (!this.dirty.size) return
    const seated = busy()
    for (const id of this.dirty) {
      const me = this.online.get(id)
      if (!me) continue
      const friends = me.friends.map(({ id: other, pid, nick, won, lost }) => {
        const state = !this.visible(other) ? ('off' as const) : seated.has(other) ? ('busy' as const) : ('on' as const)
        return { pid, nick, won, lost, state }
      })
      for (const session of me.sessions) session.send({ t: 'me', pid: me.pid, stats: me.stats, friends })
    }
    this.dirty.clear()
  }
}
