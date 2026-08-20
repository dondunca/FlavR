/**
 * Bias-correction primitives.
 *
 * These are the functions that stop the engine from becoming a rating-times-
 * volume sort. Each one is deliberately small and separately testable, because
 * each one encodes a product decision that should be arguable on its own.
 */

/** Platform mean ratings. Restaurants are shrunk toward these, not toward zero. */
export const PLATFORM_PRIOR_MEAN = {
  google: 4.2,
  yelp: 3.7, // Yelp rates lower for the same restaurant; shrinking to 4.2 would distort it
} as const

/**
 * Prior strength, in reviews. A restaurant with `m` reviews sits halfway
 * between its own average and the platform mean.
 *
 * 60 is chosen so that a genuinely excellent 180-review restaurant clears a
 * merely-good 8000-review one — the exact case the brief calls out. Raise it
 * and small places get buried; lower it and a handful of glowing reviews wins.
 */
export const PRIOR_WEIGHT = 60

/**
 * Bayesian shrinkage toward the platform mean.
 *
 *   adjusted = (v/(v+m))·R + (m/(v+m))·C
 *
 * Worked example, the one from the brief:
 *   4.6 @ 8000 → (8000/8060)·4.6 + (60/8060)·4.2 = 4.597
 *   4.8 @ 180  → (180/240)·4.8  + (60/240)·4.2   = 4.650
 * The 180-review restaurant wins, which is the entire point.
 */
export function bayesianRating(
  rating: number,
  reviewCount: number,
  priorMean: number,
  priorWeight: number = PRIOR_WEIGHT,
): number {
  if (reviewCount <= 0) return priorMean
  const v = reviewCount
  return (v / (v + priorWeight)) * rating + (priorWeight / (v + priorWeight)) * priorMean
}

/**
 * Confidence in a rating given its sample size, saturating on log volume.
 *
 * Straight volume would make 8 000 reviews 44× more trustworthy than 180.
 * In reality the marginal information in review 8 000 is nearly nil, so
 * confidence is capped and approaches 1 slowly.
 */
export function dampPopularity(reviewCount: number, saturationAt = 400): number {
  if (reviewCount <= 0) return 0
  return Math.min(1, Math.log1p(reviewCount) / Math.log1p(saturationAt))
}

/**
 * Review volume expressed as a z-score against the restaurant's own
 * neighbourhood, then squashed to 0–1.
 *
 * This is the tourist-bias fix. 3 000 reviews is unremarkable in Covent Garden
 * and extraordinary in Peckham, and the raw number cannot tell them apart.
 */
export function normaliseWithinNeighbourhood(
  reviewCount: number,
  neighbourhoodCounts: number[],
): number {
  if (neighbourhoodCounts.length < 2) return 0.5
  const logs = neighbourhoodCounts.map((c) => Math.log1p(c))
  const mean = logs.reduce((a, b) => a + b, 0) / logs.length
  const variance = logs.reduce((a, b) => a + (b - mean) ** 2, 0) / logs.length
  const sd = Math.sqrt(variance)
  if (sd === 0) return 0.5
  const z = (Math.log1p(reviewCount) - mean) / sd
  return 1 / (1 + Math.exp(-z)) // logistic squash to 0–1
}

/**
 * How much to trust a young restaurant's thin review record.
 *
 * A place open four months with 40 reviews is not worse than one open ten
 * years with 4 000 — we simply know less. Rather than scoring it down, we
 * widen its uncertainty: its score is pulled toward the pool average instead
 * of toward zero, and the serendipity path in the roulette gives it a way in.
 */
export function newRestaurantProtection(openedAt: string | null, now = new Date()): {
  isNew: boolean
  monthsOpen: number
  /** 0–1 multiplier applied to volume-derived penalties. 0 disables them entirely. */
  volumePenaltyMultiplier: number
} {
  if (!openedAt) return { isNew: false, monthsOpen: Infinity, volumePenaltyMultiplier: 1 }

  const opened = new Date(openedAt)
  if (Number.isNaN(opened.getTime())) {
    return { isNew: false, monthsOpen: Infinity, volumePenaltyMultiplier: 1 }
  }

  const monthsOpen = (now.getTime() - opened.getTime()) / (30.44 * 86_400_000)
  const isNew = monthsOpen < 18

  return {
    isNew,
    monthsOpen,
    // Ramps linearly from 0 at opening to 1 at 18 months.
    volumePenaltyMultiplier: isNew ? Math.max(0, monthsOpen / 18) : 1,
  }
}

/**
 * Caps how much any one platform can contribute.
 *
 * Without this, a restaurant with a huge Google presence and nothing else
 * scores like one corroborated everywhere. Contributions above `maxShare` of
 * the total are scaled back, so breadth of evidence beats depth on one site.
 */
export function balancePlatforms(
  contributions: Record<string, number>,
  maxShare = 0.5,
): Record<string, number> {
  const entries = Object.entries(contributions).filter(([, v]) => v > 0)
  const total = entries.reduce((a, [, v]) => a + v, 0)
  if (total <= 0 || entries.length <= 1) return contributions

  const out: Record<string, number> = { ...contributions }
  let excess = 0

  for (const [key, value] of entries) {
    const cap = total * maxShare
    if (value > cap) {
      excess += value - cap
      out[key] = cap
    }
  }

  if (excess > 0) {
    // Redistribute the trimmed excess across the platforms that were under cap,
    // proportionally — the evidence does not vanish, it just stops dominating.
    const under = entries.filter(([k]) => out[k] < total * maxShare)
    const underTotal = under.reduce((a, [k]) => a + out[k], 0)
    if (underTotal > 0) {
      for (const [key] of under) out[key] += excess * (out[key] / underTotal)
    }
  }

  return out
}

/**
 * Agreement across platforms, 0–1.
 *
 * Ratings are rescaled to each platform's own mean before comparison, so
 * Yelp's structurally lower numbers are not mistaken for disagreement.
 */
export function crossPlatformAgreement(
  ratings: { value: number; platformMean: number }[],
): number {
  const usable = ratings.filter((r) => r.value > 0)
  if (usable.length < 2) return 0.5 // one platform is neither agreement nor conflict

  const centred = usable.map((r) => r.value - r.platformMean)
  const mean = centred.reduce((a, b) => a + b, 0) / centred.length
  const spread = Math.sqrt(
    centred.reduce((a, b) => a + (b - mean) ** 2, 0) / centred.length,
  )
  // A 0.5-star disagreement after centring is substantial.
  return Math.max(0, 1 - spread / 0.5)
}

/**
 * Suspicious-review heuristic, 0–1.
 *
 * Detects the shapes that fake review campaigns leave behind: a near-perfect
 * average with almost no middling reviews, or a volume of reviews wildly out
 * of step with how long the place has been open.
 */
export function suspiciousReviewRisk(params: {
  rating: number
  reviewCount: number
  reviewVelocity: number
  monthsOpen: number
  ratingDistributionSpread: number
}): number {
  const { rating, reviewCount, reviewVelocity, monthsOpen, ratingDistributionSpread } = params
  let risk = 0

  // Implausibly perfect at scale.
  if (rating >= 4.85 && reviewCount > 300) risk += 0.35
  // Almost no variance in opinion is itself the anomaly.
  if (ratingDistributionSpread < 0.25 && reviewCount > 150) risk += 0.3
  // Velocity far above what the lifetime count implies.
  if (Number.isFinite(monthsOpen) && monthsOpen > 6) {
    const expected = reviewCount / monthsOpen
    if (expected > 0 && reviewVelocity > expected * 4) risk += 0.3
  }

  return Math.min(1, risk)
}

/** Standard deviation of a rating sample — the input to the spread checks above. */
export function ratingSpread(ratings: number[]): number {
  if (ratings.length < 2) return 1
  const mean = ratings.reduce((a, b) => a + b, 0) / ratings.length
  return Math.sqrt(ratings.reduce((a, b) => a + (b - mean) ** 2, 0) / ratings.length)
}

/**
 * Recency-weighted mean with a 12-month half-life.
 *
 * Used for sentiment momentum: what people said last month matters more than
 * what they said in 2019.
 */
export function recencyWeightedMean(
  points: { value: number; date: string }[],
  now = new Date(),
  halfLifeDays = 365,
): number {
  if (points.length === 0) return 0
  let weighted = 0
  let weight = 0
  for (const p of points) {
    const age = (now.getTime() - Date.parse(p.date)) / 86_400_000
    if (!Number.isFinite(age)) continue
    const w = Math.pow(0.5, Math.max(0, age) / halfLifeDays)
    weighted += p.value * w
    weight += w
  }
  return weight > 0 ? weighted / weight : 0
}

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
export const to100 = (v: number) => Math.round(clamp01(v) * 100)
