/** El proceso: `node src/main.ts`. Todo está en memoria: al parar se pierden las partidas. */
import { readFileSync } from 'node:fs'
import { catdoku, type PackedBoard } from './games/catdoku/game.ts'
import { DEFAULTS, startServer, type Entry } from './server.ts'

const json = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))

/** Webs de un juego: ORIGINS_<JUEGO>, separadas por comas. Sin ella, la de desarrollo. */
const origins = (name: string) =>
  (process.env[`ORIGINS_${name.toUpperCase()}`] ?? 'http://localhost:5173').split(',').map((o) => o.trim())

const games: Record<string, Entry> = {
  catdoku: { game: catdoku(json('games/catdoku/boards.json') as PackedBoard[]), origins: origins('catdoku') },
}

const port = Number(process.env.PORT ?? 8787)
const server = startServer(games, DEFAULTS, port)
for (const [name, entry] of Object.entries(games)) console.log(`/partidas/${name}: ${entry.origins.join(' ')}`)

for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    server.stop()
    setTimeout(() => process.exit(0), 500)
  })
