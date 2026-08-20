import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NEIGHBOURHOODS } from '@/data/seed/neighbourhoods'
import { SqliteStore } from '@/services/db/sqlite'
import type { ScoredRestaurant, Store } from '@/services/db/types'
import { ingest } from '@/services/restaurants/aggregate'
import { effectiveScore, spin, surpriseFilters } from '@/services/recommendation/roulette'
import { defaultFilters, type SearchFilters } from '@/services/restaurants/types'

/**
 * Filter combinations against the real corpus.
 *
 * The unit tests cover each filter in isolation on fixtures; these cover the
 * combinations a real person actually produces — "cheap hidden gems within a
 * kilometre" — where the interesting failure is returning nothing, or quietly
 * returning something that violates one of the constraints.
 */

let dir: string
let store: Store

const at = async (id: string, radius: number): Promise<ScoredRestaurant[]> => {
  const n = NEIGHBOURHOODS.find((x) => x.id === id)!
  return store.loadScoredWithinRadius(n, radius, 'v1')
}

const run = (candidates: ScoredRestaurant[], filters: Partial<SearchFilters>, seed = 1) =>
  spin({
    candidates,
    filters: { ...defaultFilters(), ...filters },
    mode: 'roulette',
    tasteGraph: null,
    excludeIds: [],
    seed,
    now: new Date('2026-08-13T19:30:00Z'), // a Thursday evening — peak dinner
  })

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'roulette-filters-'))
  store = new SqliteStore(join(dir, 'test.db'))
  await store.init()
  await store.upsertNeighbourhoods(NEIGHBOURHOODS)
  await ingest(
    store,
    { lat: 51.5074, lng: -0.1278, radiusMeters: 25_000 },
    defaultFilters(),
    { enrichLimit: 1000 },
  )
}, 120_000)

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('Distance', () => {
  it('returns a result for every distance band the UI offers', async () => {
    for (const radius of [500, 1000, 2000, 5000, 10_000]) {
      const result = run(await at('soho', radius), {})
      expect(result.chosen, `${radius}m`).not.toBeNull()
    }
  })

  it('handles "Anywhere" without blowing up the bounding box', async () => {
    const candidates = await store.loadScoredWithinRadius(
      NEIGHBOURHOODS.find((n) => n.id === 'soho')!,
      Infinity,
      'v1',
    )
    expect(candidates.length).toBeGreaterThan(150)
    expect(run(candidates, {}).chosen).not.toBeNull()
  })

  it('widens the candidate set monotonically as the radius grows', async () => {
    const counts = await Promise.all(
      [500, 1000, 2000, 5000].map(async (r) => (await at('soho', r)).length),
    )
    for (let i = 1; i < counts.length; i++) {
      expect(counts[i]).toBeGreaterThanOrEqual(counts[i - 1])
    }
  })
})

describe('Filter combinations a real person produces', () => {
  it('cheap hidden gems within 1km of Dalston', async () => {
    const result = run(await at('dalston', 1000), {
      priceLevels: [1],
      hiddenGemsOnly: true,
    })
    expect(result.chosen).not.toBeNull()
    expect(result.chosen!.restaurant.priceLevel).toBe(1)
    expect(result.chosen!.intelligence.hiddenGemScore).toBeGreaterThanOrEqual(65)
  })

  it('multi-cuisine matches any of the selected cuisines', async () => {
    const result = run(await at('soho', 10_000), { cuisines: ['thai', 'korean'] })
    expect(result.chosen).not.toBeNull()
    expect(
      result.chosen!.restaurant.cuisines.some((c) => ['thai', 'korean'].includes(c)),
    ).toBe(true)
  })

  it('every selected price level is honoured', async () => {
    const result = run(await at('soho', 5000), { priceLevels: [3, 4] })
    expect([3, 4]).toContain(result.chosen!.restaurant.priceLevel)
  })

  it('selecting all price levels is equivalent to selecting none', async () => {
    const candidates = await at('soho', 3000)
    expect(run(candidates, { priceLevels: [1, 2, 3, 4] }, 42).chosen!.restaurant.id).toBe(
      run(candidates, { priceLevels: [] }, 42).chosen!.restaurant.id,
    )
  })

  it('"open now" only returns places actually open at that moment', async () => {
    const result = run(await at('soho', 5000), { openNow: true })
    expect(result.chosen).not.toBeNull()

    const hours = result.chosen!.restaurant.openingHours
    if (hours && hours.periods.length > 0) {
      const when = new Date('2026-08-13T19:30:00Z')
      const minutes = when.getHours() * 60 + when.getMinutes()
      const open = hours.periods.some(
        (p) =>
          p.day === when.getDay() &&
          (p.close >= p.open
            ? minutes >= p.open && minutes < p.close
            : minutes >= p.open || minutes < p.close),
      )
      expect(open).toBe(true)
    }
  })

  it('a vibe combination returns only restaurants having every vibe', async () => {
    const result = run(await at('soho', 10_000), { vibes: ['date_night'] })
    expect(result.chosen!.restaurant.vibes).toContain('date_night')
  })
})

describe('Adventure slider extremes', () => {
  it('returns a result at both ends', async () => {
    const candidates = await at('soho', 3000)
    expect(run(candidates, { adventure: 0 }).chosen).not.toBeNull()
    expect(run(candidates, { adventure: 1 }).chosen).not.toBeNull()
  })

  it('keeps quality high even at maximum adventurousness', async () => {
    const candidates = await at('soho', 3000)
    // Wild widens the pool but must not start recommending bad restaurants.
    for (let seed = 0; seed < 60; seed++) {
      const result = run(candidates, { adventure: 1 }, seed)
      expect(result.chosen!.score.rouletteScore).toBeGreaterThan(55)
    }
  })
})

describe('Chain eligibility', () => {
  const allowAll = {
    independent: true, small_local_group: true, regional_chain: true,
    national_chain: true, global_chain: true,
  }

  it('never surfaces a chain by default', async () => {
    const candidates = await at('covent-garden', 2000)
    for (let seed = 0; seed < 80; seed++) {
      expect(['independent', 'small_local_group']).toContain(
        run(candidates, {}, seed).chosen!.restaurant.chainTier,
      )
    }
  })

  it('admits chains to the candidate set once the user opts in', async () => {
    const candidates = await at('covent-garden', 2000)

    const withoutChains = run(candidates, {}, 1).eligible
    const withChains = run(candidates, { chainEligibility: allowAll }, 1).eligible

    expect(withChains.length).toBeGreaterThan(withoutChains.length)
    expect(
      withChains.some((c) =>
        ['regional_chain', 'national_chain', 'global_chain'].includes(
          c.restaurant.chainTier,
        ),
      ),
    ).toBe(true)
  })

  /**
   * The quality floor outranks the toggle. Even opted in, every chain in the
   * corpus scores below 55 once its own tourist-trap and "locals call it
   * overrated" penalties are counted — those are earned, not the chain penalty
   * being double-applied. Returning nothing is the honest answer.
   */
  it('still refuses to recommend a chain that scores below the quality floor', async () => {
    const all = await at('covent-garden', 3000)
    const chainsOnly = all.filter((c) =>
      ['regional_chain', 'national_chain', 'global_chain'].includes(
        c.restaurant.chainTier,
      ),
    )
    expect(chainsOnly.length).toBeGreaterThan(0)
    expect(run(chainsOnly, { chainEligibility: allowAll }, 5).chosen).toBeNull()
    expect(run(chainsOnly, {}, 5).chosen).toBeNull()
  })

  /**
   * Regression: `rawScore` used to be clamped to 0 before storage, so a
   * restaurant 18 points below zero looked identical to one exactly at zero.
   * Adding the chain penalty back then lifted McDonald's above Flat Iron.
   */
  it('ranks a decent regional chain above a global one under the waiver', async () => {
    const all = await at('covent-garden', 3000)
    const optedIn = { ...defaultFilters(), chainEligibility: allowAll }

    const flatIron = all.find((c) => c.restaurant.name.startsWith('Flat Iron'))
    const mcdonalds = all.find((c) => c.restaurant.name.startsWith("McDonald's"))
    if (!flatIron || !mcdonalds) return

    expect(effectiveScore(flatIron, optedIn)).toBeGreaterThan(
      effectiveScore(mcdonalds, optedIn),
    )
  })

  it('keeps heavily-penalised restaurants negative in the raw score', async () => {
    const all = await at('covent-garden', 3000)
    const trap = all.find((c) =>
      c.restaurant.name.startsWith('Angus Steakhouse'),
    )
    if (!trap) return
    // Unclamped, so the waiver arithmetic stays truthful.
    expect(trap.score.rawScore).toBeLessThan(0)
    expect(trap.score.rouletteScore).toBe(0)
  })

  it('waives the chain penalty only for tiers the user opted into', async () => {
    const candidates = await at('covent-garden', 20_000)
    // The best national chain — one bad enough to floor at 0 either way would
    // make the waiver invisible without saying anything about whether it works.
    const chain = [...candidates]
      .filter((c) => c.restaurant.chainTier === 'national_chain')
      .sort((a, b) => b.score.rawScore - a.score.rawScore)[0]!

    const defaultPolicy = effectiveScore(chain, defaultFilters())
    const optedIn = effectiveScore(chain, {
      ...defaultFilters(),
      chainEligibility: allowAll,
    })
    // Opting into global chains alone must not lift a national chain.
    const otherTierOnly = effectiveScore(chain, {
      ...defaultFilters(),
      chainEligibility: { ...defaultFilters().chainEligibility, global_chain: true },
    })

    expect(defaultPolicy).toBe(chain.score.rouletteScore)
    expect(optedIn).toBeGreaterThan(defaultPolicy)
    expect(otherTierOnly).toBe(defaultPolicy)
  })

  it('leaves independents untouched by the waiver', async () => {
    const candidates = await at('soho', 3000)
    const indie = candidates.find((c) => c.restaurant.chainTier === 'independent')!
    expect(effectiveScore(indie, { ...defaultFilters(), chainEligibility: allowAll }))
      .toBe(indie.score.rouletteScore)
  })

  it('still prefers a good independent over an allowed chain', async () => {
    const candidates = await at('soho', 3000)
    let indies = 0
    for (let seed = 0; seed < 60; seed++) {
      if (run(candidates, { chainEligibility: allowAll }, seed).chosen!.restaurant
          .chainTier === 'independent') {
        indies++
      }
    }
    // Allowing chains widens the field; it must not flip the app's opinion.
    expect(indies).toBeGreaterThan(30)
  })
})

describe('Surprise Me', () => {
  /**
   * Surprise Me forces `openNow`, which is a real narrowing risk: if it also
   * inherited a cuisine or vibe filter it could quietly return nothing for a
   * mode whose entire promise is "just send me somewhere".
   */
  it('clears cuisine and vibe filters rather than inheriting them', () => {
    const filters = surpriseFilters(
      { ...defaultFilters(), cuisines: ['korean'], vibes: ['outdoor_seating'], hiddenGemsOnly: true },
      null,
    )
    expect(filters.cuisines).toEqual([])
    expect(filters.vibes).toEqual([])
    expect(filters.hiddenGemsOnly).toBe(false)
  })

  it('nudges adventurousness up, since the user has said they do not know', () => {
    expect(surpriseFilters({ ...defaultFilters(), adventure: 0 }, null).adventure)
      .toBeGreaterThanOrEqual(0.55)
  })

  it('still returns a restaurant at every distance band', async () => {
    for (const radius of [1000, 2000, 5000, 10_000]) {
      const filters = surpriseFilters(defaultFilters(), null)
      const result = run(await at('soho', radius), filters)
      expect(result.chosen, `${radius}m`).not.toBeNull()
    }
  })

  it('keeps the budget constraint the user did set', async () => {
    const filters = surpriseFilters({ ...defaultFilters(), priceLevels: [1] }, null)
    expect(filters.priceLevels).toEqual([1])
    const result = run(await at('dalston', 5000), filters)
    expect(result.chosen!.restaurant.priceLevel).toBe(1)
  })
})

describe('Exclusions', () => {
  it('never returns an excluded restaurant across many spins', async () => {
    const candidates = await at('soho', 3000)
    const top = [...candidates].sort(
      (a, b) => b.score.rouletteScore - a.score.rouletteScore,
    )[0]

    for (let seed = 0; seed < 80; seed++) {
      const result = spin({
        candidates,
        filters: defaultFilters(),
        mode: 'roulette',
        tasteGraph: null,
        excludeIds: [top.restaurant.id],
        seed,
      })
      expect(result.chosen?.restaurant.id).not.toBe(top.restaurant.id)
    }
  })

  it('still returns something when all but a few good options are excluded', async () => {
    const candidates = await at('soho', 3000)
    const ranked = [...candidates].sort(
      (a, b) => b.score.rouletteScore - a.score.rouletteScore,
    )
    // Keep only the best three; exclude everything else.
    const excludeIds = ranked.slice(3).map((c) => c.restaurant.id)

    const result = spin({
      candidates, filters: defaultFilters(), mode: 'roulette',
      tasteGraph: null, excludeIds, seed: 3,
    })
    expect(result.chosen).not.toBeNull()
    expect(ranked.slice(0, 3).map((c) => c.restaurant.id)).toContain(
      result.chosen!.restaurant.id,
    )
  })

  /**
   * The quality floor is a promise, not a preference: if everything left is
   * poor, saying "nothing here" beats recommending something bad. The API turns
   * this into a 404 with a hint rather than a silent bad pick.
   */
  it('returns nothing rather than a sub-floor restaurant', async () => {
    const candidates = await at('soho', 3000)
    const ranked = [...candidates].sort(
      (a, b) => b.score.rouletteScore - a.score.rouletteScore,
    )
    const keep = ranked.filter((c) => c.score.rouletteScore < 55).slice(-3)
    if (keep.length === 0) return // corpus has no sub-floor restaurants in range

    const excludeIds = ranked
      .filter((c) => !keep.includes(c))
      .map((c) => c.restaurant.id)

    const result = spin({
      candidates, filters: defaultFilters(), mode: 'roulette',
      tasteGraph: null, excludeIds, seed: 3,
    })
    expect(result.chosen).toBeNull()
    expect(result.reason).toBe('empty')
  })
})
