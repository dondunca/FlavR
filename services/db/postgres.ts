import { Pool } from 'pg'
import { boundingBox } from '../geo'
import type {
  ChainTier,
  GeoPoint,
  Neighbourhood,
  OpeningHours,
  Provenance,
  Restaurant,
  RestaurantIntelligence,
  SourceSignals,
} from '../restaurants/types'
import type { ScoreBreakdown } from '../scoring/types'
import { normalizeName } from './normalize'
import type {
  AdminOverride,
  FeedbackRecord,
  ScoredRestaurant,
  SpinRecord,
  Store,
  StoredSource,
} from './types'

/**
 * Postgres store.
 *
 * Mirrors the SQLite store method for method against the schema in
 * supabase/migrations/0001_init.sql.
 *
 * PostGIS is optional. The radius query runs on any Postgres using a
 * bounding-box prefilter (indexed on lat/lng) plus an exact haversine in SQL;
 * if 0002_postgis.sql has been applied, `init()` detects the `geom` column and
 * switches to `ST_DWithin`, which is the same semantics with a real spatial
 * index behind it. Requiring PostGIS outright would rule out plain Postgres
 * hosts for no functional gain.
 */

/** Exact great-circle distance in metres, as a SQL expression. */
const HAVERSINE = `
  6371000 * 2 * asin(sqrt(
    power(sin(radians($LAT$ - lat) / 2), 2) +
    cos(radians(lat)) * cos(radians($LAT$)) *
    power(sin(radians($LNG$ - lng) / 2), 2)
  ))`

export class PostgresStore implements Store {
  private pool: Pool
  private hasPostgis = false

  constructor(databaseUrl: string) {
    if (!databaseUrl) {
      throw new Error('STORE_DRIVER=postgres requires DATABASE_URL to be set.')
    }
    this.pool = new Pool({
      connectionString: databaseUrl,
      // Serverless hosts open a connection per invocation; a small ceiling and
      // a short idle timeout keeps that from exhausting the database's slots.
      max: Number(process.env.PGPOOL_MAX ?? 5),
      idleTimeoutMillis: 10_000,
    })
  }

  private async query<T = Record<string, unknown>>(
    text: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    const result = await this.pool.query(text, params as never[])
    return result.rows as T[]
  }

  async init(): Promise<void> {
    // Detect the optional PostGIS column once, rather than per query.
    const rows = await this.query<{ exists: boolean }>(
      `select exists (
         select 1 from information_schema.columns
         where table_name = 'restaurants' and column_name = 'geom'
       ) as exists`,
    )
    this.hasPostgis = rows[0]?.exists === true
  }

  async close(): Promise<void> {
    await this.pool.end()
  }

  // -- geography ------------------------------------------------------------

  /**
   * One statement rather than a loop inside an explicit transaction.
   *
   * A multi-row upsert is atomic on its own, so the transaction bought nothing,
   * and it is a single round trip instead of one per neighbourhood. It also
   * keeps every statement flowing through `query()` — that single seam is what
   * makes the store testable against an in-process Postgres.
   */
  async upsertNeighbourhoods(items: Neighbourhood[]): Promise<void> {
    if (items.length === 0) return

    const COLUMNS = 8
    const values = items
      .map(
        (_, i) =>
          `(${Array.from({ length: COLUMNS }, (_, c) => `$${i * COLUMNS + c + 1}`).join(',')})`,
      )
      .join(',')

    const params = items.flatMap((n) => [
      n.id, n.name, n.city, n.lat, n.lng, n.radiusMeters, n.touristIndex, n.aliases,
    ])

    await this.query(
      `insert into neighbourhoods (id, name, city, lat, lng, radius_meters, tourist_index, aliases)
       values ${values}
       on conflict (id) do update set
         name = excluded.name, city = excluded.city, lat = excluded.lat,
         lng = excluded.lng, radius_meters = excluded.radius_meters,
         tourist_index = excluded.tourist_index, aliases = excluded.aliases`,
      params,
    )
  }

  async listNeighbourhoods(): Promise<Neighbourhood[]> {
    const rows = await this.query('select * from neighbourhoods order by name')
    return rows.map(toNeighbourhood)
  }

  async findNeighbourhood(query: string): Promise<Neighbourhood | null> {
    const q = query.trim().toLowerCase()
    if (!q) return null
    const items = (await this.query('select * from neighbourhoods')).map(toNeighbourhood)

    // Same precedence as SQLite: exact id, exact name, alias, then prefix — so
    // "Camden" resolves to Camden rather than a near-miss.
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
    await this.query(
      `insert into restaurants (
         id, name, normalized_name, lat, lng, address, phone, website,
         google_place_id, neighbourhood_id, cuisines, price_level, vibes,
         chain_tier, chain_probability, opened_at, photo_url, menu_url,
         opening_hours, provenance, updated_at
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20, now())
       on conflict (id) do update set
         name = excluded.name, normalized_name = excluded.normalized_name,
         lat = excluded.lat, lng = excluded.lng, address = excluded.address,
         phone = excluded.phone, website = excluded.website,
         google_place_id = excluded.google_place_id,
         neighbourhood_id = excluded.neighbourhood_id,
         cuisines = excluded.cuisines, price_level = excluded.price_level,
         vibes = excluded.vibes, chain_tier = excluded.chain_tier,
         chain_probability = excluded.chain_probability,
         opened_at = excluded.opened_at, photo_url = excluded.photo_url,
         menu_url = excluded.menu_url, opening_hours = excluded.opening_hours,
         provenance = excluded.provenance, updated_at = now()`,
      [
        r.id, r.name, normalizeName(r.name), r.lat, r.lng, r.address, r.phone,
        r.website, r.googlePlaceId, r.neighbourhood || null, r.cuisines,
        r.priceLevel, r.vibes, r.chainTier, r.chainProbability, r.openedAt,
        r.photoUrl, r.menuUrl, r.openingHours ? JSON.stringify(r.openingHours) : null,
        r.provenance,
      ],
    )

    for (const [source, signals] of Object.entries(r.signals)) {
      if (!signals) continue
      await this.putSource({
        restaurantId: r.id,
        source: source as StoredSource['source'],
        sourceId: `${source}:${r.id}`,
        provenance: r.provenance,
        signals,
        raw: null,
        fetchedAt: new Date().toISOString(),
      })
    }
  }

  async getRestaurant(id: string): Promise<Restaurant | null> {
    const rows = await this.query('select * from restaurants where id = $1', [id])
    if (rows.length === 0) return null
    return this.hydrate(rows[0])
  }

  async countRestaurants(): Promise<number> {
    const rows = await this.query<{ n: string }>('select count(*) as n from restaurants')
    return Number(rows[0].n)
  }

  async findWithinRadius(centre: GeoPoint, radiusMeters: number): Promise<Restaurant[]> {
    const rows = await this.selectWithinRadius(centre, radiusMeters)
    return Promise.all(rows.map((row) => this.hydrate(row)))
  }

  /** Radius query — ST_DWithin where PostGIS exists, bounding box + haversine otherwise. */
  private async selectWithinRadius(
    centre: GeoPoint,
    radiusMeters: number,
  ): Promise<(Record<string, unknown> & { distance: number })[]> {
    if (!Number.isFinite(radiusMeters)) {
      const distance = HAVERSINE.replaceAll('$LAT$', '$1').replaceAll('$LNG$', '$2')
      return this.query(
        `select *, ${distance} as distance from restaurants order by distance`,
        [centre.lat, centre.lng],
      )
    }

    if (this.hasPostgis) {
      return this.query(
        `select *, st_distance(geom, st_setsrid(st_makepoint($2, $1), 4326)::geography) as distance
         from restaurants
         where st_dwithin(geom, st_setsrid(st_makepoint($2, $1), 4326)::geography, $3)
         order by distance`,
        [centre.lat, centre.lng, radiusMeters],
      )
    }

    // Indexed bounding box first, then the exact distance — the same two-step
    // the SQLite store uses, expressed in SQL.
    const box = boundingBox(centre, radiusMeters)
    const distance = HAVERSINE.replaceAll('$LAT$', '$1').replaceAll('$LNG$', '$2')
    return this.query(
      `select * from (
         select *, ${distance} as distance
         from restaurants
         where lat between $4 and $5 and lng between $6 and $7
       ) t
       where distance <= $3
       order by distance`,
      [centre.lat, centre.lng, radiusMeters, box.minLat, box.maxLat, box.minLng, box.maxLng],
    )
  }

  private async hydrate(row: Record<string, unknown>): Promise<Restaurant> {
    const sources = await this.query<{ source: string; signals: unknown }>(
      'select source, signals from restaurant_sources where restaurant_id = $1',
      [row.id],
    )

    const signals: SourceSignals = {}
    for (const s of sources) (signals as Record<string, unknown>)[s.source] = s.signals

    return {
      id: row.id as string,
      name: row.name as string,
      lat: Number(row.lat),
      lng: Number(row.lng),
      address: (row.address as string) ?? null,
      phone: (row.phone as string) ?? null,
      website: (row.website as string) ?? null,
      googlePlaceId: (row.google_place_id as string) ?? null,
      neighbourhood: (row.neighbourhood_id as string) ?? '',
      cuisines: (row.cuisines ?? []) as Restaurant['cuisines'],
      priceLevel: Number(row.price_level) as Restaurant['priceLevel'],
      vibes: (row.vibes ?? []) as Restaurant['vibes'],
      chainTier: row.chain_tier as ChainTier,
      chainProbability: Number(row.chain_probability),
      // `date` comes back as a Date; the domain model uses ISO date strings.
      openedAt: row.opened_at ? toIsoDate(row.opened_at) : null,
      photoUrl: (row.photo_url as string) ?? null,
      menuUrl: (row.menu_url as string) ?? null,
      openingHours: (row.opening_hours as OpeningHours) ?? null,
      signals,
      provenance: row.provenance as Provenance,
    }
  }

  // -- source payloads ------------------------------------------------------

  async putSource(s: StoredSource): Promise<void> {
    await this.query(
      `insert into restaurant_sources
         (restaurant_id, source, source_id, provenance, signals, raw, fetched_at)
       values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (restaurant_id, source) do update set
         source_id = excluded.source_id, provenance = excluded.provenance,
         signals = excluded.signals, raw = excluded.raw,
         fetched_at = excluded.fetched_at`,
      [
        s.restaurantId, s.source, s.sourceId, s.provenance,
        JSON.stringify(s.signals), s.raw === null ? null : JSON.stringify(s.raw),
        s.fetchedAt,
      ],
    )
  }

  async getSources(restaurantId: string): Promise<StoredSource[]> {
    const rows = await this.query(
      'select * from restaurant_sources where restaurant_id = $1',
      [restaurantId],
    )
    return rows.map((r) => ({
      restaurantId: r.restaurant_id as string,
      source: r.source as StoredSource['source'],
      sourceId: r.source_id as string,
      provenance: r.provenance as Provenance,
      signals: r.signals,
      raw: r.raw,
      fetchedAt: toIsoDate(r.fetched_at),
    }))
  }

  // -- derived --------------------------------------------------------------

  async putIntelligence(restaurantId: string, i: RestaurantIntelligence): Promise<void> {
    await this.query(
      `insert into restaurant_intelligence (
         restaurant_id, food_quality_score, authenticity_score, local_love_score,
         value_score, service_score, consistency_score, tourist_trap_risk,
         chain_probability, hype_vs_quality_score, hidden_gem_score,
         reddit_sentiment_score, editorial_score, positive_themes,
         negative_themes, summary, analyzer, computed_at
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17, now())
       on conflict (restaurant_id) do update set
         food_quality_score = excluded.food_quality_score,
         authenticity_score = excluded.authenticity_score,
         local_love_score = excluded.local_love_score,
         value_score = excluded.value_score,
         service_score = excluded.service_score,
         consistency_score = excluded.consistency_score,
         tourist_trap_risk = excluded.tourist_trap_risk,
         chain_probability = excluded.chain_probability,
         hype_vs_quality_score = excluded.hype_vs_quality_score,
         hidden_gem_score = excluded.hidden_gem_score,
         reddit_sentiment_score = excluded.reddit_sentiment_score,
         editorial_score = excluded.editorial_score,
         positive_themes = excluded.positive_themes,
         negative_themes = excluded.negative_themes,
         summary = excluded.summary, analyzer = excluded.analyzer,
         computed_at = now()`,
      [
        restaurantId, i.foodQualityScore, i.authenticityScore, i.localLoveScore,
        i.valueScore, i.serviceScore, i.consistencyScore, i.touristTrapRisk,
        i.chainProbability, i.hypeVsQualityScore, i.hiddenGemScore,
        i.redditSentimentScore, i.editorialScore, JSON.stringify(i.positiveThemes),
        JSON.stringify(i.negativeThemes), i.summary, i.analyzer,
      ],
    )
  }

  async getIntelligence(restaurantId: string): Promise<RestaurantIntelligence | null> {
    const rows = await this.query(
      'select * from restaurant_intelligence where restaurant_id = $1',
      [restaurantId],
    )
    if (rows.length === 0) return null
    return toIntelligence(rows[0])
  }

  async putScore(restaurantId: string, s: ScoreBreakdown): Promise<void> {
    await this.query(
      `insert into restaurant_scores
         (restaurant_id, weights_version, roulette_score, base_score, raw_score,
          evidence_coverage, components, penalties, computed_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (restaurant_id, weights_version) do update set
         roulette_score = excluded.roulette_score,
         base_score = excluded.base_score,
         raw_score = excluded.raw_score,
         evidence_coverage = excluded.evidence_coverage,
         components = excluded.components,
         penalties = excluded.penalties,
         computed_at = excluded.computed_at`,
      [
        restaurantId, s.weightsVersion, s.rouletteScore, s.baseScore, s.rawScore,
        s.evidenceCoverage, JSON.stringify(s.components), JSON.stringify(s.penalties),
        s.computedAt,
      ],
    )
  }

  async getScore(restaurantId: string, weightsVersion: string): Promise<ScoreBreakdown | null> {
    const rows = await this.query(
      'select * from restaurant_scores where restaurant_id = $1 and weights_version = $2',
      [restaurantId, weightsVersion],
    )
    if (rows.length === 0) return null
    return toScore(rows[0])
  }

  /**
   * The hot path. One query joins restaurants, intelligence and scores rather
   * than issuing a query per restaurant — the SQLite store can afford the N+1
   * because it is in-process, but over a network round trip it would dominate.
   */
  async loadScoredWithinRadius(
    centre: GeoPoint,
    radiusMeters: number,
    weightsVersion: string,
  ): Promise<ScoredRestaurant[]> {
    const near = await this.selectWithinRadius(centre, radiusMeters)
    if (near.length === 0) return []

    const ids = near.map((r) => r.id as string)

    const [scores, intelligence, sources] = await Promise.all([
      this.query('select * from restaurant_scores where weights_version = $1 and restaurant_id = any($2)', [weightsVersion, ids]),
      this.query('select * from restaurant_intelligence where restaurant_id = any($1)', [ids]),
      this.query('select restaurant_id, source, signals from restaurant_sources where restaurant_id = any($1)', [ids]),
    ])

    const scoreById = new Map(scores.map((s) => [s.restaurant_id as string, toScore(s)]))
    const intelById = new Map(intelligence.map((i) => [i.restaurant_id as string, toIntelligence(i)]))
    const signalsById = new Map<string, SourceSignals>()
    for (const s of sources) {
      const id = s.restaurant_id as string
      const existing = signalsById.get(id) ?? {}
      ;(existing as Record<string, unknown>)[s.source as string] = s.signals
      signalsById.set(id, existing)
    }

    const out: ScoredRestaurant[] = []
    for (const row of near) {
      const id = row.id as string
      const score = scoreById.get(id)
      const intel = intelById.get(id)
      // Without both, the restaurant has no computed opinion — omit it rather
      // than guessing a score for it.
      if (!score || !intel) continue
      out.push({
        restaurant: { ...(await this.hydrateFromRow(row, signalsById.get(id) ?? {})) },
        intelligence: intel,
        score,
        distanceMeters: Number(row.distance),
      })
    }
    return out
  }

  /** Hydrate without a per-restaurant sources query — signals passed in. */
  private async hydrateFromRow(
    row: Record<string, unknown>,
    signals: SourceSignals,
  ): Promise<Restaurant> {
    const base = await this.hydrateShallow(row)
    return { ...base, signals }
  }

  private hydrateShallow(row: Record<string, unknown>): Promise<Restaurant> {
    return Promise.resolve({
      id: row.id as string,
      name: row.name as string,
      lat: Number(row.lat),
      lng: Number(row.lng),
      address: (row.address as string) ?? null,
      phone: (row.phone as string) ?? null,
      website: (row.website as string) ?? null,
      googlePlaceId: (row.google_place_id as string) ?? null,
      neighbourhood: (row.neighbourhood_id as string) ?? '',
      cuisines: (row.cuisines ?? []) as Restaurant['cuisines'],
      priceLevel: Number(row.price_level) as Restaurant['priceLevel'],
      vibes: (row.vibes ?? []) as Restaurant['vibes'],
      chainTier: row.chain_tier as ChainTier,
      chainProbability: Number(row.chain_probability),
      openedAt: row.opened_at ? toIsoDate(row.opened_at) : null,
      photoUrl: (row.photo_url as string) ?? null,
      menuUrl: (row.menu_url as string) ?? null,
      openingHours: (row.opening_hours as OpeningHours) ?? null,
      signals: {},
      provenance: row.provenance as Provenance,
    })
  }

  async listScored(weightsVersion: string, limit: number): Promise<ScoredRestaurant[]> {
    const rows = await this.query(
      `select r.* from restaurants r
       join restaurant_scores s on s.restaurant_id = r.id
       where s.weights_version = $1
       order by s.roulette_score desc
       limit $2`,
      [weightsVersion, limit],
    )
    if (rows.length === 0) return []

    const ids = rows.map((r) => r.id as string)
    const [scores, intelligence, sources] = await Promise.all([
      this.query('select * from restaurant_scores where weights_version = $1 and restaurant_id = any($2)', [weightsVersion, ids]),
      this.query('select * from restaurant_intelligence where restaurant_id = any($1)', [ids]),
      this.query('select restaurant_id, source, signals from restaurant_sources where restaurant_id = any($1)', [ids]),
    ])

    const scoreById = new Map(scores.map((s) => [s.restaurant_id as string, toScore(s)]))
    const intelById = new Map(intelligence.map((i) => [i.restaurant_id as string, toIntelligence(i)]))
    const signalsById = new Map<string, SourceSignals>()
    for (const s of sources) {
      const id = s.restaurant_id as string
      const existing = signalsById.get(id) ?? {}
      ;(existing as Record<string, unknown>)[s.source as string] = s.signals
      signalsById.set(id, existing)
    }

    const out: ScoredRestaurant[] = []
    for (const row of rows) {
      const id = row.id as string
      const score = scoreById.get(id)
      const intel = intelById.get(id)
      if (!score || !intel) continue
      out.push({
        restaurant: await this.hydrateFromRow(row, signalsById.get(id) ?? {}),
        intelligence: intel,
        score,
      })
    }
    return out
  }

  // -- users + learning -----------------------------------------------------

  async ensureUser(id: string): Promise<void> {
    await this.query(
      'insert into users (id) values ($1) on conflict (id) do nothing',
      [id],
    )
  }

  async addFeedback(f: Omit<FeedbackRecord, 'createdAt'>): Promise<void> {
    await this.query(
      'insert into feedback (user_id, restaurant_id, phase, action) values ($1,$2,$3,$4)',
      [f.userId, f.restaurantId, f.phase, f.action],
    )
  }

  async listFeedback(userId: string): Promise<FeedbackRecord[]> {
    const rows = await this.query(
      'select * from feedback where user_id = $1 order by created_at desc',
      [userId],
    )
    return rows.map((r) => ({
      userId: r.user_id as string,
      restaurantId: r.restaurant_id as string,
      phase: r.phase as FeedbackRecord['phase'],
      action: r.action as FeedbackRecord['action'],
      createdAt: toIsoDate(r.created_at),
    }))
  }

  async getTasteGraph(userId: string): Promise<unknown | null> {
    const rows = await this.query('select graph from taste_graph where user_id = $1', [userId])
    return rows.length > 0 ? rows[0].graph : null
  }

  async putTasteGraph(userId: string, graph: unknown): Promise<void> {
    await this.query(
      `insert into taste_graph (user_id, graph, updated_at) values ($1,$2, now())
       on conflict (user_id) do update set graph = excluded.graph, updated_at = now()`,
      [userId, JSON.stringify(graph)],
    )
  }

  async recordSpin(s: SpinRecord): Promise<number> {
    const rows = await this.query<{ id: string }>(
      `insert into spins (user_id, mode, filters, origin_lat, origin_lng,
                          candidate_count, pool_threshold, selected_restaurant,
                          selection_reason)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [
        s.userId, s.mode, JSON.stringify(s.filters), s.originLat, s.originLng,
        s.candidateCount, s.poolThreshold, s.selectedRestaurant, s.selectionReason,
      ],
    )
    return Number(rows[0].id)
  }

  async recentSpins(userId: string, limit: number): Promise<SpinRecord[]> {
    const rows = await this.query(
      'select * from spins where user_id = $1 order by created_at desc limit $2',
      [userId, limit],
    )
    return rows.map((r) => ({
      id: Number(r.id),
      userId: r.user_id as string,
      mode: r.mode as SpinRecord['mode'],
      filters: r.filters as SpinRecord['filters'],
      originLat: Number(r.origin_lat),
      originLng: Number(r.origin_lng),
      candidateCount: Number(r.candidate_count),
      poolThreshold: Number(r.pool_threshold),
      selectedRestaurant: (r.selected_restaurant as string) ?? null,
      selectionReason: r.selection_reason as string,
      createdAt: toIsoDate(r.created_at),
    }))
  }

  // -- overrides ------------------------------------------------------------

  async putOverride(o: AdminOverride): Promise<void> {
    await this.query(
      `insert into admin_overrides (restaurant_id, field, value, note)
       values ($1,$2,$3,$4)
       on conflict (restaurant_id, field) do update set
         value = excluded.value, note = excluded.note, created_at = now()`,
      [o.restaurantId, o.field, JSON.stringify(o.value), o.note],
    )
  }

  async listOverrides(restaurantId?: string): Promise<AdminOverride[]> {
    const rows = restaurantId
      ? await this.query('select * from admin_overrides where restaurant_id = $1', [restaurantId])
      : await this.query('select * from admin_overrides')
    return rows.map((r) => ({
      restaurantId: r.restaurant_id as string,
      field: r.field as string,
      value: r.value,
      note: (r.note as string) ?? null,
    }))
  }
}

// --- row mappers -------------------------------------------------------------

function toIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

function toNeighbourhood(r: Record<string, unknown>): Neighbourhood {
  return {
    id: r.id as string,
    name: r.name as string,
    city: r.city as string,
    lat: Number(r.lat),
    lng: Number(r.lng),
    radiusMeters: Number(r.radius_meters),
    touristIndex: Number(r.tourist_index),
    aliases: (r.aliases ?? []) as string[],
  }
}

function toIntelligence(r: Record<string, unknown>): RestaurantIntelligence {
  return {
    foodQualityScore: Number(r.food_quality_score),
    authenticityScore: Number(r.authenticity_score),
    localLoveScore: Number(r.local_love_score),
    valueScore: Number(r.value_score),
    serviceScore: Number(r.service_score),
    consistencyScore: Number(r.consistency_score),
    touristTrapRisk: Number(r.tourist_trap_risk),
    chainProbability: Number(r.chain_probability),
    hypeVsQualityScore: Number(r.hype_vs_quality_score),
    hiddenGemScore: Number(r.hidden_gem_score),
    redditSentimentScore: Number(r.reddit_sentiment_score),
    editorialScore: Number(r.editorial_score),
    positiveThemes: (r.positive_themes ?? []) as RestaurantIntelligence['positiveThemes'],
    negativeThemes: (r.negative_themes ?? []) as RestaurantIntelligence['negativeThemes'],
    summary: (r.summary as string) ?? '',
    analyzer: r.analyzer as 'llm' | 'heuristic',
  }
}

function toScore(r: Record<string, unknown>): ScoreBreakdown {
  return {
    restaurantId: r.restaurant_id as string,
    weightsVersion: r.weights_version as string,
    components: (r.components ?? []) as ScoreBreakdown['components'],
    baseScore: Number(r.base_score),
    penalties: (r.penalties ?? []) as ScoreBreakdown['penalties'],
    rawScore: Number(r.raw_score),
    // Older rows predate the column; full coverage is the right assumption for
    // a score computed before any component could be dropped.
    evidenceCoverage: r.evidence_coverage == null ? 1 : Number(r.evidence_coverage),
    rouletteScore: Number(r.roulette_score),
    computedAt: toIsoDate(r.computed_at),
  }
}
