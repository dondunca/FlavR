import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NEIGHBOURHOODS } from '@/data/seed/neighbourhoods'
import { SqliteStore } from '@/services/db/sqlite'
import type { Store } from '@/services/db/types'
import { ingest } from '@/services/restaurants/aggregate'
import { defaultFilters } from '@/services/restaurants/types'
import { BudgetExceededError, RequestBudget, clearCache, pricedFetch } from '@/services/http/budget'
import { tileArea, haversine } from '@/services/geo'
import { prescore, shortlist } from '@/services/scoring/prescore'

/**
 * Cost controls for the two-phase ingest.
 *
 * Google Places bills per request with the price set by the field mask, so
 * these are correctness tests about money: the ceiling must actually stop
 * spending, the cache must actually prevent re-spending, and — the one that
 * matters most for the product — shortlisting on cheap data must not quietly
 * discard the hidden gems the engine exists to find.
 */

const AREA = { lat: 51.5074, lng: -0.1278, radiusMeters: 25_000 }

describe('Request budget', () => {
  it('throws once the ceiling is reached', () => {
    const budget = new RequestBudget(3, 'test')
    budget.spend()
    budget.spend()
    budget.spend()
    expect(() => budget.spend()).toThrow(BudgetExceededError)
  })

  it('reports affordability so callers can stop cleanly', () => {
    const budget = new RequestBudget(2, 'test')
    budget.spend()
    expect(budget.canAfford()).toBe(true)
    budget.spend()
    expect(budget.canAfford()).toBe(false)
  })

  it('does not charge for a cache hit', async () => {
    clearCache()
    const budget = new RequestBudget(10, 'test')
    let calls = 0
    const perform = async () => {
      calls++
      return { value: 42 }
    }

    await pricedFetch({ key: 'test:cache-key', budget }, perform)
    await pricedFetch({ key: 'test:cache-key', budget }, perform)
    await pricedFetch({ key: 'test:cache-key', budget }, perform)

    expect(calls).toBe(1)
    expect(budget.stats.spent).toBe(1)
    expect(budget.stats.cacheHits).toBe(2)
    clearCache()
  })
})

describe('Area tiling', () => {
  /**
   * Nearby Search caps at 20 results with no pagination, so a single wide call
   * silently returns 20 restaurants for all of London. Tiling is the fix.
   */
  it('produces many tiles for a city-sized radius', () => {
    expect(tileArea(AREA, 25_000, 700).length).toBeGreaterThan(500)
  })

  it('collapses to a single tile when the area is already small', () => {
    expect(tileArea(AREA, 500, 700)).toHaveLength(1)
  })

  it('covers the area without gaps larger than a tile', () => {
    const tiles = tileArea(AREA, 3000, 700)
    // Every point on a coarse probe grid should fall inside some tile.
    for (let dLat = -0.02; dLat <= 0.02; dLat += 0.005) {
      for (let dLng = -0.03; dLng <= 0.03; dLng += 0.0075) {
        const probe = { lat: AREA.lat + dLat, lng: AREA.lng + dLng }
        if (haversine(AREA, probe) > 3000) continue
        const covered = tiles.some((t) => haversine(t, probe) <= 700)
        expect(covered, `${probe.lat},${probe.lng}`).toBe(true)
      }
    }
  })

  it('orders tiles nearest-first so a truncated run still covers the centre', () => {
    const tiles = tileArea(AREA, 10_000, 700)
    const distances = tiles.map((t) => haversine(AREA, t))
    expect([...distances].sort((a, b) => a - b)).toEqual(distances)
  })
})

describe('Two-phase ingest', () => {
  let dir: string
  let store: Store

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'roulette-cost-'))
    store = new SqliteStore(join(dir, 'test.db'))
    await store.init()
    await store.upsertNeighbourhoods(NEIGHBOURHOODS)
  }, 60_000)

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('enriches and scores only the shortlist', async () => {
    const report = await ingest(store, AREA, defaultFilters(), { enrichLimit: 40 })

    expect(report.resolvedRestaurants).toBeGreaterThan(150)
    expect(report.enriched).toBeLessThanOrEqual(40)
    expect(report.scored).toBeLessThanOrEqual(40)
    // Discovery still saw the whole corpus — only the expensive pass narrowed.
    expect(report.resolvedRestaurants).toBeGreaterThan(report.enriched * 2)
  }, 120_000)

  /**
   * The load-bearing test. Shortlisting happens before any reviews exist, so
   * if the cheap prescore is biased toward volume it discards exactly the
   * quiet neighbourhood favourites the whole product is built to surface —
   * and no amount of good scoring downstream can recover them.
   */
  it('keeps the best restaurants through a generous shortlist', async () => {
    const fresh = new SqliteStore(join(dir, 'shortlist.db'))
    await fresh.init()
    await fresh.upsertNeighbourhoods(NEIGHBOURHOODS)
    await ingest(fresh, AREA, defaultFilters(), { enrichLimit: 120 })

    const names = new Set(
      (await fresh.listScored('v1', 300)).map((s) => s.restaurant.name),
    )

    // The top of the corpus once everything is fully scored. At a shortlist
    // covering roughly half the corpus these should all survive.
    for (const gem of ['Sömine', 'Peckham Bazaar', 'Silk Road', 'Mangal 1', 'Andu Cafe']) {
      expect(names.has(gem), `${gem} was dropped by the shortlist`).toBe(true)
    }

    // Chains are exactly what a cheap shortlist should spend nothing on.
    for (const chain of ["McDonald's Leicester Square", 'Angus Steakhouse Leicester Square']) {
      expect(names.has(chain), `${chain} wasted an enrichment slot`).toBe(false)
    }
  }, 120_000)

  /**
   * A shortlist is drawn before any reviews exist, so it cannot be perfect —
   * some eventual winners will be missed. What matters is that the loss is
   * small and shrinks as the budget grows, rather than the cheap score being
   * uncorrelated with the real one.
   */
  it('retains most of the eventual best even under an aggressive cut', async () => {
    const gems = ['Sömine', 'Peckham Bazaar', 'Silk Road', 'Mangal 1', 'Ragam', 'Tayyabs']

    const retainedAt = async (limit: number, name: string) => {
      const db = new SqliteStore(join(dir, `${name}.db`))
      await db.init()
      await db.upsertNeighbourhoods(NEIGHBOURHOODS)
      await ingest(db, AREA, defaultFilters(), { enrichLimit: limit })
      const names = new Set((await db.listScored('v1', 400)).map((s) => s.restaurant.name))
      return gems.filter((g) => names.has(g)).length
    }

    const tight = await retainedAt(60, 'tight')
    const generous = await retainedAt(140, 'generous')

    expect(tight).toBeGreaterThanOrEqual(gems.length - 2)
    expect(generous).toBe(gems.length)
    expect(generous).toBeGreaterThanOrEqual(tight)
  }, 180_000)

  it('does not spend the budget on the mock corpus', async () => {
    const report = await ingest(store, AREA, defaultFilters(), { enrichLimit: 20 })
    // Mock adapters are free; the budget exists for the live path.
    expect(report.requests.spent).toBe(0)
    expect(report.budgetExhausted).toBe(false)
  }, 120_000)
})

describe('Shortlist composition', () => {
  it('reserves places for quiet candidates rather than taking the top N', () => {
    const make = (id: string, reviewCount: number, score: number) => ({
      restaurant: {
        id,
        signals: { google: { reviewCount } },
      } as never,
      prescore: score,
    })

    // Ten loud high-scorers and five quiet ones that score slightly lower.
    const entries = [
      ...Array.from({ length: 10 }, (_, i) => make(`loud${i}`, 5000, 0.9 - i * 0.01)),
      ...Array.from({ length: 5 }, (_, i) => make(`quiet${i}`, 60 + i, 0.5)),
    ]

    const picked = shortlist(entries, 8).map((r) => (r as { id: string }).id)

    expect(picked).toHaveLength(8)
    // A pure top-N would return only "loud" entries.
    expect(picked.some((id) => id.startsWith('quiet'))).toBe(true)
  })

  it('returns everything when the corpus is smaller than the limit', () => {
    const entries = [
      { restaurant: { id: 'a', signals: {} } as never, prescore: 0.5 },
      { restaurant: { id: 'b', signals: {} } as never, prescore: 0.4 },
    ]
    expect(shortlist(entries, 10)).toHaveLength(2)
  })
})

describe('Prescore', () => {
  const base = (overrides: Record<string, unknown>) =>
    ({
      id: 'x',
      neighbourhood: 'soho',
      chainTier: 'independent',
      signals: { google: { rating: 4.5, reviewCount: 400 } },
      ...overrides,
    }) as never

  it('scores zero without any discovery signal', () => {
    expect(
      prescore({
        restaurant: base({ signals: {} }),
        neighbourhoodReviewCounts: [100],
        touristIndex: 0.3,
      }),
    ).toBe(0)
  })

  it('prefers a quiet strong performer over a loud average one', () => {
    const counts = [100, 400, 900, 3000, 9000]
    const quietGood = prescore({
      restaurant: base({ signals: { google: { rating: 4.7, reviewCount: 260 } } }),
      neighbourhoodReviewCounts: counts,
      touristIndex: 0.2,
    })
    const loudAverage = prescore({
      restaurant: base({ signals: { google: { rating: 4.2, reviewCount: 9000 } } }),
      neighbourhoodReviewCounts: counts,
      touristIndex: 0.2,
    })
    expect(quietGood).toBeGreaterThan(loudAverage)
  })

  it('penalises chains before any money is spent on them', () => {
    const counts = [100, 400, 900]
    const indie = prescore({
      restaurant: base({ chainTier: 'independent' }),
      neighbourhoodReviewCounts: counts,
      touristIndex: 0.3,
    })
    const chain = prescore({
      restaurant: base({ chainTier: 'global_chain' }),
      neighbourhoodReviewCounts: counts,
      touristIndex: 0.3,
    })
    expect(indie).toBeGreaterThan(chain)
  })
})
