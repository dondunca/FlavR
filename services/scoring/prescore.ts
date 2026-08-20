import type { ChainTier, Restaurant } from '../restaurants/types'
import {
  PLATFORM_PRIOR_MEAN,
  bayesianRating,
  clamp01,
  dampPopularity,
  normaliseWithinNeighbourhood,
} from './safeguards'

/**
 * Shortlisting score, computed from discovery-only fields.
 *
 * The two-phase ingest needs to decide which restaurants are worth buying
 * reviews for *before* it has any reviews. So this ranks on what a cheap
 * Nearby Search returns — rating, review count, price band, category, and the
 * chain classification — and nothing else.
 *
 * It is deliberately not the real score. It exists to be roughly right about
 * which few hundred restaurants deserve the expensive call, and it keeps the
 * same anti-popularity stance so the shortlist is not just "most reviewed".
 */

const CHAIN_PRESCORE_PENALTY: Record<ChainTier, number> = {
  independent: 0,
  small_local_group: 0,
  regional_chain: 0.25,
  national_chain: 0.55,
  global_chain: 0.7,
}

export interface PrescoreContext {
  restaurant: Restaurant
  /** Review counts of every discovered restaurant in the same neighbourhood. */
  neighbourhoodReviewCounts: number[]
  touristIndex: number
}

/** 0–1. Higher means more worth spending a detail call on. */
export function prescore(ctx: PrescoreContext): number {
  const google = ctx.restaurant.signals.google
  if (!google) return 0

  // Same Bayesian shrinkage as the real scorer, so a 4.9 from 11 reviews does
  // not jump the queue ahead of a 4.6 from 900.
  const adjusted = bayesianRating(
    google.rating,
    google.reviewCount,
    PLATFORM_PRIOR_MEAN.google,
  )
  // Mapped across the band restaurants actually occupy, not the theoretical
  // 0–5. Almost every candidate worth shortlisting sits between 4.0 and 4.9;
  // spreading that over a 3.2–4.9 range compressed every good independent into
  // a 0.05-wide band, which made the ranking inside it effectively arbitrary.
  const quality = clamp01((adjusted - 4.0) / 0.85)

  // Enough of a sample to mean something, saturating quickly.
  const confidence = dampPopularity(google.reviewCount, 250)

  // Being quiet for the area is a mild positive, deliberately *mild*.
  //
  // An earlier version weighted this at 0.2 and it inverted the shortlist:
  // Sömine, Silk Road and Mangal 1 — the three highest-scoring restaurants in
  // the corpus once fully scored — ranked 55th to 80th here purely for having
  // 800–1,000 reviews instead of 400, and a 60-slot shortlist dropped them.
  //
  // Obscurity is only a small part of the real score, and `shortlist()` already
  // reserves places for genuinely unknown candidates. Weighting it heavily here
  // as well double-counts it and throws away the best restaurants before the
  // engine ever gets to look at them.
  const fame = normaliseWithinNeighbourhood(
    google.reviewCount,
    ctx.neighbourhoodReviewCounts,
  )
  const underTheRadar = 1 - fame

  const chainPenalty = CHAIN_PRESCORE_PENALTY[ctx.restaurant.chainTier]

  return clamp01(
    quality * 0.65 +
      confidence * 0.2 +
      underTheRadar * 0.05 +
      (1 - ctx.touristIndex) * 0.1 -
      chainPenalty,
  )
}

/**
 * Picks which restaurants get the expensive treatment.
 *
 * Takes the best by prescore, but reserves a share of the shortlist for the
 * quietest candidates in each neighbourhood. Without that reservation a purely
 * score-ordered shortlist quietly rebuilds the popularity bias the engine is
 * built to resist — the hidden gems would be filtered out before they ever got
 * the reviews needed to prove themselves.
 */
export function shortlist(
  scored: { restaurant: Restaurant; prescore: number }[],
  limit: number,
  quietReservation = 0.25,
): Restaurant[] {
  if (scored.length <= limit) return scored.map((s) => s.restaurant)

  const byScore = [...scored].sort((a, b) => b.prescore - a.prescore)
  const reserved = Math.floor(limit * quietReservation)
  const chosen = new Map<string, Restaurant>()

  for (const entry of byScore.slice(0, limit - reserved)) {
    chosen.set(entry.restaurant.id, entry.restaurant)
  }

  // Fill the reservation with the least-reviewed decent candidates.
  const quiet = [...scored]
    .filter((s) => !chosen.has(s.restaurant.id) && s.prescore > 0.25)
    .sort(
      (a, b) =>
        (a.restaurant.signals.google?.reviewCount ?? 0) -
        (b.restaurant.signals.google?.reviewCount ?? 0),
    )

  for (const entry of quiet) {
    if (chosen.size >= limit) break
    chosen.set(entry.restaurant.id, entry.restaurant)
  }

  return [...chosen.values()]
}
