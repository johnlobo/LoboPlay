import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { fingerprint, FORGET_MS, MAX_DAILY, Store } from '../src/store.ts'
import type { Report } from '../src/rooms.ts'

const DAY = 24 * 60 * 60_000
const NOW = 1_800_000_000_000

function setup(...nicks: string[]) {
  const store = new Store(':memory:')
  const ids = nicks.map((nick) => store.create('h' + nick, nick, NOW).id)
  let at = NOW
  /** Una partida: las cuentas, de la primera a la última. */
  const play = (order: number[], extra: Partial<Report['players'][number]> = {}, mode = 'race', size = 6) =>
    store.record(
      'catdoku',
      {
        mode,
        size,
        players: order.map((account, k) => ({
          account, place: k + 1, won: k === 0, rounds: 2, roundsWon: k ? 0 : 2, score: 12 - k, misses: k, best: null, ...extra,
        })),
      },
      ++at,
    )
  return { store, ids, play }
}

it('suma partidas, rachas, modos y tiempos', () => {
  const { store, ids: [a, b], play } = setup('Ana', 'Beto')
  play([a, b], { best: 90_000 })
  play([a, b], { best: 70_000 })
  play([b, a], {}, 'conquest', 9)
  play([a, b], { best: 200_000 }, 'race', 7)
  expect(store.stats(a, 'catdoku')).toEqual({
    played: 4, won: 3, rounds: 8, roundsWon: 6, score: 47, misses: 1, streak: 1, bestStreak: 2,
    modes: [{ mode: 'conquest', played: 1, won: 0 }, { mode: 'race', played: 3, won: 3 }],
    best: [{ size: 6, ms: 70_000 }, { size: 7, ms: 200_000 }],
  })
  expect(store.stats(a, 'otro').played).toBe(0)
  expect(store.friends(a, 'otro')).toEqual([])
})

it('cuenta quién queda por delante de quién, también entre tres y con empates', () => {
  const { store, ids: [a, b, c], play } = setup('Ana', 'Beto', 'Clara')
  play([a, b, c])
  play([c, b, a])
  play([a, b], { place: 1, won: false })
  expect(store.friends(b, 'catdoku').map(({ nick, won, lost }) => [nick, won, lost])).toEqual([['Ana', 1, 1], ['Clara', 1, 1]])
  expect(store.friends(a, 'catdoku').map(({ nick, won, lost }) => [nick, won, lost])).toEqual([['Beto', 1, 1], ['Clara', 1, 1]])
})

it('quitar a alguien es para los dos, hasta que vuelvan a jugar', () => {
  const { store, ids: [a, b], play } = setup('Ana', 'Beto')
  play([a, b])
  store.remove(a, b)
  expect(store.friends(a, 'catdoku')).toEqual([])
  expect(store.friends(b, 'catdoku')).toEqual([])
  expect(store.stats(a, 'catdoku').played).toBe(1)
  play([b, a])
  expect(store.friends(b, 'catdoku')[0]).toMatchObject({ nick: 'Ana', won: 1, lost: 1 })
})

it('otro móvil sigue siendo el mismo, y si ya había jugado se suma', () => {
  const { store, ids: [a, b, old], play } = setup('Ana', 'Beto', 'Vieja')
  play([a, b])
  play([old, b])
  play([a, old]) // contra uno mismo: solo cabe un resultado
  store.adopt('hnueva', a)
  expect(store.find('hnueva')!.id).toBe(a)
  store.adopt('hVieja', a)
  expect(store.find('hVieja')!.id).toBe(a)
  expect(store.stats(a, 'catdoku')).toMatchObject({ played: 3, won: 3 })
  expect(store.friends(b, 'catdoku')).toMatchObject([{ nick: 'Ana', won: 0, lost: 2 }])
  store.adopt('hVieja', a)
  expect(store.stats(a, 'catdoku').played).toBe(3)
})

it('borrar los datos no toca los totales de los demás', () => {
  const { store, ids: [a, b], play } = setup('Ana', 'Beto')
  play([a, b])
  store.wipe(b)
  expect(store.find('hBeto')).toBeNull()
  expect(store.friends(a, 'catdoku')).toEqual([])
  expect(store.stats(a, 'catdoku')).toMatchObject({ played: 1, won: 1 })
  play([a, b]) // aún estaba en la sala: solo cuenta para quien existe
  expect(store.stats(a, 'catdoku').played).toBe(2)
})

it('olvida a quien no viene en un año y a quien nunca jugó', () => {
  const { store, ids: [a, b], play } = setup('Ana', 'Beto', 'Mirón')
  play([a, b])
  store.purge(NOW + 8 * DAY)
  expect([store.find('hAna'), store.find('hBeto')]).not.toContain(null)
  expect(store.find('hMirón')).toBeNull()
  store.seen(a, NOW + 300 * DAY, 'Anita')
  store.purge(NOW + FORGET_MS + DAY)
  expect(store.find('hAna')).not.toBeNull()
  expect(store.find('hBeto')).toBeNull()
})

it('no apunta partidas sin fin a quien juega como un programa', () => {
  const { store, ids: [a, b], play } = setup('Ana', 'Beto')
  for (let k = 0; k < MAX_DAILY + 5; k++) play([a, b])
  expect(store.stats(a, 'catdoku').played).toBe(MAX_DAILY)
})

it('hace una copia al día, guarda siete y se puede abrir', () => {
  const folder = mkdtempSync(join(tmpdir(), 'loboplay-'))
  try {
    const { store, ids: [a, b], play } = setup('Ana', 'Beto')
    play([a, b])
    for (let d = 0; d < 9; d++) {
      store.backup(folder, NOW + d * DAY)
      store.backup(folder, NOW + d * DAY + 1000)
    }
    const copies = readdirSync(folder).sort()
    expect(copies).toHaveLength(7)
    const copy = new Store(join(folder, copies[0]))
    expect(copy.stats(a, 'catdoku').played).toBe(1)
    copy.close()
  } finally {
    rmSync(folder, { recursive: true })
  }
})

it('la clave no se guarda: solo su huella', () => {
  const key = 'k'.repeat(43)
  expect(fingerprint(key)).toMatch(/^[\w-]{43}$/)
  expect(fingerprint(key)).not.toBe(key)
  for (const bad of ['', 'corta', 'x'.repeat(44), "'; DROP TABLE players; --".padEnd(43), null, 5, {}]) expect(fingerprint(bad)).toBeNull()
})
