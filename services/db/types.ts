import type {
  ChainTier,
  GeoPoint,
  Neighbourhood,
  Provenance,
  Restaurant,
  RestaurantIntelligence,
  SearchFilters,
  SourceName,
} from '../restaurants/types'
import type { ScoreBreakdown } from '../scoring/types'

export interface StoredSource {
  restaurantId: string
  source: SourceName
  sourceId: string
  provenance: Provenance
  signals: unknown
  raw: unknown
  fetchedAt: string
}

/** A restaurant plus everything the engine has computed about it. */
export interface ScoredRestaurant {
  restaurant: Restaurant
  intelligence: RestaurantIntelligence
  score: ScoreBreakdown
  /** Metres from the search origin. Only set by radius queries. */
  distanceMeters?: number
}

export type FeedbackPhase = 'reaction' | 'visit'
export type FeedbackAction =
  | 'love' | 'like' | 'dislike' | 'never'
  | 'amazing' | 'good' | 'average' | 'terrible'

export interface FeedbackRecord {
  userId: string
  restaurantId: string
  phase: FeedbackPhase
  action: FeedbackAction
  createdAt: string
}

export interface SpinRecord {
  id?: number
  userId: string
  mode: 'roulette' | 'surprise'
  filters: SearchFilters
  originLat: number
  originLng: number
  candidateCount: number
  poolThreshold: number
  selectedRestaurant: string | null
  selectionReason: string
  createdAt?: string
}

export interface AdminOverride {
  restaurantId: string
  field: string
  value: unknown
  note: string | null
}

/**
 * Storage contract. The SQLite implementation is the default (zero setup);
 * a Postgres/PostGIS implementation slots in behind the same interface.
 *
 * Async throughout even though SQLite is synchronous, so swapping drivers
 * never ripples into callers.
 */
export interface Store {
  init(): Promise<void>

  // Geography
  upsertNeighbourhoods(items: Neighbourhood[]): Promise<void>
  listNeighbourhoods(): Promise<Neighbourhood[]>
  findNeighbourhood(query: string): Promise<Neighbourhood | null>

  // Restaurants
  upsertRestaurant(r: Restaurant): Promise<void>
  getRestaurant(id: string): Promise<Restaurant | null>
  countRestaurants(): Promise<number>
  /** Bounding-box prefilter then exact distance; ordered nearest first. */
  findWithinRadius(centre: GeoPoint, radiusMeters: number): Promise<Restaurant[]>

  // Source payloads
  putSource(s: StoredSource): Promise<void>
  getSources(restaurantId: string): Promise<StoredSource[]>

  // Derived data
  putIntelligence(restaurantId: string, i: RestaurantIntelligence): Promise<void>
  getIntelligence(restaurantId: string): Promise<RestaurantIntelligence | null>
  putScore(restaurantId: string, s: ScoreBreakdown): Promise<void>
  getScore(restaurantId: string, weightsVersion: string): Promise<ScoreBreakdown | null>

  /** The hot path: everything the roulette needs for one geographic query. */
  loadScoredWithinRadius(
    centre: GeoPoint,
    radiusMeters: number,
    weightsVersion: string,
  ): Promise<ScoredRestaurant[]>

  /** Admin listing, highest score first. */
  listScored(weightsVersion: string, limit: number): Promise<ScoredRestaurant[]>

  // Users + learning
  ensureUser(id: string): Promise<void>
  addFeedback(f: Omit<FeedbackRecord, 'createdAt'>): Promise<void>
  listFeedback(userId: string): Promise<FeedbackRecord[]>
  getTasteGraph(userId: string): Promise<unknown | null>
  putTasteGraph(userId: string, graph: unknown): Promise<void>
  recordSpin(s: SpinRecord): Promise<number>
  recentSpins(userId: string, limit: number): Promise<SpinRecord[]>

  // Overrides
  putOverride(o: AdminOverride): Promise<void>
  listOverrides(restaurantId?: string): Promise<AdminOverride[]>
}

export type { ChainTier }
