import { describe, expect, it } from 'vitest'
import {
  POOL_THRESHOLD,
  adventureProfile,
  applyFilters,
  buildPool,
  spin,
} from '@/services/recommendation/roulette'
import { DEFAULT_CHAIN_ELIGIBILITY, defaultFilters } from '@/services/restaurants/types'
import { makeCandidate } from './factories'

const filters = (overrides = {}) => ({ ...defaultFilters(), ...overrides })

/** Runs many seeded spins and tallies which restaurant won. */
function tally(candidates: ReturnType<typeof makeCandidate>[], runs: number, overrides = {}) {
  const counts = new Map<string, number>()
  for (let seed = 0; seed < runs; seed++) {
    const result = spin({
      candidates,
      filters: filters(overrides),
      mode: 'roulette',
      tasteGraph: null,
      excludeIds: [],
      seed,
    })
    const id = result.chosen?.restaurant.id ?? '__none__'
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return counts
}

describe('Weighted selection', () => {
  /**
   * The central product claim: better restaurants win more often, but the
   * merely-very-good ones still get their turn. Returning the argmax every
   * time would make this a ranking with an animation on top.
   */
  it('picks a 94 more often than an 86, without ever locking the 86 out', () => {
    const candidates = [makeCandidate('a94', 94), makeCandidate('b86', 86)]
    const counts = tally(candidates, 4000)

    const high = counts.get('a94') ?? 0
    const low = counts.get('b86') ?? 0

    expect(high).toBeGreaterThan(low)
    expect(low).toBeGreaterThan(0)
    // Both claims at once: a clear preference, and a real chance for the underdog.
    expect(low / 4000).toBeGreaterThan(0.02)
  })

  it('concentrates harder on the best candidate at the safe end of the slider', () => {
    const candidates = [makeCandidate('a94', 94), makeCandidate('b86', 86)]
    const safe = tally(candidates, 3000, { adventure: 0 })
    const wild = tally(candidates, 3000, { adventure: 1 })

    const safeShare = (safe.get('a94') ?? 0) / 3000
    const wildShare = (wild.get('a94') ?? 0) / 3000

    expect(safeShare).toBeGreaterThan(wildShare)
  })

  it('is deterministic for a given seed', () => {
    const candidates = [makeCandidate('a', 92), makeCandidate('b', 88), makeCandidate('c', 86)]
    const once = spin({ candidates, filters: filters(), mode: 'roulette', tasteGraph: null, excludeIds: [], seed: 7 })
    const twice = spin({ candidates, filters: filters(), mode: 'roulette', tasteGraph: null, excludeIds: [], seed: 7 })
    expect(once.chosen?.restaurant.id).toBe(twice.chosen?.restaurant.id)
  })

  it('reports selection probabilities that sum to 1', () => {
    const candidates = [makeCandidate('a', 94), makeCandidate('b', 90), makeCandidate('c', 86)]
    const result = spin({ candidates, filters: filters(), mode: 'roulette', tasteGraph: null, excludeIds: [], seed: 3 })
    const total = result.probabilities.reduce((a, p) => a + p.probability, 0)
    expect(total).toBeCloseTo(1, 2)
  })
})

describe('Candidate pool', () => {
  it('uses the nominal threshold when enough good candidates exist', () => {
    const candidates = Array.from({ length: 10 }, (_, i) => makeCandidate(`r${i}`, 86 + i))
    const { pool, threshold } = buildPool(candidates)
    expect(threshold).toBe(POOL_THRESHOLD)
    expect(pool.every((c) => c.score.rouletteScore >= POOL_THRESHOLD)).toBe(true)
  })

  /**
   * Narrow filters must degrade quality gracefully rather than returning
   * nothing — but they must never silently widen what the user asked for.
   */
  it('lowers the threshold rather than returning an empty pool', () => {
    const candidates = [makeCandidate('a', 78), makeCandidate('b', 74), makeCandidate('c', 71)]
    const { pool, threshold } = buildPool(candidates)
    expect(threshold).toBeLessThan(POOL_THRESHOLD)
    expect(pool.length).toBeGreaterThan(0)
  })

  it('refuses to surface genuinely poor restaurants', () => {
    const candidates = [makeCandidate('bad1', 30), makeCandidate('bad2', 22)]
    const { pool } = buildPool(candidates)
    expect(pool).toHaveLength(0)
  })
})

describe('Serendipity', () => {
  it('surfaces low-volume sleepers at a rate that rises with adventurousness', () => {
    const candidates = [
      makeCandidate('headline', 95),
      makeCandidate('headline2', 93),
      makeCandidate('headline3', 91),
      makeCandidate('headline4', 90),
      makeCandidate('headline5', 89),
      makeCandidate('headline6', 88),
      // A quiet, excellent sleeper that the pool would rarely reach.
      makeCandidate('sleeper', 76, { intelligence: { hiddenGemScore: 90 } }),
    ]

    const safe = tally(candidates, 3000, { adventure: 0 })
    const wild = tally(candidates, 3000, { adventure: 1 })

    const safeSleeper = (safe.get('sleeper') ?? 0) / 3000
    const wildSleeper = (wild.get('sleeper') ?? 0) / 3000

    expect(wildSleeper).toBeGreaterThan(safeSleeper)
    expect(wildSleeper).toBeGreaterThan(0.05)
  })
})

describe('Hard filters', () => {
  const now = new Date('2026-08-12T20:00:00Z')

  it('excludes chains unless the user opts in', () => {
    const candidates = [
      makeCandidate('indie', 90),
      makeCandidate('chain', 95, { restaurant: { chainTier: 'national_chain' } }),
    ]

    const excluded = applyFilters(candidates, filters(), [], now)
    expect(excluded.map((c) => c.restaurant.id)).toEqual(['indie'])

    const included = applyFilters(
      candidates,
      filters({ chainEligibility: { ...DEFAULT_CHAIN_ELIGIBILITY, national_chain: true } }),
      [],
      now,
    )
    expect(included).toHaveLength(2)
  })

  it('never returns a restaurant the user blocked, however good it scores', () => {
    const candidates = [makeCandidate('blocked', 99), makeCandidate('ok', 80)]
    const result = spin({
      candidates, filters: filters(), mode: 'roulette',
      tasteGraph: null, excludeIds: ['blocked'], seed: 1,
    })
    expect(result.chosen?.restaurant.id).toBe('ok')
  })

  it('requires every selected vibe, not just one', () => {
    const candidates = [
      makeCandidate('both', 90, { restaurant: { vibes: ['date_night', 'outdoor_seating'] } }),
      makeCandidate('one', 95, { restaurant: { vibes: ['date_night'] } }),
    ]
    const result = applyFilters(candidates, filters({ vibes: ['date_night', 'outdoor_seating'] }), [], now)
    expect(result.map((c) => c.restaurant.id)).toEqual(['both'])
  })

  it('matches on any selected cuisine', () => {
    const candidates = [
      makeCandidate('thai', 90, { restaurant: { cuisines: ['thai'] } }),
      makeCandidate('french', 90, { restaurant: { cuisines: ['french'] } }),
    ]
    const result = applyFilters(candidates, filters({ cuisines: ['thai', 'korean'] }), [], now)
    expect(result.map((c) => c.restaurant.id)).toEqual(['thai'])
  })

  it('keeps restaurants with unknown opening hours under "open now"', () => {
    const candidates = [makeCandidate('unknown', 90, { restaurant: { openingHours: null } })]
    expect(applyFilters(candidates, filters({ openNow: true }), [], now)).toHaveLength(1)
  })

  it('returns an empty result rather than a bad match when nothing fits', () => {
    const candidates = [makeCandidate('thai', 90, { restaurant: { cuisines: ['thai'] } })]
    const result = spin({
      candidates, filters: filters({ cuisines: ['korean'] }),
      mode: 'roulette', tasteGraph: null, excludeIds: [], seed: 1,
    })
    expect(result.chosen).toBeNull()
    expect(result.reason).toBe('empty')
  })
})

describe('Adventure profile', () => {
  it('moves all four knobs monotonically across the slider', () => {
    const safe = adventureProfile(0)
    const wild = adventureProfile(1)

    // Lower temperature = more concentrated on the best candidate.
    expect(safe.temperature).toBeLessThan(wild.temperature)
    expect(wild.serendipity).toBeGreaterThan(safe.serendipity)
    expect(wild.noveltyBonus).toBeGreaterThan(safe.noveltyBonus)
    expect(wild.hiddenGemBias).toBeGreaterThan(safe.hiddenGemBias)
  })
})

describe('Spin reel', () => {
  it('flashes real eligible candidates and lands on the chosen one', () => {
    const candidates = Array.from({ length: 12 }, (_, i) => makeCandidate(`r${i}`, 86 + (i % 8)))
    const result = spin({ candidates, filters: filters(), mode: 'roulette', tasteGraph: null, excludeIds: [], seed: 5 })

    expect(result.reel.at(-1)?.restaurant.id).toBe(result.chosen?.restaurant.id)
    const eligibleIds = new Set(result.eligible.map((c) => c.restaurant.id))
    expect(result.reel.every((c) => eligibleIds.has(c.restaurant.id))).toBe(true)
  })
})
