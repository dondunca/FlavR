import type { ScoredRestaurant } from '../db/types'
import { mulberry32 } from '../rng'
import { DEFAULT_CHAIN_ELIGIBILITY, type PriceLevel, type SearchFilters } from '../restaurants/types'
import { clamp01 } from '../scoring/safeguards'
import { calibrate } from '../scoring/restaurantScore'
import type { TasteGraph } from './tasteGraph'
import { affinityFor } from './tasteGraph'

/**
 * The weighted roulette.
 *
 * Deliberately does *not* return the highest-scoring restaurant. Always
 * returning the maximum makes the product a ranking with a spin animation on
 * top: the same person gets the same answer every time, discovery never
 * happens, and one restaurant absorbs all the traffic.
 *
 * Instead: build a pool of genuinely good candidates, then sample from it with
 * probability rising steeply in score. A 94 beats an 86 most of the time, and
 * the 86 still gets its turn.
 */

export interface SpinRequest {
  candidates: ScoredRestaurant[]
  filters: SearchFilters
  mode: 'roulette' | 'surprise'
  tasteGraph: TasteGraph | null
  /** Restaurants to exclude — recent spins and never-suggest-again. */
  excludeIds: string[]
  /** Seed for reproducible selection in tests. */
  seed?: number
  now?: Date
}

export interface SpinResult {
  chosen: ScoredRestaurant | null
  /** Everything that survived hard filtering. */
  eligible: ScoredRestaurant[]
  /** The high-quality subset actually sampled from. */
  pool: ScoredRestaurant[]
  poolThreshold: number
  /** Per-candidate selection probabilities, for the debug dashboard. */
  probabilities: { id: string; name: string; score: number; probability: number }[]
  reason: 'weighted' | 'serendipity' | 'taste_graph' | 'empty'
  /** Cards to flash during the spin animation. */
  reel: ScoredRestaurant[]
  /**
   * The chosen restaurant's score under this user's chain policy. Equals the
   * stored score unless they opted into a chain tier — see `effectiveScore`.
   */
  chosenScore: number
}

/**
 * Pool floor at the safe end of the slider. Lowered by the adventure profile,
 * and lowered again adaptively when filters are narrow.
 */
export const POOL_THRESHOLD = 85
/** Never sample from fewer than this many, if that many exist at all. */
const MIN_POOL = 6
/** Absolute quality floor — below this, we would rather return nothing. */
const HARD_FLOOR = 55

// ---------------------------------------------------------------------------
// Adventure slider
// ---------------------------------------------------------------------------

export interface AdventureProfile {
  /**
   * Softmax temperature, in score points. Small = concentrate on the best,
   * large = flatten toward uniform.
   */
  temperature: number
  /** Probability of drawing from the sleeper pool instead. */
  serendipity: number
  /** Bonus multiplier for cuisines the user has not tried. */
  noveltyBonus: number
  /** How much hidden-gem score is allowed to override raw score. */
  hiddenGemBias: number
  /** Score floor for the candidate pool. */
  poolThreshold: number
  /** How many candidates the pool should contain before it stops relaxing. */
  minPool: number
}

/**
 * Maps the adventure slider onto the four knobs that actually change the draw.
 *
 * Temperature is expressed in score points, which makes it directly
 * interpretable: at T=5, a restaurant 5 points better is e≈2.7x more likely to
 * be drawn. At the safe end that ratio is steep; at the wild end the pool is
 * nearly flat and serendipity fires roughly a third of the time.
 */
export function adventureProfile(adventure: number): AdventureProfile {
  const a = clamp01(adventure)
  return {
    temperature: 2 + a * 8,      // 2 points (safe) → 10 points (wild)
    serendipity: 0.04 + a * 0.3, // 4% → 34%
    noveltyBonus: a * 0.6,
    hiddenGemBias: 0.1 + a * 0.5,
    // Pool width is the knob that actually drives variety. Temperature only
    // redistributes probability *within* the pool, so with a fixed floor the
    // slider changes almost nothing — a wild spin needs more restaurants in
    // play, not just a flatter distribution over the same handful.
    poolThreshold: POOL_THRESHOLD - a * 18, // 85 (safe) → 67 (wild)
    minPool: Math.round(6 + a * 14),        // 6 → 20
  }
}

// ---------------------------------------------------------------------------
// Effective score under the user's own policy
// ---------------------------------------------------------------------------

/**
 * The score to select on, given what this user has opted into.
 *
 * Chain exclusion is enforced twice by default: a hard eligibility gate, and a
 * −30 penalty baked into the stored score. That is correct for the default
 * policy, but it makes the advanced "allow chains" toggle a guaranteed no-op —
 * an opted-in chain still scores ~5 and can never clear the pool floor, so the
 * control could never change a single result.
 *
 * Once the user explicitly says "I know it's a chain, I still want it", the
 * gate has done its job and the penalty is double-counting their own decision.
 * So it is added back for exactly the tiers they opted into, and the score is
 * re-calibrated. Tiers they did not opt into are untouched.
 */
export function effectiveScore(
  candidate: ScoredRestaurant,
  filters: SearchFilters,
): number {
  const tier = candidate.restaurant.chainTier

  // Only tiers that are excluded by default and opted into by this user.
  if (DEFAULT_CHAIN_ELIGIBILITY[tier] || !filters.chainEligibility[tier]) {
    return candidate.score.rouletteScore
  }

  const chainPenalty = candidate.score.penalties.find((p) => p.key === 'chain')
  if (!chainPenalty) return candidate.score.rouletteScore

  // `points` is negative, so subtracting it adds the penalty back.
  return calibrate(candidate.score.rawScore - chainPenalty.points)
}

// ---------------------------------------------------------------------------
// Hard filters
// ---------------------------------------------------------------------------

function isOpenAt(candidate: ScoredRestaurant, when: Date): boolean {
  const hours = candidate.restaurant.openingHours
  if (!hours || hours.periods.length === 0) return true // unknown hours don't exclude
  const day = when.getDay()
  const minutes = when.getHours() * 60 + when.getMinutes()

  return hours.periods.some((p) => {
    if (p.day !== day) return false
    // Ranges that cross midnight have close < open.
    return p.close >= p.open
      ? minutes >= p.open && minutes < p.close
      : minutes >= p.open || minutes < p.close
  })
}

export function applyFilters(
  candidates: ScoredRestaurant[],
  filters: SearchFilters,
  excludeIds: string[],
  now: Date,
): ScoredRestaurant[] {
  const excluded = new Set(excludeIds)

  return candidates.filter(({ restaurant, intelligence }) => {
    if (excluded.has(restaurant.id)) return false

    // Chain eligibility is a hard gate, not a penalty — a user who has not
    // opted into chains must never be shown one.
    if (!filters.chainEligibility[restaurant.chainTier]) return false

    if (filters.cuisines.length > 0) {
      if (!restaurant.cuisines.some((c) => filters.cuisines.includes(c))) return false
    }

    if (filters.priceLevels.length > 0) {
      if (!filters.priceLevels.includes(restaurant.priceLevel as PriceLevel)) return false
    }

    if (filters.openNow && !isOpenAt({ restaurant, intelligence } as ScoredRestaurant, now)) {
      return false
    }

    if (filters.vibes.length > 0) {
      if (!filters.vibes.every((v) => restaurant.vibes.includes(v))) return false
    }

    if (filters.hiddenGemsOnly && intelligence.hiddenGemScore < 65) return false

    return true
  })
}

// ---------------------------------------------------------------------------
// Candidate pool
// ---------------------------------------------------------------------------

/**
 * Builds the pool to sample from.
 *
 * The threshold drops in steps until the pool is viable. This is what stops
 * "Korean, £, outdoor seating, within 500m" from returning nothing — it
 * relaxes *quality* gracefully rather than silently widening the user's
 * filters, which would be a lie about what they asked for.
 */
export function buildPool(
  eligible: ScoredRestaurant[],
  options: {
    threshold?: number
    minPool?: number
    /** Score to rank on. Defaults to the stored score. */
    scoreOf?: (c: ScoredRestaurant) => number
  } = {},
): { pool: ScoredRestaurant[]; threshold: number } {
  const startThreshold = options.threshold ?? POOL_THRESHOLD
  const minPool = options.minPool ?? MIN_POOL
  const scoreOf = options.scoreOf ?? ((c: ScoredRestaurant) => c.score.rouletteScore)

  const sorted = [...eligible].sort((a, b) => scoreOf(b) - scoreOf(a))

  for (let threshold = startThreshold; threshold >= HARD_FLOOR; threshold -= 2) {
    const pool = sorted.filter((c) => scoreOf(c) >= threshold)
    if (pool.length >= minPool) return { pool, threshold }
  }

  // Sparse area or narrow filters: take the best of what exists, provided it
  // clears the hard floor.
  const pool = sorted.filter((c) => scoreOf(c) >= HARD_FLOOR).slice(0, minPool)
  return { pool, threshold: HARD_FLOOR }
}

/**
 * "Sleepers" — excellent places that the score alone under-serves because they
 * are quiet. This is the serendipity path's draw pool.
 */
export function sleeperPool(
  eligible: ScoredRestaurant[],
  now = new Date(),
  scoreOf: (c: ScoredRestaurant) => number = (c) => c.score.rouletteScore,
): ScoredRestaurant[] {
  return eligible.filter((candidate) => {
    const { intelligence, restaurant } = candidate
    if (scoreOf(candidate) < 72) return false

    // A *known* low review count is sleeper evidence. A missing Google record
    // is not — absent evidence must never be read as positive evidence, or
    // every under-covered restaurant floods the serendipity pool and drowns
    // out the genuinely quiet gems it exists to surface.
    const reviewCount = restaurant.signals.google?.reviewCount
    const quiet = reviewCount !== undefined && reviewCount < 300

    const recentlyOpened =
      restaurant.openedAt !== null &&
      now.getTime() - Date.parse(restaurant.openedAt) < 18 * 30.44 * 86_400_000

    return intelligence.hiddenGemScore >= 60 || quiet || recentlyOpened
  })
}

// ---------------------------------------------------------------------------
// Weighting and draw
// ---------------------------------------------------------------------------

/**
 * Selection weight for one candidate.
 *
 * Softmax on the score difference from the pool's best: `exp((score - best)/T)`.
 *
 * A power law over `(score - floor)` was tried first and is badly behaved
 * here. Candidate pools span a narrow band (85–95 is typical), so shifting to
 * a floor turns a 10-point spread into a ratio of tens of thousands — the top
 * scorer wins essentially every spin and the product becomes a ranking with an
 * animation on top. Softmax is scale-stable: the ratio between two candidates
 * depends only on their score *difference*, never on where the pool floor
 * happens to land.
 */
export function candidateWeight(
  candidate: ScoredRestaurant,
  bestScore: number,
  profile: AdventureProfile,
  taste: TasteGraph | null,
  scoreOf: (c: ScoredRestaurant) => number = (c) => c.score.rouletteScore,
): number {
  const base = Math.exp((scoreOf(candidate) - bestScore) / profile.temperature)

  const gemBoost = 1 + (candidate.intelligence.hiddenGemScore / 100) * profile.hiddenGemBias

  // Taste graph multiplier, bounded so learned preference nudges rather than
  // dictates — otherwise the product stops surprising the user entirely.
  const affinity = taste ? affinityFor(taste, candidate) : 0
  const tasteBoost = 1 + affinity * 0.8

  const novelty =
    taste && !taste.cuisineAffinity[candidate.restaurant.cuisines[0] ?? '']
      ? 1 + profile.noveltyBonus
      : 1

  return base * gemBoost * tasteBoost * novelty
}

function drawWeighted<T>(items: T[], weights: number[], rand: number): T | null {
  const total = weights.reduce((a, b) => a + b, 0)
  if (items.length === 0 || total <= 0) return null
  let target = rand * total
  for (let i = 0; i < items.length; i++) {
    target -= weights[i]
    if (target <= 0) return items[i]
  }
  return items[items.length - 1]
}

// ---------------------------------------------------------------------------
// Spin
// ---------------------------------------------------------------------------

export function spin(request: SpinRequest): SpinResult {
  const now = request.now ?? new Date()
  const rng = mulberry32(request.seed ?? Math.floor(Math.random() * 2 ** 32))

  const eligible = applyFilters(request.candidates, request.filters, request.excludeIds, now)

  if (eligible.length === 0) {
    return {
      chosen: null, eligible: [], pool: [], poolThreshold: POOL_THRESHOLD,
      probabilities: [], reason: 'empty', reel: [], chosenScore: 0,
    }
  }

  const profile = adventureProfile(request.filters.adventure)
  // Rank on the score under this user's own chain policy, not the default one.
  const scoreOf = (c: ScoredRestaurant) => effectiveScore(c, request.filters)

  const { pool, threshold } = buildPool(eligible, {
    threshold: profile.poolThreshold,
    minPool: profile.minPool,
    scoreOf,
  })

  if (pool.length === 0) {
    return {
      chosen: null, eligible, pool: [], poolThreshold: threshold,
      probabilities: [], reason: 'empty', reel: [], chosenScore: 0,
    }
  }

  // Serendipity: occasionally ignore the main pool entirely and draw from the
  // sleepers. Deliberately a separate branch rather than a weight tweak, so
  // the rate is explicit, tunable, and testable.
  const sleepers = sleeperPool(eligible, now, scoreOf).filter(
    (s) => !pool.some((p) => p.restaurant.id === s.restaurant.id) || pool.length > 3,
  )
  const takeSerendipity = sleepers.length > 0 && rng() < profile.serendipity

  const drawFrom = takeSerendipity ? sleepers : pool
  // Softmax is anchored on the best candidate in whichever pool we drew from,
  // which also keeps the exponentials numerically stable.
  const bestScore = Math.max(...drawFrom.map(scoreOf))

  const weights = drawFrom.map((c) =>
    candidateWeight(c, bestScore, profile, request.tasteGraph, scoreOf),
  )
  const chosen = drawWeighted(drawFrom, weights, rng())

  const total = weights.reduce((a, b) => a + b, 0)
  const probabilities = drawFrom.map((c, i) => ({
    id: c.restaurant.id,
    name: c.restaurant.name,
    score: scoreOf(c),
    probability: total > 0 ? +(weights[i] / total).toFixed(4) : 0,
  })).sort((a, b) => b.probability - a.probability)

  return {
    chosen,
    eligible,
    pool,
    poolThreshold: threshold,
    probabilities,
    reason: takeSerendipity ? 'serendipity' : request.tasteGraph ? 'taste_graph' : 'weighted',
    reel: buildReel(eligible, chosen, rng),
    chosenScore: chosen ? scoreOf(chosen) : 0,
  }
}

/**
 * The cards that flash past during the spin.
 *
 * Drawn from the eligible set rather than at random, so what the user sees
 * whipping by is genuinely what they could have got — the animation is honest
 * about the draw rather than decorative.
 */
function buildReel(
  eligible: ScoredRestaurant[],
  chosen: ScoredRestaurant | null,
  rng: () => number,
): ScoredRestaurant[] {
  const others = eligible.filter((c) => c.restaurant.id !== chosen?.restaurant.id)
  const reel: ScoredRestaurant[] = []
  for (let i = 0; i < 18 && others.length > 0; i++) {
    reel.push(others[Math.floor(rng() * others.length)])
  }
  if (chosen) reel.push(chosen)
  return reel
}

/**
 * Surprise Me: the user gives distance and budget, we decide everything else.
 *
 * Adventure is nudged upward because the mode exists for people who do not
 * know what they want — a safe draw would just return the same reliable place
 * every time and defeat the point.
 */
export function surpriseFilters(
  base: SearchFilters,
  taste: TasteGraph | null,
): SearchFilters {
  return {
    ...base,
    cuisines: [],
    vibes: [],
    hiddenGemsOnly: false,
    openNow: true,
    adventure: Math.max(0.55, taste?.adventurousness ?? 0.55),
  }
}
