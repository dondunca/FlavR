import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { NEIGHBOURHOODS } from '@/data/seed/neighbourhoods'
import { PostgresStore } from '@/services/db/postgres'
import type { ScoredRestaurant, Store } from '@/services/db/types'
import { ingest } from '@/services/restaurants/aggregate'
import { spin } from '@/services/recommendation/roulette'
import { defaultFilters } from '@/services/restaurants/types'

/**
 * Postgres store, exercised against a real Postgres engine.
 *
 * PGlite is Postgres 18 compiled to WASM, so this runs the actual migration and
 * the actual SQL — not a mock. It has no PostGIS, which is the more demanding
 * case: it proves the bounding-box + haversine fallback is correct, which is
 * the path any plain-Postgres host will take.
 *
 * The `pg` Pool cannot talk to PGlite, so the store's query method is pointed
 * at PGlite for the test. Everything above that — every statement, every row
 * mapper, every type coercion — is the real implementation.
 */

let pglite: PGlite
let store: Store

beforeAll(async () => {
  pglite = await new PGlite()

  const migration = readFileSync('supabase/migrations/0001_init.sql', 'utf8')
  // pg_trgm is unavailable in PGlite; the index it backs is an optimisation.
  await pglite.exec(
    migration
      .replace(/create extension if not exists pg_trgm;.*/g, '')
      .replace(/create index restaurants_name_trgm_idx[^;]+;/g, ''),
  )

  store = new PostgresStore('postgres://unused')
  // Redirect the store's queries at the in-process engine.
  ;(store as unknown as { query: unknown }).query = async (
    text: string,
    params: unknown[] = [],
  ) => (await pglite.query(text, params)).rows
  await store.init()
}, 120_000)

afterAll(async () => {
  await pglite?.close()
})

describe('Schema', () => {
  it('applies the migration without PostGIS', async () => {
    const rows = await pglite.query<{ table_name: string }>(
      `select table_name from information_schema.tables
       where table_schema = 'public' order by table_name`,
    )
    const tables = rows.rows.map((r) => r.table_name)
    expect(tables).toEqual(
      expect.arrayContaining([
        'admin_overrides', 'feedback', 'neighbourhoods', 'restaurant_intelligence',
        'restaurant_scores', 'restaurant_sources', 'restaurants', 'spins',
        'taste_graph', 'users',
      ]),
    )
  })
})

describe('Full pipeline against Postgres', () => {
  let scored: ScoredRestaurant[]

  beforeAll(async () => {
    await store.upsertNeighbourhoods(NEIGHBOURHOODS)
    await ingest(
      store,
      { lat: 51.5074, lng: -0.1278, radiusMeters: 25_000 },
      defaultFilters(),
      { enrichLimit: 500 },
    )
    scored = await store.listScored('v1', 500)
  }, 180_000)

  it('ingests and scores the corpus', () => {
    expect(scored.length).toBeGreaterThan(100)
  })

  it('round-trips arrays, jsonb and dates intact', async () => {
    const entry = scored.find((s) => s.restaurant.cuisines.length > 0)!
    const reloaded = (await store.getRestaurant(entry.restaurant.id))!

    expect(reloaded.cuisines).toEqual(entry.restaurant.cuisines) // text[]
    expect(reloaded.priceLevel).toBe(entry.restaurant.priceLevel) // smallint
    expect(typeof reloaded.chainProbability).toBe('number') // double precision
    expect(reloaded.signals.google?.rating).toBeCloseTo(
      entry.restaurant.signals.google!.rating,
      5,
    ) // jsonb
    if (entry.restaurant.openingHours) {
      expect(reloaded.openingHours?.periods.length).toBeGreaterThan(0)
    }
  })

  it('preserves the unclamped raw score, including negatives', async () => {
    const trap = scored.find((s) => s.restaurant.name.startsWith('Angus Steakhouse'))
    if (!trap) return
    const reloaded = (await store.getScore(trap.restaurant.id, 'v1'))!
    expect(reloaded.rawScore).toBeLessThan(0)
    expect(reloaded.rouletteScore).toBe(0)
  })

  it('stores the full score decomposition', async () => {
    const entry = scored[0]
    const reloaded = (await store.getScore(entry.restaurant.id, 'v1'))!
    expect(reloaded.components).toHaveLength(7)
    expect(reloaded.components[0].explanation.length).toBeGreaterThan(10)
  })
})

describe('Radius queries without PostGIS', () => {
  it('returns only restaurants inside the radius, nearest first', async () => {
    const soho = NEIGHBOURHOODS.find((n) => n.id === 'soho')!
    const near = await store.loadScoredWithinRadius(soho, 1000, 'v1')

    expect(near.length).toBeGreaterThan(0)
    expect(near.every((r) => (r.distanceMeters ?? 0) <= 1000)).toBe(true)

    const distances = near.map((r) => r.distanceMeters ?? 0)
    expect([...distances].sort((a, b) => a - b)).toEqual(distances)
  })

  it('agrees with the in-process haversine to within a metre', async () => {
    const soho = NEIGHBOURHOODS.find((n) => n.id === 'soho')!
    const { haversine } = await import('@/services/geo')
    const near = await store.loadScoredWithinRadius(soho, 2000, 'v1')

    for (const entry of near.slice(0, 15)) {
      const expected = haversine(soho, entry.restaurant)
      expect(Math.abs((entry.distanceMeters ?? 0) - expected)).toBeLessThan(1)
    }
  })

  it('handles an unbounded radius', async () => {
    const soho = NEIGHBOURHOODS.find((n) => n.id === 'soho')!
    const all = await store.loadScoredWithinRadius(soho, Infinity, 'v1')
    expect(all.length).toBeGreaterThan(100)
  })

  it('widens results monotonically with the radius', async () => {
    const soho = NEIGHBOURHOODS.find((n) => n.id === 'soho')!
    const counts: number[] = []
    for (const r of [500, 1000, 2000, 5000]) {
      counts.push((await store.loadScoredWithinRadius(soho, r, 'v1')).length)
    }
    for (let i = 1; i < counts.length; i++) {
      expect(counts[i]).toBeGreaterThanOrEqual(counts[i - 1])
    }
  })
})

describe('Location search', () => {
  it('resolves by name, alias and postcode prefix', async () => {
    expect((await store.findNeighbourhood('Soho'))?.id).toBe('soho')
    // London Fields is its own area now, not a Hackney alias — a more precise
    // answer, and the one a Londoner would give.
    expect((await store.findNeighbourhood('london fields'))?.id).toBe('london-fields')
    expect((await store.findNeighbourhood('Hackney Central'))?.id).toBe('hackney')
    expect((await store.findNeighbourhood('exmouth market'))?.id).toBe('clerkenwell')
    expect((await store.findNeighbourhood('SE15'))?.id).toBe('peckham')
    expect(await store.findNeighbourhood('Paris')).toBeNull()
  })
})

describe('Feedback, taste graph and spins', () => {
  it('round-trips the learning tables', async () => {
    const scored = await store.listScored('v1', 5)
    const target = scored[0].restaurant.id

    await store.ensureUser('pg_user')
    await store.ensureUser('pg_user') // idempotent
    await store.addFeedback({
      userId: 'pg_user', restaurantId: target, phase: 'reaction', action: 'love',
    })
    await store.addFeedback({
      userId: 'pg_user', restaurantId: target, phase: 'visit', action: 'amazing',
    })

    const feedback = await store.listFeedback('pg_user')
    expect(feedback).toHaveLength(2)
    expect(feedback.map((f) => f.action)).toEqual(
      expect.arrayContaining(['love', 'amazing']),
    )

    await store.putTasteGraph('pg_user', { cuisineAffinity: { turkish: 1 }, sampleSize: 2 })
    const graph = (await store.getTasteGraph('pg_user')) as { sampleSize: number }
    expect(graph.sampleSize).toBe(2)

    const spinId = await store.recordSpin({
      userId: 'pg_user',
      mode: 'roulette',
      filters: defaultFilters(),
      originLat: 51.5,
      originLng: -0.13,
      candidateCount: 12,
      poolThreshold: 80,
      selectedRestaurant: target,
      selectionReason: 'weighted',
    })
    expect(spinId).toBeGreaterThan(0)

    const recent = await store.recentSpins('pg_user', 5)
    expect(recent[0].selectedRestaurant).toBe(target)
    expect(recent[0].filters.adventure).toBeCloseTo(defaultFilters().adventure, 5)
  })
})

describe('Admin overrides', () => {
  it('upserts and reads back an override', async () => {
    const scored = await store.listScored('v1', 3)
    const id = scored[0].restaurant.id

    await store.putOverride({
      restaurantId: id, field: 'chain_tier', value: 'national_chain', note: 'test',
    })
    await store.putOverride({
      restaurantId: id, field: 'chain_tier', value: 'small_local_group', note: 'corrected',
    })

    const overrides = await store.listOverrides(id)
    expect(overrides).toHaveLength(1) // upsert, not duplicate
    expect(overrides[0].value).toBe('small_local_group')
    expect((await store.listOverrides()).length).toBeGreaterThan(0)
  })
})

describe('Spinning against Postgres', () => {
  it('produces a result and never a chain by default', async () => {
    const soho = NEIGHBOURHOODS.find((n) => n.id === 'soho')!
    const candidates = await store.loadScoredWithinRadius(soho, 2000, 'v1')

    for (let seed = 0; seed < 40; seed++) {
      const result = spin({
        candidates, filters: defaultFilters(), mode: 'roulette',
        tasteGraph: null, excludeIds: [], seed,
      })
      expect(result.chosen).not.toBeNull()
      expect(['independent', 'small_local_group']).toContain(
        result.chosen!.restaurant.chainTier,
      )
    }
  })
})
