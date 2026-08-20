import type { ChainTier, Cuisine, PriceLevel, Vibe } from '@/services/restaurants/types'

/**
 * Qualitative reputation dials, each 0–1.
 *
 * These are the honest part of the demo corpus: they encode real, checkable
 * facts about a restaurant's standing (is the cooking exceptional? do locals
 * actually push it? is it coasting on hype?). The synthetic Google/Yelp/Reddit
 * numbers are *derived* from these dials by data/seed/generate.ts rather than
 * invented independently, which is why they hang together coherently.
 *
 * When a live API key is present the derived numbers are replaced wholesale by
 * real ones and these dials stop being used for that source.
 */
export interface Reputation {
  /** Cooking quality as the food press and serious eaters would rate it. */
  food: number
  /** How hard locals push it unprompted — the Reddit/word-of-mouth dial. */
  love: number
  /** Quality relative to what you pay. */
  value: number
  /** Fame / review volume, independent of quality. */
  volume: number
  /** Influencer and marketing noise not backed by the cooking. */
  hype: number
  /** Tourist-trap character: transient custom, coasting on location. */
  tourist: number
  /** Critical and guide recognition. */
  editorial: number
  /** Recent slide in sentiment. */
  decline: number
  /** Suspicious review patterns. */
  fake: number
}

export const R = (
  food: number,
  love: number,
  value: number,
  volume: number,
  hype = 0.1,
  tourist = 0.05,
  editorial = 0,
  decline = 0,
  fake = 0,
): Reputation => ({ food, love, value, volume, hype, tourist, editorial, decline, fake })

export interface SeedEntry {
  name: string
  /** Neighbourhood id from data/seed/neighbourhoods.ts */
  nb: string
  cuisines: Cuisine[]
  price: PriceLevel
  tier: ChainTier
  vibes: Vibe[]
  /**
   * Approximate opening year. Only set where reasonably confident; drives the
   * new-restaurant protection path. `null` means unknown, treated as established.
   */
  opened: number | null
  rep: Reputation
  /** Dishes locals actually name. Feeds the "X is the move" intelligence chip. */
  dishes: string[]
  /** One-line qualitative anchor, used by the heuristic analyzer. */
  note: string
}
