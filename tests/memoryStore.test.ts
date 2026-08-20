import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NEIGHBOURHOODS } from '@/data/seed/neighbourhoods'
import { MemoryStore, type CorpusSnapshot } from '@/services/db/memory'
import { SqliteStore } from '@/services/db/sqlite'
import type { Store } from '@/services/db/types'
import { ingest } from '@/services/restaurants/aggregate'
import { spin } from '@/services/recommendation/roulette'
import { defaultFilters } from '@/services/restaurants/types'

/**
 * Driver parity.
 *
 * The memory store exists so the app can be deployed without a database, which
 * means it is serving real users on the same code paths as SQLite and
 * Postgres. Anything it does differently is a bug that only shows up in
 * production — the first version of it silently returned empty `signals`
 * because it stored restaurants verbatim instead of fanning them out into
 * source records the way the SQL stores do. These tests run one ingest into
 * each driver and demand the same answers.
 */

const AREA = { lat: 51.5074, lng: -0.1278, radiusMeters: 25_000 }
const SOHO = NEIGHBOURHOODS.find((n) => n.id === 'soho')!

let dir: string
let sqlite: Store
let memory: MemoryStore

async function fill(store: Store) {
  await store.init()
  await store.upsertNeighbourhoods(NEIGHBOURHOODS)
  await ingest(store, AREA, defaultFilters(), { enrichLimit: 1000 })
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'roulette-parity-'))
  sqlite = new SqliteStore(join(dir, 'parity.db'))
  memory = new MemoryStore()
  await fill(sqlite)
  await fill(memory)
}, 120_000)

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('MemoryStore matches SqliteStore', () => {
  it('holds the same corpus', async () => {
    expect(await memory.countRestaurants()).toBe(await sqlite.countRestaurants())
  })

  it('ranks the corpus identically', async () => {
    const a = (await sqlite.listScored('v1', 500)).map((s) => s.restaurant.id)
    const b = (await memory.listScored('v1', 500)).map((s) => s.restaurant.id)
    expect(b).toEqual(a)
  })

  it('returns the same restaurants within a radius, in the same order', async () => {
    const a = await sqlite.loadScoredWithinRadius(SOHO, 2000, 'v1')
    const b = await memory.loadScoredWithinRadius(SOHO, 2000, 'v1')

    expect(b.map((r) => r.restaurant.id)).toEqual(a.map((r) => r.restaurant.id))
    for (let i = 0; i < a.length; i++) {
      expect(b[i].distanceMeters).toBeCloseTo(a[i].distanceMeters!, 6)
      expect(b[i].score.rouletteScore).toBe(a[i].score.rouletteScore)
    }
  })

  /** The regression that motivated this file. */
  it('rebuilds per-source signals on read rather than losing them', async () => {
    const [one] = await memory.listScored('v1', 1)
    const mirror = await sqlite.getRestaurant(one.restaurant.id)

    expect(Object.keys(one.restaurant.signals ?? {}).length).toBeGreaterThan(0)
    expect(Object.keys(one.restaurant.signals ?? {}).sort()).toEqual(
      Object.keys(mirror!.signals ?? {}).sort(),
    )
  })

  it('stores a source record per platform, with provenance intact', async () => {
    const [one] = await memory.listScored('v1', 1)
    const mine = await memory.getSources(one.restaurant.id)
    const theirs = await sqlite.getSources(one.restaurant.id)

    expect(mine.length).toBe(theirs.length)
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((s) => s.provenance === 'mock')).toBe(true)
  })

  it('resolves neighbourhoods the same way', async () => {
    for (const q of ['Soho', 'SE15', 'exmouth market', 'london fields', 'Paris']) {
      expect((await memory.findNeighbourhood(q))?.id ?? null).toBe(
        (await sqlite.findNeighbourhood(q))?.id ?? null,
      )
    }
  })

  it('produces the same spin for the same seed', async () => {
    const a = await sqlite.loadScoredWithinRadius(SOHO, 2000, 'v1')
    const b = await memory.loadScoredWithinRadius(SOHO, 2000, 'v1')

    for (const seed of [1, 7, 42]) {
      const args = { filters: defaultFilters(), mode: 'roulette' as const, tasteGraph: null, excludeIds: [], seed }
      expect(spin({ ...args, candidates: b }).chosen?.restaurant.id).toBe(
        spin({ ...args, candidates: a }).chosen?.restaurant.id,
      )
    }
  })
})

describe('Snapshot hydration', () => {
  /** A snapshot round-trip must reproduce the store it was taken from. */
  it('restores a corpus that still scores and spins identically', async () => {
    const scored = await memory.listScored('v1', 1000)

    const snapshot: CorpusSnapshot = {
      version: 1,
      generatedAt: new Date().toISOString(),
      weightsVersion: 'v1',
      neighbourhoods: await memory.listNeighbourhoods(),
      restaurants: scored.map(({ restaurant }) => {
        const { signals: _s, ...rest } = restaurant
        return rest as typeof restaurant
      }),
      intelligence: scored.map((s) => ({
        restaurantId: s.restaurant.id,
        intelligence: s.intelligence,
      })),
      scores: scored.map((s) => ({ restaurantId: s.restaurant.id, score: s.score })),
      sources: (
        await Promise.all(scored.map((s) => memory.getSources(s.restaurant.id)))
      ).flat(),
    }

    // Through JSON, because that is how it actually travels.
    const restored = new MemoryStore(JSON.parse(JSON.stringify(snapshot)) as CorpusSnapshot)
    await restored.init()

    expect(await restored.countRestaurants()).toBe(scored.length)
    expect((await restored.listScored('v1', 1000)).map((s) => s.restaurant.id)).toEqual(
      scored.map((s) => s.restaurant.id),
    )

    const [top] = await restored.listScored('v1', 1)
    expect(Object.keys(top.restaurant.signals ?? {}).length).toBeGreaterThan(0)

    const near = await restored.loadScoredWithinRadius(SOHO, 2000, 'v1')
    expect(near.length).toBeGreaterThan(0)
    expect(near.every((r) => (r.distanceMeters ?? 0) <= 2000)).toBe(true)
  })

  it('refuses a snapshot from an incompatible build', async () => {
    const bad = { version: 99, neighbourhoods: [], restaurants: [], intelligence: [], scores: [], sources: [] }
    await expect(new MemoryStore(bad as unknown as CorpusSnapshot).init()).rejects.toThrow(
      /version 99/,
    )
  })
})
