import { googleFor } from '@/data/seed/generate'
import { config } from '../config'
import { haversine, tileArea } from '../geo'
import { BudgetExceededError, RequestBudget, pricedFetch } from '../http/budget'
import { entriesNear } from './mockCorpus'
import type {
  Cuisine,
  GeoArea,
  GoogleSignals,
  OpeningHours,
  PriceLevel,
  Restaurant,
  RestaurantSourceAdapter,
  SearchFilters,
  SourceRestaurant,
  SourceSearchOptions,
  SourceSignals,
  Vibe,
} from './types'

/**
 * Google Places adapter.
 *
 * Live path targets Places API (New) — `places:searchNearby` and the place
 * details endpoint. Falls back to the demo corpus when no key is configured,
 * behind an identical interface, so nothing downstream changes.
 */

const PLACES_BASE = 'https://places.googleapis.com/v1'

/**
 * The field mask is mandatory on Places API (New), and it is also the billing
 * lever: the SKU tier is set by the most expensive field you ask for. Asking
 * for `reviews` puts a request in the top tier.
 *
 * So there are two masks, and the split is the whole cost strategy.
 *
 * DISCOVERY runs on every tile across the search area — hundreds of calls —
 * and asks only for what is needed to decide whether a restaurant is worth
 * looking at properly. No reviews, no hours, no photos.
 */
const DISCOVERY_FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.location',
  'places.rating',
  'places.userRatingCount',
  'places.priceLevel',
  'places.types',
  'places.primaryType',
].join(',')

/**
 * ENRICHMENT runs only on shortlisted restaurants — a small fraction of the
 * corpus — and buys the expensive fields the scoring engine actually needs to
 * form an opinion.
 */
const DETAIL_FIELD_MASK = [
  'id',
  'displayName',
  'formattedAddress',
  'location',
  'rating',
  'userRatingCount',
  'priceLevel',
  'types',
  'nationalPhoneNumber',
  'websiteUri',
  'regularOpeningHours',
  'reviews',
  'photos',
  // Attribute fields — these back the optional vibe filters.
  'outdoorSeating',
  'servesVegetarianFood',
  'goodForGroups',
  'reservable',
  'servesDinner',
].join(',')

/**
 * Tile radius for discovery. Small enough that a dense London street rarely
 * holds more than the 20 results a single Nearby call can return.
 */
const TILE_RADIUS_M = 700

/**
 * Places that carry the `restaurant` type without being somewhere you would
 * be sent to eat.
 *
 * `includedTypes: ['restaurant']` is not the filter it looks like: Google tags
 * anything with a dining room, so the first live ingest returned a members'
 * club as the single highest-scoring result, plus two five-star hotels and a
 * Marks & Spencer food hall. `primaryType` is the field that discriminates —
 * a hotel with a famous restaurant inside it is still primarily a hotel.
 *
 * Excluding rather than accept-listing is deliberate. Google keeps extending
 * its cuisine vocabulary, and an accept-list would silently drop each new type
 * as it appeared; an exclusion list lets unknown types through by default,
 * which is the right way to be wrong here.
 */
const NOT_EATING_OUT = new Set([
  'hotel', 'lodging', 'resort_hotel', 'extended_stay_hotel', 'bed_and_breakfast',
  'motel', 'guest_house', 'inn', 'hostel', 'campground',
  'supermarket', 'grocery_store', 'convenience_store', 'department_store',
  'shopping_mall', 'discount_store', 'warehouse_store', 'liquor_store',
  'gas_station', 'movie_theater', 'night_club', 'casino', 'stadium', 'arena',
  'bowling_alley', 'amusement_park', 'museum', 'aquarium', 'zoo', 'park',
  'tourist_attraction', 'hospital', 'school', 'university', 'corporate_office',
  'gym', 'fitness_center', 'spa', 'banquet_hall', 'event_venue', 'wedding_venue',
  'community_center', 'funeral_home', 'airport', 'train_station', 'subway_station',
  'bus_station', 'transit_station', 'golf_course', 'country_club',
])

export function isEatingOut(p: { primaryType?: string; types?: string[] }): boolean {
  // Not every place has a primaryType — the Union Jack Club, a members' club
  // with rooms near Waterloo, comes back without one and outscored every
  // restaurant in London on the first filtered ingest. Google orders `types`
  // by significance, so the first entry is the same judgement by another name;
  // that club leads with `hotel,lodging`.
  const primary = p.primaryType ?? p.types?.[0]

  // Still nothing to go on: the place matched `includedTypes: ['restaurant']`,
  // so keep it rather than discard a real restaurant over an absent field.
  if (!primary) return true
  return !NOT_EATING_OUT.has(primary)
}

/** Google's coarse type vocabulary mapped onto our cuisine list. */
const TYPE_TO_CUISINE: Record<string, Cuisine> = {
  italian_restaurant: 'italian',
  japanese_restaurant: 'japanese',
  ramen_restaurant: 'japanese',
  sushi_restaurant: 'japanese',
  mexican_restaurant: 'mexican',
  thai_restaurant: 'thai',
  indian_restaurant: 'indian',
  chinese_restaurant: 'chinese',
  korean_restaurant: 'korean',
  french_restaurant: 'french',
  spanish_restaurant: 'spanish',
  greek_restaurant: 'greek',
  vietnamese_restaurant: 'vietnamese',
  middle_eastern_restaurant: 'middle_eastern',
  lebanese_restaurant: 'middle_eastern',
  turkish_restaurant: 'turkish',
  african_restaurant: 'african',
  american_restaurant: 'american',
  hamburger_restaurant: 'american',
  mediterranean_restaurant: 'mediterranean',
  portuguese_restaurant: 'portuguese',
  brazilian_restaurant: 'peruvian',
}

const PRICE_MAP: Record<string, PriceLevel> = {
  PRICE_LEVEL_INEXPENSIVE: 1,
  PRICE_LEVEL_MODERATE: 2,
  PRICE_LEVEL_EXPENSIVE: 3,
  PRICE_LEVEL_VERY_EXPENSIVE: 4,
}

interface GooglePlace {
  id: string
  displayName?: { text: string }
  formattedAddress?: string
  location?: { latitude: number; longitude: number }
  rating?: number
  userRatingCount?: number
  priceLevel?: string
  types?: string[]
  /** Google's single best category for the place — see `isEatingOut`. */
  primaryType?: string
  nationalPhoneNumber?: string
  websiteUri?: string
  regularOpeningHours?: {
    periods?: {
      open?: { day: number; hour: number; minute: number }
      close?: { day: number; hour: number; minute: number }
    }[]
  }
  reviews?: {
    rating?: number
    text?: { text?: string }
    publishTime?: string
  }[]
  photos?: { name: string }[]
  outdoorSeating?: boolean
  servesVegetarianFood?: boolean
  goodForGroups?: boolean
  reservable?: boolean
  servesDinner?: boolean
}

/** Google's boolean attributes mapped onto our vibe vocabulary. */
function toVibes(p: GooglePlace): Vibe[] {
  const vibes: Vibe[] = []
  if (p.outdoorSeating) vibes.push('outdoor_seating')
  if (p.servesVegetarianFood) vibes.push('vegetarian_friendly')
  if (p.goodForGroups) vibes.push('groups')
  // A place that takes bookings and serves dinner is date-night viable;
  // one that does neither reads as a walk-in quick bite.
  if (p.reservable && p.servesDinner) vibes.push('date_night')
  if (p.reservable === false) vibes.push('casual')
  return vibes
}

function toOpeningHours(p: GooglePlace): OpeningHours | null {
  const periods = p.regularOpeningHours?.periods
  if (!periods?.length) return null
  return {
    periods: periods
      .filter((x) => x.open)
      .map((x) => ({
        day: x.open!.day,
        open: x.open!.hour * 60 + x.open!.minute,
        close: x.close ? x.close.hour * 60 + x.close.minute : 23 * 60 + 59,
      })),
  }
}

/**
 * Google gives a lifetime average and a handful of recent reviews but no
 * velocity or trend. We derive both from the review sample: it is a small
 * sample, so the scorer treats momentum as a low-weight signal (10%) rather
 * than trusting it.
 */
function deriveTrend(reviews: GooglePlace['reviews'], lifetimeRating: number) {
  if (!reviews?.length) return { velocity: 0, trend: 0 }
  const now = Date.now()
  const recent = reviews.filter(
    (r) => r.publishTime && now - Date.parse(r.publishTime) < 180 * 86_400_000,
  )
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
  const recentMean = mean(recent.map((r) => r.rating ?? 0).filter(Boolean))
  return {
    velocity: recent.length,
    trend: recentMean ? +(recentMean - lifetimeRating).toFixed(2) : 0,
  }
}

function toSourceRestaurant(p: GooglePlace): SourceRestaurant | null {
  if (!p.location || !p.displayName?.text) return null

  const rating = p.rating ?? 0
  const { velocity, trend } = deriveTrend(p.reviews, rating)

  const signals: GoogleSignals = {
    placeId: p.id,
    rating,
    reviewCount: p.userRatingCount ?? 0,
    priceLevel: p.priceLevel ? PRICE_MAP[p.priceLevel] ?? null : null,
    reviewVelocity: velocity,
    ratingTrend: trend,
    recentReviews: (p.reviews ?? []).map((r) => ({
      text: r.text?.text ?? '',
      rating: r.rating ?? 0,
      createdAt: r.publishTime ?? new Date().toISOString(),
    })),
    openingHours: toOpeningHours(p),
    photoUrl: p.photos?.[0]
      ? `${PLACES_BASE}/${p.photos[0].name}/media?maxHeightPx=800&key=${config.google.apiKey()}`
      : null,
  }

  const cuisines = (p.types ?? [])
    .map((t) => TYPE_TO_CUISINE[t])
    .filter((c): c is Cuisine => Boolean(c))


  return {
    source: 'google',
    sourceId: p.id,
    provenance: 'live',
    name: p.displayName.text,
    lat: p.location.latitude,
    lng: p.location.longitude,
    address: p.formattedAddress ?? null,
    phone: p.nationalPhoneNumber ?? null,
    website: p.websiteUri ?? null,
    googlePlaceId: p.id,
    cuisines,
    priceLevel: signals.priceLevel,
    vibes: toVibes(p),
    // Google does not publish an opening date; the oldest review is the
    // closest available proxy and is only a lower bound.
    neighbourhoodHint: null,
    openedAt:
      p.reviews?.length
        ? p.reviews
            .map((r) => r.publishTime)
            .filter((d): d is string => Boolean(d))
            .sort()[0]?.slice(0, 10) ?? null
        : null,
    signals: { google: signals },
    raw: p,
  }
}

export const googleSource: RestaurantSourceAdapter = {
  name: 'google',

  isLive: () => config.google.isLive(),

  async search(
    area: GeoArea,
    _filters: SearchFilters,
    options: SourceSearchOptions = {},
  ): Promise<SourceRestaurant[]> {
    if (!config.google.isLive()) return mockSearch(area)

    const budget = options.budget ?? new RequestBudget(Infinity, 'google-discovery')
    const radius = Number.isFinite(area.radiusMeters)
      ? Math.min(area.radiusMeters, 50_000)
      : 50_000

    // One call per tile. Nearby Search caps at 20 results with no pagination,
    // so a single wide call would return 20 restaurants for the whole city.
    const tiles = tileArea(area, radius, TILE_RADIUS_M)
    const byPlaceId = new Map<string, SourceRestaurant>()

    for (const tile of tiles) {
      // Tiles are ordered nearest-first, so stopping early still gives good
      // coverage of the middle of the area rather than a random slice.
      if (!budget.canAfford()) break

      const key = `google:nearby:${tile.lat.toFixed(4)},${tile.lng.toFixed(4)}:${TILE_RADIUS_M}`

      let places: GooglePlace[]
      try {
        places = await pricedFetch({ key, budget }, async () => {
          const res = await fetch(`${PLACES_BASE}/places:searchNearby`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Goog-Api-Key': config.google.apiKey()!,
              'X-Goog-FieldMask': DISCOVERY_FIELD_MASK,
            },
            body: JSON.stringify({
              includedTypes: ['restaurant'],
              maxResultCount: 20,
              locationRestriction: {
                circle: {
                  center: { latitude: tile.lat, longitude: tile.lng },
                  radius: TILE_RADIUS_M,
                },
              },
            }),
          })
          if (!res.ok) {
            throw new Error(
              `Google Places search failed: ${res.status} ${await res.text()}`,
            )
          }
          return ((await res.json()) as { places?: GooglePlace[] }).places ?? []
        })
      } catch (error) {
        if (error instanceof BudgetExceededError) break
        throw error
      }

      // Tiles overlap deliberately, so the same place appears repeatedly.
      for (const place of places) {
        if (byPlaceId.has(place.id)) continue
        if (!isEatingOut(place)) continue
        const converted = toSourceRestaurant(place)
        if (!converted) continue

        // Tiles deliberately over-cover — a tile is kept when its circle
        // merely intersects the requested area, and it then searches its own
        // full radius outward. A 1.2km request therefore reaches about 2.6km,
        // which is right for coverage and wrong for results: it was pulling
        // Waterloo into a search centred on Soho. Clip to what was asked for.
        if (
          Number.isFinite(area.radiusMeters) &&
          haversine(area, { lat: converted.lat, lng: converted.lng }) > area.radiusMeters
        ) {
          continue
        }

        byPlaceId.set(place.id, converted)
      }
    }

    return [...byPlaceId.values()]
  },

  /**
   * Buys the expensive fields — reviews, hours, photos, attributes — for one
   * restaurant. Called only for shortlisted candidates, which is what keeps
   * the top-tier SKU off the hundreds of discovery calls.
   */
  async enrich(
    restaurant: Restaurant,
    options: SourceSearchOptions = {},
  ): Promise<SourceSignals | null> {
    if (!config.google.isLive()) {
      return restaurant.signals.google ? { google: restaurant.signals.google } : null
    }
    if (!restaurant.googlePlaceId) return null

    const budget = options.budget ?? new RequestBudget(Infinity, 'google-details')
    const key = `google:details:${restaurant.googlePlaceId}`

    try {
      const place = await pricedFetch({ key, budget }, async () => {
        const res = await fetch(`${PLACES_BASE}/places/${restaurant.googlePlaceId}`, {
          headers: {
            'X-Goog-Api-Key': config.google.apiKey()!,
            'X-Goog-FieldMask': DETAIL_FIELD_MASK,
          },
        })
        if (!res.ok) return null
        return (await res.json()) as GooglePlace
      })

      if (!place) return null
      const converted = toSourceRestaurant({ ...place, id: restaurant.googlePlaceId })
      return converted?.signals ?? null
    } catch (error) {
      if (error instanceof BudgetExceededError) return null
      throw error
    }
  },
}

// ---------------------------------------------------------------------------
// Mock
// ---------------------------------------------------------------------------

function mockSearch(area: GeoArea): Promise<SourceRestaurant[]> {
  // Google has near-total coverage, so the mock returns everything in range.
  return Promise.resolve(
    entriesNear(area).map(({ entry, id, lat, lng }) => {
      const signals = googleFor(entry)
      return {
        source: 'google' as const,
        sourceId: signals.placeId!,
        provenance: 'mock' as const,
        name: entry.name,
        lat,
        lng,
        address: null,
        phone: null,
        website: null,
        googlePlaceId: signals.placeId,
        cuisines: entry.cuisines,
        priceLevel: entry.price,
        vibes: entry.vibes,
        openedAt: entry.opened ? `${entry.opened}-01-01` : null,
        neighbourhoodHint: entry.nb,
        signals: { google: signals },
        raw: { mock: true, seed: entry.name },
      }
    }),
  )
}
