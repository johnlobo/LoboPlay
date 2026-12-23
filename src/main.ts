/** El proceso: `node src/main.ts`. Las partidas están en memoria: al parar se pierden las que haya en marcha. */
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { catdoku, type PackedBoard } from './games/catdoku/game.ts'
import { DEFAULTS, startServer, type Entry } from './server.ts'
import { Store } from './store.ts'

const json = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))

/** Webs de un juego: ORIGINS_<JUEGO>, separadas por comas. Sin ella, la de desarrollo. */
const origins = (name: string) =>
  (process.env[`ORIGINS_${name.toUpperCase()}`] ?? 'http://localhost:5173').split(',').map((o) => o.trim())

const games: Record<string, Entry> = {
  catdoku: { game: catdoku(json('games/catdoku/boards.json') as PackedBoard[]), origins: origins('catdoku') },
}

/** Carpeta de los resultados y sus copias. */
const data = process.env.DATA ?? 'data'
mkdirSync(data, { recursive: true })
const store = new Store(join(data, 'loboplay.db'))

function upkeep(): void {
  try {
    store.backup(join(data, 'copias'), Date.now())
    store.purge(Date.now())
  } catch (e) {
    console.error('Mantenimiento de la base de datos:', e)
  }
}
upkeep()
setInterval(upkeep, 60 * 60_000)

const port = Number(process.env.PORT ?? 8787)
const server = startServer(games, DEFAULTS, store, port)
for (const [name, entry] of Object.entries(games)) console.log(`/partidas/${name}: ${entry.origins.join(' ')}`)

for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    server.stop()
    setTimeout(() => {
      store.close()
      process.exit(0)
    }, 500)
  })
