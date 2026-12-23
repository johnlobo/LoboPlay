/**
 * Lo que se guarda: quién ha jugado y qué sacó en cada partida, en un fichero
 * SQLite. Sin correos ni contraseñas: cada móvil tiene una clave al azar, y
 * aquí solo está su huella (SHA-256), que no sirve para entrar.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { Stats } from './protocol.ts'
import type { Report } from './rooms.ts'

const DAY = 24 * 60 * 60_000
/** Quien no aparece en un año se borra; quien entró y no llegó a jugar, en una semana. */
export const FORGET_MS = 365 * DAY
const UNUSED_MS = 7 * DAY
/** Partidas que se apuntan a un jugador en 24 horas: más es un programa. */
export const MAX_DAILY = 200
export const MAX_FRIENDS = 50
/** Tope del fichero, en páginas de 4 KB: 100 MB. */
const MAX_PAGES = 25_600
const BACKUPS = 7

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS players (
    id INTEGER PRIMARY KEY AUTOINCREMENT, pid TEXT NOT NULL UNIQUE, nick TEXT NOT NULL, seen INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS keys (
    hash TEXT PRIMARY KEY, player INTEGER NOT NULL REFERENCES players ON DELETE CASCADE
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS keys_player ON keys (player);
  CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY, game TEXT NOT NULL, mode TEXT NOT NULL, size INTEGER NOT NULL, at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS results (
    match INTEGER NOT NULL REFERENCES matches ON DELETE CASCADE,
    player INTEGER NOT NULL REFERENCES players ON DELETE CASCADE,
    place INTEGER NOT NULL, won INTEGER NOT NULL,
    rounds INTEGER NOT NULL, rounds_won INTEGER NOT NULL,
    score INTEGER NOT NULL, misses INTEGER NOT NULL, best INTEGER,
    PRIMARY KEY (match, player)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS results_player ON results (player, match);
  CREATE TABLE IF NOT EXISTS removed (
    owner INTEGER NOT NULL REFERENCES players ON DELETE CASCADE,
    other INTEGER NOT NULL REFERENCES players ON DELETE CASCADE,
    PRIMARY KEY (owner, other)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS removed_other ON removed (other);
`

export interface Account {
  id: number
  /** Cómo lo conocen los demás. No sirve para entrar como él. */
  pid: string
}

export interface Friend extends Account {
  nick: string
  last: number
  won: number
  lost: number
}

/** La huella de la clave de un móvil, o null si no es una clave. */
export function fingerprint(key: unknown): string | null {
  return typeof key === 'string' && /^[\w-]{43}$/.test(key) ? createHash('sha256').update(key).digest('base64url') : null
}

export class Store {
  private readonly db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;
      PRAGMA temp_store = MEMORY; PRAGMA max_page_count = ${MAX_PAGES};`)
    this.db.exec(SCHEMA)
  }

  private all<T>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...values) as T[]
  }

  private one<T>(sql: string, ...values: SQLInputValue[]): T | null {
    return (this.db.prepare(sql).get(...values) as T | undefined) ?? null
  }

  private run(sql: string, ...values: SQLInputValue[]): void {
    this.db.prepare(sql).run(...values)
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      // Con el disco lleno SQLite ya la ha deshecho él
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw e
    }
  }

  find(hash: string): Account | null {
    return this.one('SELECT p.id, p.pid FROM keys k JOIN players p ON p.id = k.player WHERE k.hash = ?', hash)
  }

  create(hash: string, nick: string, now: number): Account {
    return this.transaction(() => {
      const pid = randomBytes(9).toString('base64url')
      this.run('INSERT INTO players (pid, nick, seen) VALUES (?, ?, ?)', pid, nick, now)
      const account = this.one<Account>('SELECT id, pid FROM players WHERE pid = ?', pid)!
      this.run('INSERT INTO keys (hash, player) VALUES (?, ?)', hash, account.id)
      return account
    })
  }

  /** Ha venido. Con `nick`, así se llama ahora. */
  seen(id: number, now: number, nick: string | null = null): void {
    this.run(
      'UPDATE players SET seen = ?1, nick = coalesce(?2, nick) WHERE id = ?3 AND (seen < ?1 - ?4 OR nick <> coalesce(?2, nick))',
      now, nick, id, DAY / 4,
    )
  }

  record(game: string, { mode, size, players }: Report, now: number): void {
    this.transaction(() => {
      const known = players.filter(
        ({ account }) =>
          this.one('SELECT 1 FROM players WHERE id = ?', account) &&
          this.one<{ n: number }>(
            'SELECT count(*) AS n FROM results r JOIN matches m ON m.id = r.match WHERE r.player = ? AND m.at > ?',
            account, now - DAY,
          )!.n < MAX_DAILY,
      )
      if (!known.length) return
      const { id } = this.one<{ id: number }>(
        'INSERT INTO matches (game, mode, size, at) VALUES (?, ?, ?, ?) RETURNING id', game, mode, size, now,
      )!
      for (const p of known) {
        this.run(
          'INSERT INTO results VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          id, p.account, p.place, Number(p.won), p.rounds, p.roundsWon, p.score, p.misses, p.best,
        )
        this.run('UPDATE players SET seen = ? WHERE id = ?', now, p.account)
        // Volver a jugar juntos los vuelve a hacer compañeros
        for (const q of known) this.run('DELETE FROM removed WHERE owner = ? AND other = ?', p.account, q.account)
      }
    })
  }

  stats(player: number, game: string): Stats {
    const FROM = 'FROM results r JOIN matches m ON m.id = r.match WHERE r.player = ? AND m.game = ?'
    const total = this.one<Omit<Stats, 'streak' | 'bestStreak' | 'modes' | 'best'>>(
      `SELECT count(*) AS played, coalesce(sum(won), 0) AS won, coalesce(sum(rounds), 0) AS rounds,
        coalesce(sum(rounds_won), 0) AS roundsWon, coalesce(sum(score), 0) AS score, coalesce(sum(misses), 0) AS misses ${FROM}`,
      player, game,
    )!
    let streak = 0
    let bestStreak = 0
    for (const { won } of this.all<{ won: number }>(`SELECT won ${FROM} ORDER BY r.match`, player, game)) {
      streak = won ? streak + 1 : 0
      bestStreak = Math.max(bestStreak, streak)
    }
    const modes = this.all<{ mode: string; played: number; won: number }>(
      `SELECT mode, count(*) AS played, sum(won) AS won ${FROM} GROUP BY mode`, player, game,
    )
    const best = this.all<{ size: number; ms: number }>(
      `SELECT size, min(best) AS ms ${FROM} AND best IS NOT NULL GROUP BY size ORDER BY size`, player, game,
    )
    // node:sqlite devuelve objetos sin prototipo
    return { ...total, streak, bestStreak, modes: modes.map((m) => ({ ...m })), best: best.map((b) => ({ ...b })) }
  }

  /** Con quién ha jugado, los últimos primero, y cuántas veces quedó cada uno por delante. */
  friends(player: number, game: string): Friend[] {
    return this.all<Friend>(
      `SELECT p.id, p.pid, p.nick, max(m.at) AS last, sum(a.place < b.place) AS won, sum(a.place > b.place) AS lost
       FROM results a JOIN results b ON b.match = a.match AND b.player <> a.player
       JOIN matches m ON m.id = a.match JOIN players p ON p.id = b.player
       WHERE a.player = ?1 AND m.game = ?2 AND NOT EXISTS (
         SELECT 1 FROM removed x WHERE (x.owner = ?1 AND x.other = p.id) OR (x.owner = p.id AND x.other = ?1))
       GROUP BY p.id ORDER BY last DESC LIMIT ${MAX_FRIENDS}`,
      player, game,
    ).map((f) => ({ ...f }))
  }

  /** Dejan de verse los dos. Los resultados se quedan. */
  remove(owner: number, other: number): void {
    this.run('INSERT OR IGNORE INTO removed VALUES (?, ?)', owner, other)
  }

  /** El móvil con esta clave pasa a ser `to`. Si ya había jugado como otro, se suman. */
  adopt(hash: string, to: number): void {
    const from = this.find(hash)
    if (from?.id === to) return
    this.transaction(() => {
      if (!from) return this.run('INSERT INTO keys (hash, player) VALUES (?, ?)', hash, to)
      this.run('UPDATE keys SET player = ? WHERE player = ?', to, from.id)
      // OR IGNORE: en una partida entre los dos solo cabe un resultado
      this.run('UPDATE OR IGNORE results SET player = ? WHERE player = ?', to, from.id)
      this.run('UPDATE OR IGNORE removed SET owner = ? WHERE owner = ?', to, from.id)
      this.run('UPDATE OR IGNORE removed SET other = ? WHERE other = ?', to, from.id)
      this.run('DELETE FROM players WHERE id = ?', from.id)
    })
  }

  /** Borra a un jugador, sus claves y sus resultados. */
  wipe(player: number): void {
    this.transaction(() => {
      this.run('DELETE FROM players WHERE id = ?', player)
      this.dropEmpty()
    })
  }

  private dropEmpty(): void {
    this.run('DELETE FROM matches WHERE id NOT IN (SELECT match FROM results)')
  }

  /** Olvida a quien ya no viene. */
  purge(now: number): void {
    this.transaction(() => {
      this.run(
        'DELETE FROM players WHERE seen < ? OR (seen < ? AND id NOT IN (SELECT player FROM results))',
        now - FORGET_MS, now - UNUSED_MS,
      )
      this.dropEmpty()
    })
  }

  /** La copia del día, si falta. Se guardan las últimas siete. */
  backup(folder: string, now: number): void {
    mkdirSync(folder, { recursive: true })
    const today = join(folder, `loboplay-${new Date(now).toISOString().slice(0, 10)}.db`)
    if (!existsSync(today)) this.run('VACUUM INTO ?', today)
    const copies = readdirSync(folder).filter((f) => /^loboplay-\d{4}-\d\d-\d\d\.db$/.test(f)).sort()
    for (const old of copies.slice(0, -BACKUPS)) rmSync(join(folder, old))
  }

  close(): void {
    this.db.close()
  }
}
