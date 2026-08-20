import { googleFor, yelpFor } from '@/data/seed/generate'
import { config } from '../config'
import { entriesNear } from './mockCorpus'
import type {
  Cuisine,
  GeoArea,
  PriceLevel,
  Restaurant,
  RestaurantSourceAdapter,
  SearchFilters,
  SourceRestaurant,
  SourceSignals,
  YelpSignals,
} from './types'

/**
 * Yelp Fusion adapter.
 *
 * Yelp's UK coverage is far thinner than Google's, and its ratings run lower
 * for the same restaurant. Both facts are load-bearing: the consistency
 * component compares platforms, so a source that merely echoed Google would
 * contribute nothing. The mock reproduces both characteristics.
 */

const YELP_BASE = 'https://api.yelp.com/v3'

const CATEGORY_TO_CUISINE: Record<string, Cuisine> = {
  italian: 'italian', pizza: 'italian', japanese: 'japanese', ramen: 'japanese',
  sushi: 'japanese', mexican: 'mexican', tacos: 'mexican', thai: 'thai',
  indpak: 'indian', indian: 'indian', chinese: 'chinese', dimsum: 'chinese',
  szechuan: 'chinese', korean: 'korean', french: 'french', spanish: 'spanish',
  tapas: 'spanish', tapasmallplates: 'spanish', greek: 'greek',
  vietnamese: 'vietnamese', mideastern: 'middle_eastern', lebanese: 'middle_eastern',
  persian: 'middle_eastern', turkish: 'turkish', african: 'african',
  ethiopian: 'african', tradamerican: 'american', newamerican: 'american',
  burgers: 'american', mediterranean: 'mediterranean', portuguese: 'portuguese',
  caribbean: 'caribbean', peruvian: 'peruvian', british: 'british',
  fishnchips: 'british', gastropubs: 'british',
}

interface YelpBusiness {
  id: string
  name: string
  coordinates?: { latitude: number; longitude: number }
  location?: { display_address?: string[] }
  display_phone?: string
  url?: string
  rating?: number
  review_count?: number
  price?: string
  categories?: { alias: string; title: string }[]
}

interface YelpReview {
  rating: number
  text: string
  time_created: string
}

function toSourceRestaurant(b: YelpBusiness, reviews: YelpReview[] = []): SourceRestaurant | null {
  if (!b.coordinates) return null

  const recent = reviews.filter(
    (r) => Date.now() - Date.parse(r.time_created) < 180 * 86_400_000,
  )
  const recentRating = recent.length
    ? +(recent.reduce((a, r) => a + r.rating, 0) / recent.length).toFixed(1)
    : (b.rating ?? 0)

  const signals: YelpSignals = {
    businessId: b.id,
    rating: b.rating ?? 0,
    reviewCount: b.review_count ?? 0,
    priceLevel: b.price ? (b.price.length as PriceLevel) : null,
    categories: (b.categories ?? [])
      .map((c) => CATEGORY_TO_CUISINE[c.alias])
      .filter((c): c is Cuisine => Boolean(c)),
    recentRating,
    recentReviews: reviews.map((r) => ({
      text: r.text,
      rating: r.rating,
      createdAt: r.time_created,
    })),
  }

  return {
    source: 'yelp',
    sourceId: b.id,
    provenance: 'live',
    name: b.name,
    lat: b.coordinates.latitude,
    lng: b.coordinates.longitude,
    address: b.location?.display_address?.join(', ') ?? null,
    phone: b.display_phone ?? null,
    website: b.url ?? null,
    googlePlaceId: null,
    cuisines: signals.categories,
    priceLevel: signals.priceLevel,
    // Fusion's business payload carries no structured attributes comparable to
    // Google's, so Yelp contributes cuisine and rating evidence only.
    vibes: [],
    openedAt: null,
    neighbourhoodHint: null,
    signals: { yelp: signals },
    raw: b,
  }
}

async function yelpFetch<T>(path: string): Promise<T | null> {
  const res = await fetch(`${YELP_BASE}${path}`, {
    headers: { Authorization: `Bearer ${config.yelp.apiKey()}` },
  })
  // 403 here usually means the account's Fusion access tier, not a bad key.
  if (!res.ok) return null
  return (await res.json()) as T
}

export const yelpSource: RestaurantSourceAdapter = {
  name: 'yelp',

  isLive: () => config.yelp.isLive(),

  async search(area: GeoArea, _filters: SearchFilters): Promise<SourceRestaurant[]> {
    if (!config.yelp.isLive()) return mockSearch(area)

    // Fusion caps radius at 40 km.
    const radius = Math.round(
      Number.isFinite(area.radiusMeters) ? Math.min(area.radiusMeters, 40_000) : 40_000,
    )
    const params = new URLSearchParams({
      latitude: String(area.lat),
      longitude: String(area.lng),
      radius: String(radius),
      categories: 'restaurants',
      limit: '50',
      sort_by: 'rating',
    })

    const data = await yelpFetch<{ businesses?: YelpBusiness[] }>(
      `/businesses/search?${params}`,
    )
    if (!data) return []

    return (data.businesses ?? [])
      .map((b) => toSourceRestaurant(b))
      .filter((r): r is SourceRestaurant => r !== null)
  },

  async enrich(restaurant: Restaurant): Promise<SourceSignals | null> {
    if (!config.yelp.isLive()) {
      return restaurant.signals.yelp ? { yelp: restaurant.signals.yelp } : null
    }

    const existing = restaurant.signals.yelp?.businessId
    if (!existing) return null

    // Fusion's review endpoint returns at most three excerpts — enough to
    // detect a recent swing, not enough to be trusted alone.
    const reviews = await yelpFetch<{ reviews?: YelpReview[] }>(
      `/businesses/${existing}/reviews?limit=3&sort_by=yelp_sort`,
    )
    const business = await yelpFetch<YelpBusiness>(`/businesses/${existing}`)
    if (!business) return null

    const converted = toSourceRestaurant(business, reviews?.reviews ?? [])
    return converted?.signals ?? null
  },
}

// ---------------------------------------------------------------------------
// Mock
// ---------------------------------------------------------------------------

function mockSearch(area: GeoArea): Promise<SourceRestaurant[]> {
  const out: SourceRestaurant[] = []

  for (const { entry, lat, lng } of entriesNear(area)) {
    // yelpFor returns null for places Yelp simply does not carry, which is
    // the realistic UK case and gives entity resolution partial overlap to
    // cope with.
    const signals = yelpFor(entry, googleFor(entry))
    if (!signals) continue

    out.push({
      source: 'yelp',
      sourceId: signals.businessId!,
      provenance: 'mock',
      name: entry.name,
      lat,
      lng,
      address: null,
      phone: null,
      website: null,
      googlePlaceId: null,
      cuisines: entry.cuisines,
      priceLevel: entry.price,
      vibes: [],
      openedAt: null,
      neighbourhoodHint: entry.nb,
      signals: { yelp: signals },
      raw: { mock: true, seed: entry.name },
    })
  }

  return Promise.resolve(out)
}
