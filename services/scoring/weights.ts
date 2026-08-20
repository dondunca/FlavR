import type { ChainTier } from '../restaurants/types'
import type { ComponentKey, PenaltyKey } from './types'

/**
 * Scoring configuration.
 *
 * Versioned and hot-swappable so weights can later be trained from the
 * `feedback` and `spins` tables without a schema change: a new version is a
 * new row in `restaurant_scores`, and old scores stay auditable.
 */

export interface ScoringWeights {
  version: string
  /** Component weights in points; must sum to 100. */
  components: Record<ComponentKey, number>
  /** Maximum points each penalty can remove (as a positive number). */
  penalties: Record<PenaltyKey, number>
  /** Bayesian prior strength, in reviews. */
  priorWeight: number
  /** Ceiling on any single platform's share of the evidence. */
  maxPlatformShare: number
}

export const COMPONENT_LABELS: Record<ComponentKey, string> = {
  food_quality: 'Food quality',
  local_love: 'Local & Reddit love',
  consistency: 'Cross-platform consistency',
  momentum: 'Recency & momentum',
  value: 'Value for money',
  independence: 'Independent / hidden gem',
  editorial: 'Editorial & awards',
}

export const PENALTY_LABELS: Record<PenaltyKey, string> = {
  chain: 'Chain restaurant',
  tourist_trap: 'Tourist-trap indicators',
  hype_vs_quality: 'Hype exceeds quality',
  sentiment_decline: 'Declining sentiment',
  suspicious_reviews: 'Suspicious review patterns',
  reddit_overrated: 'Locals call it overrated',
}

/**
 * v1 — the weighting from the product brief.
 *
 * The shape of this encodes the product's opinion: food quality is the single
 * biggest input, but local advocacy at 20% plus the independence factor at 10%
 * together outweigh it, which is what stops the engine collapsing into "highest
 * rated restaurant nearby".
 */
export const WEIGHTS_V1: ScoringWeights = {
  version: 'v1',
  components: {
    food_quality: 30,
    local_love: 20,
    consistency: 15,
    momentum: 10,
    value: 10,
    independence: 10,
    editorial: 5,
  },
  penalties: {
    chain: 30,
    tourist_trap: 20,
    hype_vs_quality: 15,
    sentiment_decline: 10,
    suspicious_reviews: 20,
    reddit_overrated: 25,
  },
  priorWeight: 60,
  maxPlatformShare: 0.5,
}

const REGISTRY: Record<string, ScoringWeights> = { v1: WEIGHTS_V1 }

export function getWeights(version = 'v1'): ScoringWeights {
  const w = REGISTRY[version]
  if (!w) throw new Error(`Unknown weights version: ${version}`)
  return w
}

/** Register an experimental weighting at runtime — used by the admin dashboard. */
export function registerWeights(w: ScoringWeights): void {
  const total = Object.values(w.components).reduce((a, b) => a + b, 0)
  if (Math.abs(total - 100) > 0.001) {
    throw new Error(`Component weights must sum to 100, got ${total}`)
  }
  REGISTRY[w.version] = w
}

/**
 * Chain penalty scaled by tier.
 *
 * A small local group is two or three people's life's work, not a chain, so it
 * takes no penalty. The penalty ramps sharply from regional upward.
 */
export const CHAIN_PENALTY_SCALE: Record<ChainTier, number> = {
  independent: 0,
  small_local_group: 0,
  regional_chain: 0.5,
  national_chain: 0.9,
  global_chain: 1,
}
