/**
 * Shared normalized restaurant schema.
 *
 * Every source adapter (google, yelp, reddit, editorial) converts its own
 * payload into these shapes. Nothing downstream of an adapter should ever
 * know which API the data came from — only the `provenance` stamp survives,
 * so the UI can be honest about what is live and what is demo data.
 */

export type SourceName = 'google' | 'yelp' | 'reddit' | 'editorial'

/** Whether a value came from a live API call or from the bundled demo corpus. */
export type Provenance = 'live' | 'mock'

/**
 * Chain tiers, ordered from most to least independent. The scoring engine
 * penalises the bottom of this list heavily — see scoring/weights.ts.
 */
export type ChainTier =
  | 'independent'
  | 'small_local_group'
  | 'regional_chain'
  | 'national_chain'
  | 'global_chain'

export const CHAIN_TIERS: ChainTier[] = [
  'independent',
  'small_local_group',
  'regional_chain',
  'national_chain',
  'global_chain',
]

/** Default eligibility, per the product brief. Regional is the "maybe" band. */
export const DEFAULT_CHAIN_ELIGIBILITY: Record<ChainTier, boolean> = {
  independent: true,
  small_local_group: true,
  regional_chain: false,
  national_chain: false,
  global_chain: false,
}

export type PriceLevel = 1 | 2 | 3 | 4

export type Cuisine =
  | 'italian' | 'japanese' | 'mexican' | 'thai' | 'indian' | 'chinese'
  | 'korean' | 'french' | 'spanish' | 'greek' | 'vietnamese'
  | 'middle_eastern' | 'african' | 'british' | 'american'
  | 'mediterranean' | 'caribbean' | 'turkish' | 'portuguese' | 'peruvian'

export const CUISINES: { id: Cuisine; label: string }[] = [
  { id: 'italian', label: 'Italian' },
  { id: 'japanese', label: 'Japanese' },
  { id: 'mexican', label: 'Mexican' },
  { id: 'thai', label: 'Thai' },
  { id: 'indian', label: 'Indian' },
  { id: 'chinese', label: 'Chinese' },
  { id: 'korean', label: 'Korean' },
  { id: 'french', label: 'French' },
  { id: 'spanish', label: 'Spanish' },
  { id: 'greek', label: 'Greek' },
  { id: 'vietnamese', label: 'Vietnamese' },
  { id: 'middle_eastern', label: 'Middle Eastern' },
  { id: 'african', label: 'African' },
  { id: 'british', label: 'British' },
  { id: 'american', label: 'American' },
  { id: 'mediterranean', label: 'Mediterranean' },
  { id: 'caribbean', label: 'Caribbean' },
  { id: 'turkish', label: 'Turkish' },
  { id: 'portuguese', label: 'Portuguese' },
  { id: 'peruvian', label: 'Peruvian' },
]

export type Vibe =
  | 'date_night' | 'casual' | 'quick_bite' | 'groups'
  | 'outdoor_seating' | 'unusual' | 'vegetarian_friendly' | 'vegan_friendly'

export interface GeoPoint {
  lat: number
  lng: number
}

export interface Neighbourhood {
  id: string
  name: string
  city: string
  lat: number
  lng: number
  /**
   * Rough extent of the area. Assignment picks the *smallest* neighbourhood
   * containing a point, which is what makes dense central London work —
   * Chinatown sits inside Soho's radius, so nearest-centre gets it wrong.
   */
  radiusMeters: number
  /**
   * 0–1 tourist density. High review volume in a tourist-dense area carries
   * much less signal than the same volume in a residential one, so this feeds
   * the tourist-trap safeguard rather than the score directly.
   */
  touristIndex: number
  /** Alternate spellings accepted by location search. */
  aliases: string[]
}

export interface GeoArea extends GeoPoint {
  /** Search radius in metres. `Infinity` means "anywhere". */
  radiusMeters: number
}

/** Weekly opening hours; index 0 = Sunday, matching Date#getDay. */
export interface OpeningHours {
  /** Minutes from midnight. Ranges crossing midnight have close < open. */
  periods: { day: number; open: number; close: number }[]
}

// ---------------------------------------------------------------------------
// Per-source signal shapes
// ---------------------------------------------------------------------------

export interface ReviewSnippet {
  text: string
  rating: number
  /** ISO date. */
  createdAt: string
}

export interface GoogleSignals {
  placeId: string | null
  rating: number
  reviewCount: number
  priceLevel: PriceLevel | null
  /** Reviews per month over the trailing year — the momentum input. */
  reviewVelocity: number
  /**
   * Mean rating of the trailing 6 months minus the lifetime mean.
   * Negative means the place is sliding.
   */
  ratingTrend: number
  recentReviews: ReviewSnippet[]
  openingHours: OpeningHours | null
  photoUrl: string | null
}

export interface YelpSignals {
  businessId: string | null
  rating: number
  reviewCount: number
  priceLevel: PriceLevel | null
  /** Yelp's own category aliases, already mapped onto our cuisine vocabulary. */
  categories: Cuisine[]
  /** Mean rating of reviews in the trailing 6 months. */
  recentRating: number
  recentReviews: ReviewSnippet[]
}

/** A single organic mention of the restaurant in a Reddit discussion. */
export interface RedditMention {
  subreddit: string
  /** The title of the thread the mention sits in. */
  threadTitle: string
  excerpt: string
  score: number
  createdAt: string
  /**
   * True when the mention answers someone else's question ("best tacos in
   * London?") rather than announcing or promoting the restaurant. Organic
   * mentions are weighted far more heavily.
   */
  organic: boolean
  sentiment: number
  /** Commenter explicitly frames the place as underrated / a hidden gem. */
  callsUnderrated: boolean
  /** Commenter explicitly frames the place as overrated / touristy. */
  callsOverrated: boolean
  /** Dishes named in the mention. */
  dishes: string[]
  /**
   * Link back to the comment or submission on Reddit, so a quote we show can
   * be read in its original context. `null` for the demo corpus: a mock
   * mention has no real thread behind it, and inventing a plausible reddit.com
   * URL would present fabricated content as a real post.
   */
  permalink: string | null
}

export interface RedditSignals {
  mentions: RedditMention[]
  /** Distinct authors recommending — guards against one loud fan. */
  distinctRecommenders: number
}

export type EditorialSource =
  | 'michelin_star' | 'michelin_bib' | 'michelin_selected'
  | 'timeout' | 'eater' | 'infatuation' | 'guardian' | 'standard'
  | 'local_blog' | 'award'

export interface EditorialMention {
  source: EditorialSource
  title: string
  url: string | null
  year: number
  sentiment: number
}

export interface EditorialSignals {
  mentions: EditorialMention[]
}

export interface SourceSignals {
  google?: GoogleSignals
  yelp?: YelpSignals
  reddit?: RedditSignals
  editorial?: EditorialSignals
}

// ---------------------------------------------------------------------------
// Canonical entity
// ---------------------------------------------------------------------------

/**
 * A restaurant as a single source sees it, before entity resolution merges
 * duplicates across sources into a canonical `Restaurant`.
 */
export interface SourceRestaurant {
  source: SourceName
  sourceId: string
  provenance: Provenance
  name: string
  lat: number
  lng: number
  address: string | null
  phone: string | null
  website: string | null
  googlePlaceId: string | null
  cuisines: Cuisine[]
  priceLevel: PriceLevel | null
  /**
   * Google Places exposes these as boolean attributes (outdoorSeating,
   * servesVegetarianFood, goodForGroups…), so they are genuine source data
   * rather than something we infer downstream.
   */
  vibes: Vibe[]
  /**
   * ISO date the restaurant opened, where a source knows it. No platform
   * publishes this directly — it comes from editorial data or is inferred
   * from the oldest review — so it is frequently null.
   */
  openedAt: string | null
  /**
   * Neighbourhood id, when the source actually knows it. Curated data does;
   * Google does not. A known value always beats geometric assignment — the
   * demo corpus records which area each restaurant is really in, and throwing
   * that away to re-derive it from a jittered coordinate loses information.
   */
  neighbourhoodHint: string | null
  signals: SourceSignals
  raw: unknown
}

export interface Restaurant {
  id: string
  name: string
  lat: number
  lng: number
  address: string | null
  phone: string | null
  website: string | null
  googlePlaceId: string | null
  neighbourhood: string
  cuisines: Cuisine[]
  priceLevel: PriceLevel
  vibes: Vibe[]
  chainTier: ChainTier
  /** 0–1 confidence that this is a chain of any kind. */
  chainProbability: number
  /** ISO date the restaurant opened, when known. Drives new-place protection. */
  openedAt: string | null
  photoUrl: string | null
  menuUrl: string | null
  openingHours: OpeningHours | null
  signals: SourceSignals
  /** The strongest provenance across contributing sources. */
  provenance: Provenance
}

// ---------------------------------------------------------------------------
// Review intelligence
// ---------------------------------------------------------------------------

/** A recurring theme surfaced across many reviews, not a single opinion. */
export interface Theme {
  label: string
  /** How many independent reviews/mentions support it. */
  support: number
  sentiment: number
  /** Named dish, if this theme is about a specific thing to order. */
  dish: string | null
}

/**
 * Structured attributes derived from review text. Every field is 0–100 except
 * the two risk fields, which are 0–1 probabilities.
 */
export interface RestaurantIntelligence {
  foodQualityScore: number
  authenticityScore: number
  localLoveScore: number
  valueScore: number
  serviceScore: number
  consistencyScore: number
  touristTrapRisk: number
  chainProbability: number
  hypeVsQualityScore: number
  hiddenGemScore: number
  redditSentimentScore: number
  editorialScore: number
  positiveThemes: Theme[]
  negativeThemes: Theme[]
  /** One or two sentences on what people consistently say. */
  summary: string
  /** Which analyzer produced this — 'llm' or 'heuristic'. */
  analyzer: 'llm' | 'heuristic'
}

// ---------------------------------------------------------------------------
// Search + selection
// ---------------------------------------------------------------------------

export interface SearchFilters {
  cuisines: Cuisine[]
  /** Empty means any price level. */
  priceLevels: PriceLevel[]
  openNow: boolean
  vibes: Vibe[]
  hiddenGemsOnly: boolean
  /** Advanced setting — which chain tiers are eligible. */
  chainEligibility: Record<ChainTier, boolean>
  /** 0 = safe, 1 = wild. */
  adventure: number
}

export function defaultFilters(): SearchFilters {
  return {
    cuisines: [],
    priceLevels: [],
    openNow: false,
    vibes: [],
    hiddenGemsOnly: false,
    chainEligibility: { ...DEFAULT_CHAIN_ELIGIBILITY },
    adventure: 0.35,
  }
}

/**
 * Per-call options for source adapters.
 *
 * `budget` is threaded through so a paid source can stop cleanly when the
 * ingest's request ceiling is reached, rather than each adapter inventing its
 * own limit or none at all.
 */
export interface SourceSearchOptions {
  budget?: import('../http/budget').RequestBudget
}

export interface RestaurantSource_ {
  name: SourceName
  isLive(): boolean
  /** Cheap phase: find candidates. Must not request billable detail fields. */
  search(
    area: GeoArea,
    filters: SearchFilters,
    options?: SourceSearchOptions,
  ): Promise<SourceRestaurant[]>
  /** Expensive phase: buy full signals for one shortlisted restaurant. */
  enrich(
    restaurant: Restaurant,
    options?: SourceSearchOptions,
  ): Promise<SourceSignals | null>
}
export type { RestaurantSource_ as RestaurantSourceAdapter }
