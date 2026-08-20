import type { ScoredRestaurant } from '@/services/db/types'
import type {
  ChainTier,
  Cuisine,
  PriceLevel,
  Restaurant,
  RestaurantIntelligence,
  SourceName,
  Vibe,
} from '@/services/restaurants/types'
import { scoreRestaurant } from '@/services/scoring/restaurantScore'

/** Test fixtures. Deliberately minimal — each test sets only what it asserts on. */

export function makeRestaurant(overrides: Partial<Restaurant> = {}): Restaurant {
  return {
    id: overrides.id ?? 'test-restaurant',
    name: overrides.name ?? 'Test Restaurant',
    lat: 51.5136,
    lng: -0.1365,
    address: null,
    phone: null,
    website: null,
    googlePlaceId: null,
    neighbourhood: 'soho',
    cuisines: ['italian'] as Cuisine[],
    priceLevel: 2 as PriceLevel,
    vibes: [] as Vibe[],
    chainTier: 'independent' as ChainTier,
    chainProbability: 0.03,
    openedAt: null,
    photoUrl: null,
    menuUrl: null,
    openingHours: null,
    signals: {},
    provenance: 'mock',
    ...overrides,
  }
}

export function makeIntelligence(
  overrides: Partial<RestaurantIntelligence> = {},
): RestaurantIntelligence {
  return {
    foodQualityScore: 70,
    authenticityScore: 70,
    localLoveScore: 60,
    valueScore: 65,
    serviceScore: 70,
    consistencyScore: 70,
    touristTrapRisk: 0.1,
    chainProbability: 0.03,
    hypeVsQualityScore: 70,
    hiddenGemScore: 50,
    redditSentimentScore: 65,
    editorialScore: 30,
    positiveThemes: [],
    negativeThemes: [],
    summary: '',
    analyzer: 'heuristic',
    ...overrides,
  }
}

/** A scored candidate at an exact score, for testing selection behaviour. */
export function makeCandidate(
  id: string,
  rouletteScore: number,
  overrides: {
    restaurant?: Partial<Restaurant>
    intelligence?: Partial<RestaurantIntelligence>
  } = {},
): ScoredRestaurant {
  const restaurant = makeRestaurant({ id, name: id, ...overrides.restaurant })
  const intelligence = makeIntelligence(overrides.intelligence)
  return {
    restaurant,
    intelligence,
    score: {
      restaurantId: id,
      weightsVersion: 'v1',
      components: [],
      baseScore: rouletteScore,
      rawScore: rouletteScore,
      penalties: [],
      rouletteScore,
      evidenceCoverage: 1,
      computedAt: new Date().toISOString(),
    },
    distanceMeters: 400,
  }
}

/** Runs the real scorer over a fixture. */
export function scoreFixture(
  restaurant: Restaurant,
  intelligence: RestaurantIntelligence,
  neighbourhoodReviewCounts: number[] = [100, 200, 400, 800, 1600],
  touristIndex = 0.3,
  liveSources?: SourceName[],
) {
  return scoreRestaurant({
    restaurant,
    intelligence,
    neighbourhoodReviewCounts,
    touristIndex,
    liveSources,
    now: new Date('2026-08-12T12:00:00Z'),
  })
}
