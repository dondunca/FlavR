import type { ScoredRestaurant } from '../db/types'
import type { FeedbackAction, FeedbackRecord } from '../db/types'
import type { Cuisine, PriceLevel, Vibe } from '../restaurants/types'
import { clamp01 } from '../scoring/safeguards'

/**
 * Personalised taste graph.
 *
 * Built entirely from feedback the user has actually given — no demographics,
 * no third-party data. Every field is a learned preference with a plain
 * meaning, so the "why did Roulette pick this?" sheet can explain personalised
 * results as readily as it explains scoring.
 */

export interface TasteGraph {
  /** -1 (dislikes) to 1 (loves), per cuisine. */
  cuisineAffinity: Partial<Record<Cuisine, number>>
  /** -1 to 1, per vibe. */
  vibeAffinity: Partial<Record<Vibe, number>>
  /** -1 to 1, per price band. */
  priceAffinity: Partial<Record<PriceLevel, number>>
  /** 0–1. How much they favour independents over established institutions. */
  independencePreference: number
  /** 0–1. How much they favour hidden gems over famous places. */
  hiddenGemPreference: number
  /** 0–1. Learned adventurousness — seeds the slider on later visits. */
  adventurousness: number
  /** Dishes named in restaurants they loved. */
  favouriteDishes: string[]
  /** Never suggest these again. */
  blocked: string[]
  /** How many feedback events this graph is built from. */
  sampleSize: number
  updatedAt: string
}

export function emptyTasteGraph(): TasteGraph {
  return {
    cuisineAffinity: {},
    vibeAffinity: {},
    priceAffinity: {},
    independencePreference: 0.5,
    hiddenGemPreference: 0.5,
    adventurousness: 0.35,
    favouriteDishes: [],
    blocked: [],
    sampleSize: 0,
    updatedAt: new Date().toISOString(),
  }
}

/**
 * Signed weight per feedback action.
 *
 * Post-visit verdicts outweigh pre-visit reactions roughly 2:1 — "I went and
 * it was amazing" is far stronger evidence than "looks good", and treating
 * them equally would let idle swiping drown out real experience.
 */
const ACTION_WEIGHT: Record<FeedbackAction, number> = {
  // Pre-visit reactions
  love: 1.0,
  like: 0.4,
  dislike: -0.5,
  never: -1.2,
  // Post-visit verdicts
  amazing: 2.0,
  good: 0.9,
  average: -0.2,
  terrible: -2.0,
}

/** Learning rate. Low enough that no single rating swings the graph. */
const RATE = 0.22

function nudge(current: number | undefined, weight: number, base = 0): number {
  const value = current ?? base
  return Math.max(-1, Math.min(1, value + RATE * weight))
}

/**
 * Rebuilds the graph from the full feedback history.
 *
 * Recomputing from scratch rather than mutating incrementally means the graph
 * is always reproducible from stored events — it can be replayed after a
 * weighting change, and there is no drifting derived state to debug.
 */
export function buildTasteGraph(
  feedback: FeedbackRecord[],
  restaurantsById: Map<string, ScoredRestaurant>,
): TasteGraph {
  const graph = emptyTasteGraph()

  // Oldest first, so recent feedback lands last and moves the graph most.
  const ordered = [...feedback].sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  let independenceSignal = 0
  let hiddenGemSignal = 0
  let adventureSignal = 0
  let signalCount = 0

  for (const event of ordered) {
    const weight = ACTION_WEIGHT[event.action] ?? 0
    if (event.action === 'never' && !graph.blocked.includes(event.restaurantId)) {
      graph.blocked.push(event.restaurantId)
    }

    const entry = restaurantsById.get(event.restaurantId)
    if (!entry) continue

    const { restaurant, intelligence } = entry

    for (const cuisine of restaurant.cuisines) {
      graph.cuisineAffinity[cuisine] = nudge(graph.cuisineAffinity[cuisine], weight)
    }
    for (const vibe of restaurant.vibes) {
      graph.vibeAffinity[vibe] = nudge(graph.vibeAffinity[vibe], weight)
    }
    graph.priceAffinity[restaurant.priceLevel] = nudge(
      graph.priceAffinity[restaurant.priceLevel],
      weight,
    )

    if (weight > 0) {
      for (const theme of intelligence.positiveThemes) {
        if (theme.dish && !graph.favouriteDishes.includes(theme.dish)) {
          graph.favouriteDishes.push(theme.dish)
        }
      }
    }

    // Positive feedback on an independent nudges the independence preference
    // up; positive feedback on a chain nudges it down.
    const isIndependent = restaurant.chainTier === 'independent' ? 1 : -1
    independenceSignal += weight * isIndependent
    hiddenGemSignal += weight * ((intelligence.hiddenGemScore - 50) / 50)
    // Liking unusual or less-familiar places reads as adventurousness.
    adventureSignal +=
      weight * (restaurant.vibes.includes('unusual') ? 1 : intelligence.hiddenGemScore > 70 ? 0.5 : -0.2)
    signalCount++
  }

  if (signalCount > 0) {
    graph.independencePreference = clamp01(0.5 + independenceSignal / (signalCount * 4))
    graph.hiddenGemPreference = clamp01(0.5 + hiddenGemSignal / (signalCount * 3))
    graph.adventurousness = clamp01(0.35 + adventureSignal / (signalCount * 4))
  }

  graph.favouriteDishes = graph.favouriteDishes.slice(0, 20)
  graph.sampleSize = ordered.length
  graph.updatedAt = new Date().toISOString()
  return graph
}

/**
 * Affinity between a user and a candidate, -1 to 1.
 *
 * Fed into the roulette as a bounded multiplier, never as a filter — the point
 * is to tilt the draw, not to build an echo chamber where the user only ever
 * sees more of what they already picked.
 */
export function affinityFor(graph: TasteGraph, candidate: ScoredRestaurant): number {
  const { restaurant, intelligence } = candidate

  const cuisineScores = restaurant.cuisines
    .map((c) => graph.cuisineAffinity[c])
    .filter((v): v is number => v !== undefined)
  const cuisine = cuisineScores.length
    ? cuisineScores.reduce((a, b) => a + b, 0) / cuisineScores.length
    : 0

  const vibeScores = restaurant.vibes
    .map((v) => graph.vibeAffinity[v])
    .filter((v): v is number => v !== undefined)
  const vibe = vibeScores.length ? vibeScores.reduce((a, b) => a + b, 0) / vibeScores.length : 0

  const price = graph.priceAffinity[restaurant.priceLevel] ?? 0

  const independence =
    (restaurant.chainTier === 'independent' ? 1 : -1) * (graph.independencePreference - 0.5) * 2
  const hiddenGem = ((intelligence.hiddenGemScore - 50) / 50) * (graph.hiddenGemPreference - 0.5) * 2

  const raw =
    cuisine * 0.35 + vibe * 0.2 + price * 0.15 + independence * 0.15 + hiddenGem * 0.15

  // Confidence ramp: with three data points the graph barely moves anything;
  // by ~25 it applies at full strength. Prevents a cold-start overfit.
  const confidence = Math.min(1, graph.sampleSize / 25)
  return Math.max(-1, Math.min(1, raw * confidence))
}

/** Human-readable account of the personalisation, for the explainability sheet. */
export function explainAffinity(graph: TasteGraph, candidate: ScoredRestaurant): string | null {
  if (graph.sampleSize < 3) return null

  const reasons: string[] = []
  for (const cuisine of candidate.restaurant.cuisines) {
    const value = graph.cuisineAffinity[cuisine]
    if (value !== undefined && value > 0.3) reasons.push(`you rate ${cuisine.replace(/_/g, ' ')} highly`)
  }
  if (graph.independencePreference > 0.65 && candidate.restaurant.chainTier === 'independent') {
    reasons.push('you consistently pick independents')
  }
  if (graph.hiddenGemPreference > 0.65 && candidate.intelligence.hiddenGemScore > 65) {
    reasons.push('you go for places off the beaten track')
  }

  return reasons.length ? `Matched to your taste: ${reasons.join(', ')}.` : null
}
