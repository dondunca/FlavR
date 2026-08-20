import type { Restaurant, RestaurantIntelligence } from '../restaurants/types'
import {
  PLATFORM_PRIOR_MEAN,
  balancePlatforms,
  bayesianRating,
  clamp01,
  crossPlatformAgreement,
  dampPopularity,
  newRestaurantProtection,
  normaliseWithinNeighbourhood,
  ratingSpread,
  recencyWeightedMean,
  suspiciousReviewRisk,
} from './safeguards'
import type {
  AppliedPenalty,
  ScoreBreakdown,
  ScoreComponent,
  SignalInfluence,
} from './types'
import {
  CHAIN_PENALTY_SCALE,
  COMPONENT_LABELS,
  PENALTY_LABELS,
  getWeights,
  type ScoringWeights,
} from './weights'

/**
 * The Restaurant Quality Score.
 *
 * Produces a 0–100 score plus a full decomposition — every component's raw
 * subscore, its weight, its contribution, and a sentence explaining it, along
 * with every penalty applied and why. The decomposition is stored rather than
 * recomputed so the admin dashboard and the "why this?" sheet are reporting
 * the actual arithmetic rather than a plausible-looking reconstruction.
 */

/**
 * Calibration anchors mapping the raw weighted score to the published 0–100
 * scale, as [raw, published] pairs.
 *
 * Why this exists: the seven component formulas are deliberately conservative,
 * so a raw score compresses into roughly 40–78 even across a corpus spanning
 * McDonald's and two-Michelin-star kitchens. That ranks correctly but reads
 * wrong — telling someone that one of London's best tapas bars is a "63/100"
 * misinforms them, and it makes the brief's "pool of 85+" unreachable.
 *
 * So ranking and presentation are separated. The raw model decides the order;
 * this curve decides what number to publish. It is strictly monotonic, so it
 * cannot change any restaurant's rank relative to another — it only restates
 * the scale so that 90+ means "exceptional", ~70 means "solid", and a tourist
 * trap still lands near zero.
 *
 * Anchors are set from the observed corpus distribution (median ≈ 63 raw,
 * p90 ≈ 72, max ≈ 77). If live API data shifts that distribution materially,
 * these should be re-fitted — which is exactly why they sit in one table.
 */
const CALIBRATION: [number, number][] = [
  [0, 0],
  [40, 25],
  [55, 55],
  [63, 68],
  [68, 78],
  [72, 86],
  [77, 94],
  [85, 99],
  [100, 100],
]

/** Piecewise-linear interpolation over the anchors above. Monotonic by construction. */
export function calibrate(raw: number): number {
  const x = Math.max(0, Math.min(100, raw))
  for (let i = 1; i < CALIBRATION.length; i++) {
    const [x1, y1] = CALIBRATION[i - 1]
    const [x2, y2] = CALIBRATION[i]
    if (x <= x2) {
      const t = x2 === x1 ? 0 : (x - x1) / (x2 - x1)
      return +(y1 + t * (y2 - y1)).toFixed(1)
    }
  }
  return 100
}

export interface ScoreContext {
  restaurant: Restaurant
  intelligence: RestaurantIntelligence
  /** Google review counts for every restaurant in the same neighbourhood. */
  neighbourhoodReviewCounts: number[]
  /** 0–1 tourist density of the neighbourhood. */
  touristIndex: number
  now?: Date
}

export function scoreRestaurant(
  ctx: ScoreContext,
  weights: ScoringWeights = getWeights('v1'),
): ScoreBreakdown {
  const { restaurant, intelligence } = ctx
  const now = ctx.now ?? new Date()
  const { google, yelp, reddit } = restaurant.signals

  const age = newRestaurantProtection(restaurant.openedAt, now)

  const components: ScoreComponent[] = []
  const add = (
    key: keyof typeof COMPONENT_LABELS,
    raw: number,
    explanation: string,
  ) => {
    const weight = weights.components[key]
    const bounded = Math.max(0, Math.min(100, raw))
    components.push({
      key,
      label: COMPONENT_LABELS[key],
      raw: Math.round(bounded),
      weight,
      contribution: +((bounded * weight) / 100).toFixed(2),
      explanation,
    })
  }

  // -- food quality ---------------------------------------------------------

  const googleAdjusted = google
    ? bayesianRating(google.rating, google.reviewCount, PLATFORM_PRIOR_MEAN.google, weights.priorWeight)
    : null
  const yelpAdjusted = yelp
    ? bayesianRating(yelp.rating, yelp.reviewCount, PLATFORM_PRIOR_MEAN.yelp, weights.priorWeight)
    : null

  add(
    'food_quality',
    intelligence.foodQualityScore,
    googleAdjusted !== null && google
      ? `Google ${google.rating.toFixed(1)} from ${google.reviewCount.toLocaleString()} reviews shrinks to ${googleAdjusted.toFixed(2)} against the platform mean; review text corroborates the cooking.`
      : 'Derived from review text; no platform rating available.',
  )

  // -- local love -----------------------------------------------------------

  // Counted the same way the "what each source says" panel counts them, so the
  // explanation and the source summary can never disagree on screen.
  const organic = (reddit?.mentions ?? []).filter((m) => m.organic)
  const positiveOrganic = organic.filter((m) => m.sentiment > 0.5)
  add(
    'local_love',
    intelligence.localLoveScore,
    organic.length > 0
      ? `${organic.length} organic Reddit mention${organic.length === 1 ? '' : 's'} ` +
        `from ${reddit?.distinctRecommenders ?? 0} distinct people, ` +
        `${positiveOrganic.length} of them positive.`
      : 'No organic local recommendations found.',
  )

  // -- consistency ----------------------------------------------------------

  // Two things have to hold: the platforms must agree, and the evidence must
  // not all come from one of them.
  const agreement = crossPlatformAgreement([
    ...(google ? [{ value: google.rating, platformMean: PLATFORM_PRIOR_MEAN.google }] : []),
    ...(yelp ? [{ value: yelp.rating, platformMean: PLATFORM_PRIOR_MEAN.yelp }] : []),
  ])

  const rawEvidence: Record<string, number> = {
    google: google ? dampPopularity(google.reviewCount) : 0,
    yelp: yelp ? dampPopularity(yelp.reviewCount) * 0.8 : 0,
    reddit: reddit ? Math.min(1, organic.length / 10) : 0,
    editorial: intelligence.editorialScore / 100,
  }
  const balanced = balancePlatforms(rawEvidence, weights.maxPlatformShare)
  const platformsPresent = Object.values(balanced).filter((v) => v > 0.05).length
  const breadth = Math.min(1, platformsPresent / 3)

  add(
    'consistency',
    (agreement * 0.55 + breadth * 0.25 + (intelligence.consistencyScore / 100) * 0.2) * 100,
    platformsPresent <= 1
      ? 'Evidence comes from a single platform, so consistency cannot be corroborated.'
      : `${platformsPresent} independent sources agree within ${((1 - agreement) * 0.5).toFixed(2)} stars after normalising each platform's scale.`,
  )

  // -- momentum -------------------------------------------------------------

  const recentSentiment = recencyWeightedMean(
    [
      ...(google?.recentReviews ?? []).map((r) => ({ value: r.rating / 5, date: r.createdAt })),
      ...(yelp?.recentReviews ?? []).map((r) => ({ value: r.rating / 5, date: r.createdAt })),
    ],
    now,
  )
  const trend = google?.ratingTrend ?? 0
  // A new restaurant with a thin record is not penalised for it — its momentum
  // is pulled toward neutral rather than toward zero.
  const momentumRaw = age.isNew
    ? 55 + trend * 40 + recentSentiment * 25
    : 30 + trend * 55 + recentSentiment * 55

  add(
    'momentum',
    momentumRaw,
    age.isNew
      ? `Open ${Math.round(age.monthsOpen)} months — judged on early signals with a widened uncertainty band rather than on volume.`
      : trend >= 0
        ? `Recent reviews are running ${trend >= 0 ? '+' : ''}${trend.toFixed(2)} against the lifetime average.`
        : `Recent reviews are running ${trend.toFixed(2)} below the lifetime average.`,
  )

  // -- value ----------------------------------------------------------------

  add(
    'value',
    intelligence.valueScore,
    `Quality relative to a ${'£'.repeat(restaurant.priceLevel)} price band.`,
  )

  // -- independence / hidden gem -------------------------------------------

  // Volume is z-scored against the neighbourhood, so "not many reviews" means
  // "few for this area" rather than "few in absolute terms".
  const relativeVolume = normaliseWithinNeighbourhood(
    google?.reviewCount ?? 0,
    ctx.neighbourhoodReviewCounts,
  )
  const independenceRaw =
    (1 - intelligence.chainProbability) * 55 +
    intelligence.hiddenGemScore * 0.3 +
    (1 - relativeVolume) * 15

  add(
    'independence',
    independenceRaw,
    restaurant.chainTier === 'independent'
      ? `Independent, and ${relativeVolume < 0.5 ? 'quieter' : 'busier'} than the ${restaurant.neighbourhood} average by review volume.`
      : `Classified as ${restaurant.chainTier.replace(/_/g, ' ')}.`,
  )

  // -- editorial ------------------------------------------------------------

  add(
    'editorial',
    intelligence.editorialScore,
    (restaurant.signals.editorial?.mentions.length ?? 0) > 0
      ? `${restaurant.signals.editorial!.mentions.length} guide or press mention(s), weighted by source authority and recency.`
      : 'No editorial coverage found.',
  )

  const baseScore = components.reduce((a, c) => a + c.contribution, 0)

  // -- penalties ------------------------------------------------------------

  const penalties: AppliedPenalty[] = []
  const penalise = (key: keyof typeof PENALTY_LABELS, fraction: number, reason: string) => {
    const points = -(weights.penalties[key] * clamp01(fraction))
    if (points > -0.5) return // ignore rounding dust
    penalties.push({ key, label: PENALTY_LABELS[key], points: +points.toFixed(1), reason })
  }

  penalise(
    'chain',
    CHAIN_PENALTY_SCALE[restaurant.chainTier],
    `Classified as ${restaurant.chainTier.replace(/_/g, ' ')}.`,
  )

  penalise(
    'tourist_trap',
    intelligence.touristTrapRisk,
    `Tourist-trap risk ${(intelligence.touristTrapRisk * 100).toFixed(0)}% from review language, neighbourhood density and weak repeat-visit signal.`,
  )

  // hypeVsQualityScore is high when the cooking justifies the attention, so
  // the penalty is on its complement.
  penalise(
    'hype_vs_quality',
    Math.max(0, (60 - intelligence.hypeVsQualityScore) / 60),
    `Attention outpaces what diners actually say about the food (hype-vs-quality ${intelligence.hypeVsQualityScore}/100).`,
  )

  penalise(
    'sentiment_decline',
    Math.max(0, -trend / 0.5),
    `Trailing reviews are ${trend.toFixed(2)} below the lifetime average.`,
  )

  const spread = ratingSpread([
    ...(google?.recentReviews ?? []).map((r) => r.rating),
    ...(yelp?.recentReviews ?? []).map((r) => r.rating),
  ])
  const suspicious = suspiciousReviewRisk({
    rating: google?.rating ?? 0,
    reviewCount: google?.reviewCount ?? 0,
    reviewVelocity: google?.reviewVelocity ?? 0,
    monthsOpen: age.monthsOpen,
    ratingDistributionSpread: spread,
  })
  penalise(
    'suspicious_reviews',
    suspicious * age.volumePenaltyMultiplier,
    `Review distribution is anomalous (spread ${spread.toFixed(2)}, velocity ${google?.reviewVelocity ?? 0}/month).`,
  )

  const overrated = (reddit?.mentions ?? []).filter((m) => m.callsOverrated)
  penalise(
    'reddit_overrated',
    Math.min(1, overrated.length / 6),
    overrated.length === 1
      ? '1 Reddit comment describes it as overrated or touristy.'
      : `${overrated.length} Reddit comments describe it as overrated or touristy.`,
  )

  const penaltyTotal = penalties.reduce((a, p) => a + p.points, 0)
  // Stored unclamped, deliberately. Heavily-penalised restaurants land well
  // below zero, and clamping here would erase how far below — which matters
  // when the roulette adds a penalty back for a user who opted into chains.
  // Clamping at that point made McDonald's (18 below zero) outrank Flat Iron.
  // `calibrate` clamps its own input, so nothing downstream sees a negative.
  const rawScore = baseScore + penaltyTotal
  const rouletteScore = calibrate(rawScore)

  return {
    restaurantId: restaurant.id,
    weightsVersion: weights.version,
    components,
    baseScore: +baseScore.toFixed(2),
    penalties,
    rawScore: +rawScore.toFixed(2),
    rouletteScore: +rouletteScore.toFixed(1),
    computedAt: now.toISOString(),
  }
}

/**
 * Ranks what actually moved the score, for the admin dashboard and the
 * explainability sheet.
 *
 * Components are measured against what an average component would have
 * contributed, so a 30-point component scoring 50/100 correctly reads as a
 * *negative* influence rather than a large positive one just because its
 * weight is big.
 */
export function influentialSignals(score: ScoreBreakdown): {
  positive: SignalInfluence[]
  negative: SignalInfluence[]
} {
  const positive: SignalInfluence[] = []
  const negative: SignalInfluence[] = []

  for (const c of score.components) {
    // Baseline: this component at 60/100, roughly "unremarkable".
    const delta = c.contribution - (60 * c.weight) / 100
    const entry: SignalInfluence = {
      label: c.label,
      points: +delta.toFixed(2),
      detail: c.explanation,
    }
    if (delta >= 0) positive.push(entry)
    else negative.push(entry)
  }

  for (const p of score.penalties) {
    negative.push({ label: p.label, points: p.points, detail: p.reason })
  }

  return {
    positive: positive.sort((a, b) => b.points - a.points),
    negative: negative.sort((a, b) => a.points - b.points),
  }
}
