import { boundingBox, haversine } from '../geo'
import type {
  GeoPoint,
  Neighbourhood,
  Restaurant,
  RestaurantIntelligence,
  SourceSignals,
} from '../restaurants/types'
import type { ScoreBreakdown } from '../scoring/types'
import type {
  AdminOverride,
  FeedbackRecord,
  ScoredRestaurant,
  SpinRecord,
  Store,
  StoredSource,
} from './types'

/**
 * In-memory store, hydrated from a prebuilt corpus snapshot.
 *
 * This exists for one specific deployment shape: a read-mostly instance on a
 * platform with no writable disk and no database — Vercel's default. Ingestion
 * is far too slow to run inside a request, and SQLite needs a filesystem, so
 * without this the only way to deploy is to provision Postgres first.
 *
 * The snapshot is generated offline by `npm run snapshot` and committed, so a
 * cold start is a JSON parse rather than a pipeline run.
 *
 * What you give up, and it matters: **writes live only in this instance's
 * memory**. Feedback, spins and the taste graph vanish when the instance
 * recycles, and two concurrent instances do not see each other's writes. That
 * is acceptable for a demo or a preview URL and wrong for anything real —
 * which is why `STORE_DRIVER=postgres` remains the supported production path,
 * and why the taste graph is disclosed as session-local in the UI.
 */

export interface CorpusSnapshot {
  /** Bumped when the shape changes, so a stale snapshot fails loudly. */
  version: 1
  generatedAt: string
  weightsVersion: string
  neighbourhoods: Neighbourhood[]
  restaurants: Restaurant[]
  intelligence: { restaurantId: string; intelligence: RestaurantIntelligence }[]
  scores: { restaurantId: string; score: ScoreBreakdown }[]
  sources: StoredSource[]
}

const scoreKey = (restaurantId: string, weightsVersion: string) =>
  `${restaurantId}::${weightsVersion}`

export class MemoryStore implements Store {
  private neighbourhoods = new Map<string, Neighbourhood>()
  private restaurants = new Map<string, Restaurant>()
  private sources = new Map<string, StoredSource[]>()
  private intelligence = new Map<string, RestaurantIntelligence>()
  private scores = new Map<string, ScoreBreakdown>()

  private users = new Set<string>()
  private feedback: FeedbackRecord[] = []
  private tasteGraphs = new Map<string, unknown>()
  private spins: SpinRecord[] = []
  private nextSpinId = 1
  private overrides = new Map<string, AdminOverride>()

  constructor(private snapshot: CorpusSnapshot | null = null) {}

  async init(): Promise<void> {
    if (!this.snapshot) return

    if (this.snapshot.version !== 1) {
      throw new Error(
        `Corpus snapshot is version ${this.snapshot.version}, this build expects 1. ` +
          'Regenerate it with `npm run snapshot`.',
      )
    }

    for (const n of this.snapshot.neighbourhoods) this.neighbourhoods.set(n.id, n)
    for (const r of this.snapshot.restaurants) this.restaurants.set(r.id, r)
    for (const s of this.snapshot.sources) {
      const list = this.sources.get(s.restaurantId) ?? []
      list.push(s)
      this.sources.set(s.restaurantId, list)
    }
    for (const { restaurantId, intelligence } of this.snapshot.intelligence) {
      this.intelligence.set(restaurantId, intelligence)
    }
    for (const { restaurantId, score } of this.snapshot.scores) {
      this.scores.set(scoreKey(restaurantId, score.weightsVersion), score)
    }

    // The snapshot is only needed to fill the maps; holding the parsed JSON
    // after that doubles the corpus's memory footprint for nothing.
    this.snapshot = null
  }

  // -- geography ------------------------------------------------------------

  async upsertNeighbourhoods(items: Neighbourhood[]): Promise<void> {
    for (const n of items) this.neighbourhoods.set(n.id, n)
  }

  async listNeighbourhoods(): Promise<Neighbourhood[]> {
    return [...this.neighbourhoods.values()]
  }

  /** Same resolution order as the SQL stores: exact id, name, alias, then prefix. */
  async findNeighbourhood(query: string): Promise<Neighbourhood | null> {
    const q = query.trim().toLowerCase()
    if (!q) return null
    const items = [...this.neighbourhoods.values()]

    return (
      items.find((n) => n.id === q) ??
      items.find((n) => n.name.toLowerCase() === q) ??
      items.find((n) => n.aliases.some((a) => a.toLowerCase() === q)) ??
      items.find((n) => n.name.toLowerCase().startsWith(q)) ??
      items.find((n) => n.aliases.some((a) => a.toLowerCase().startsWith(q))) ??
      null
    )
  }

  // -- restaurants ----------------------------------------------------------

  async upsertRestaurant(r: Restaurant): Promise<void> {
    // Signals are stripped from the stored row and fanned out into the source
    // records, exactly as the SQL stores do — `hydrate` rebuilds them on read.
    // Keeping a second copy on the restaurant is how the two would drift.
    const { signals, ...row } = r
    this.restaurants.set(r.id, row as Restaurant)

    if (signals) {
      for (const [source, payload] of Object.entries(signals)) {
        if (!payload) continue
        await this.putSource({
          restaurantId: r.id,
          source: source as StoredSource['source'],
          sourceId: `${source}:${r.id}`,
          provenance: r.provenance,
          signals: payload,
          raw: null,
          fetchedAt: new Date().toISOString(),
        })
      }
    }
  }

  async getRestaurant(id: string): Promise<Restaurant | null> {
    const r = this.restaurants.get(id)
    return r ? this.hydrate(r) : null
  }

  async countRestaurants(): Promise<number> {
    return this.restaurants.size
  }

  async findWithinRadius(centre: GeoPoint, radiusMeters: number): Promise<Restaurant[]> {
    return this.selectWithinRadius(centre, radiusMeters).map(({ restaurant }) =>
      this.hydrate(restaurant),
    )
  }

  /**
   * Bounding-box prefilter then exact haversine, mirroring the SQL stores so
   * all three drivers agree on which restaurants are "within" a radius.
   */
  private selectWithinRadius(
    centre: GeoPoint,
    radiusMeters: number,
  ): { restaurant: Restaurant; distance: number }[] {
    const all = [...this.restaurants.values()]

    const box = Number.isFinite(radiusMeters) ? boundingBox(centre, radiusMeters) : null
    const candidates = box
      ? all.filter(
          (r) =>
            r.lat >= box.minLat &&
            r.lat <= box.maxLat &&
            r.lng >= box.minLng &&
            r.lng <= box.maxLng,
        )
      : all

    return candidates
      .map((restaurant) => ({
        restaurant,
        distance: haversine(centre, { lat: restaurant.lat, lng: restaurant.lng }),
      }))
      .filter((r) => !Number.isFinite(radiusMeters) || r.distance <= radiusMeters)
      .sort((a, b) => a.distance - b.distance)
  }

  /** Rebuilds `signals` from the stored source rows, as the SQL stores do. */
  private hydrate(r: Restaurant): Restaurant {
    const signals: SourceSignals = {}
    for (const s of this.sources.get(r.id) ?? []) {
      ;(signals as Record<string, unknown>)[s.source] = s.signals
    }
    return { ...r, signals }
  }

  // -- source payloads ------------------------------------------------------

  async putSource(s: StoredSource): Promise<void> {
    const list = this.sources.get(s.restaurantId) ?? []
    const i = list.findIndex((x) => x.source === s.source && x.sourceId === s.sourceId)
    if (i >= 0) list[i] = s
    else list.push(s)
    this.sources.set(s.restaurantId, list)
  }

  async getSources(restaurantId: string): Promise<StoredSource[]> {
    return this.sources.get(restaurantId) ?? []
  }

  // -- derived data ---------------------------------------------------------

  async putIntelligence(restaurantId: string, i: RestaurantIntelligence): Promise<void> {
    this.intelligence.set(restaurantId, i)
  }

  async getIntelligence(restaurantId: string): Promise<RestaurantIntelligence | null> {
    return this.intelligence.get(restaurantId) ?? null
  }

  async putScore(restaurantId: string, s: ScoreBreakdown): Promise<void> {
    this.scores.set(scoreKey(restaurantId, s.weightsVersion), s)
  }

  async getScore(restaurantId: string, weightsVersion: string): Promise<ScoreBreakdown | null> {
    return this.scores.get(scoreKey(restaurantId, weightsVersion)) ?? null
  }

  async loadScoredWithinRadius(
    centre: GeoPoint,
    radiusMeters: number,
    weightsVersion: string,
  ): Promise<ScoredRestaurant[]> {
    const out: ScoredRestaurant[] = []

    for (const { restaurant, distance } of this.selectWithinRadius(centre, radiusMeters)) {
      const score = this.scores.get(scoreKey(restaurant.id, weightsVersion))
      const intelligence = this.intelligence.get(restaurant.id)
      // Unscored restaurants are not yet eligible — omitting beats guessing.
      if (!score || !intelligence) continue
      out.push({
        restaurant: this.hydrate(restaurant),
        intelligence,
        score,
        distanceMeters: distance,
      })
    }
    return out
  }

  async listScored(weightsVersion: string, limit: number): Promise<ScoredRestaurant[]> {
    const out: ScoredRestaurant[] = []

    for (const restaurant of this.restaurants.values()) {
      const score = this.scores.get(scoreKey(restaurant.id, weightsVersion))
      const intelligence = this.intelligence.get(restaurant.id)
      if (!score || !intelligence) continue
      out.push({ restaurant: this.hydrate(restaurant), intelligence, score })
    }

    return out
      .sort((a, b) => b.score.rouletteScore - a.score.rouletteScore)
      .slice(0, limit)
  }

  // -- users + learning -----------------------------------------------------

  async ensureUser(id: string): Promise<void> {
    this.users.add(id)
  }

  async addFeedback(f: Omit<FeedbackRecord, 'createdAt'>): Promise<void> {
    this.feedback.push({ ...f, createdAt: new Date().toISOString() })
  }

  async listFeedback(userId: string): Promise<FeedbackRecord[]> {
    return this.feedback
      .filter((f) => f.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  async getTasteGraph(userId: string): Promise<unknown | null> {
    return this.tasteGraphs.get(userId) ?? null
  }

  async putTasteGraph(userId: string, graph: unknown): Promise<void> {
    this.tasteGraphs.set(userId, graph)
  }

  async recordSpin(s: SpinRecord): Promise<number> {
    const id = this.nextSpinId++
    this.spins.push({ ...s, id, createdAt: new Date().toISOString() })
    return id
  }

  async recentSpins(userId: string, limit: number): Promise<SpinRecord[]> {
    return this.spins
      .filter((s) => s.userId === userId)
      .sort((a, b) => (b.id ?? 0) - (a.id ?? 0))
      .slice(0, limit)
  }

  // -- overrides ------------------------------------------------------------

  async putOverride(o: AdminOverride): Promise<void> {
    this.overrides.set(`${o.restaurantId}::${o.field}`, o)
  }

  async listOverrides(restaurantId?: string): Promise<AdminOverride[]> {
    const all = [...this.overrides.values()]
    return restaurantId ? all.filter((o) => o.restaurantId === restaurantId) : all
  }
}
