import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { boundingBox, haversine } from '../geo'
import { normalizeName } from './normalize'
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
import type {
  AdminOverride,
  FeedbackRecord,
  ScoredRestaurant,
  SpinRecord,
  Store,
  StoredSource,
} from './types'

/**
 * Default store: SQLite via node:sqlite, which ships inside Node 24 — no
 * native module to build, no server to run. Mirrors the canonical Postgres
 * schema in supabase/migrations/0001_init.sql.
 *
 * The two things Postgres does natively and we do in TypeScript here:
 *   - arrays (cuisines, vibes) are stored as JSON text
 *   - `ST_DWithin` becomes a bounding-box prefilter plus exact haversine
 */

const SCHEMA = `
create table if not exists neighbourhoods (
  id text primary key,
  name text not null,
  city text not null default 'London',
  lat real not null,
  lng real not null,
  radius_meters real not null default 700,
  tourist_index real not null default 0,
  aliases text not null default '[]'
);

create table if not exists restaurants (
  id text primary key,
  name text not null,
  normalized_name text not null,
  lat real not null,
  lng real not null,
  address text,
  phone text,
  website text,
  google_place_id text,
  neighbourhood_id text,
  cuisines text not null default '[]',
  price_level integer not null,
  vibes text not null default '[]',
  chain_tier text not null default 'independent',
  chain_probability real not null default 0,
  opened_at text,
  photo_url text,
  menu_url text,
  opening_hours text,
  provenance text not null default 'mock',
  updated_at text not null
);

create index if not exists restaurants_bbox_idx on restaurants (lat, lng);
create index if not exists restaurants_chain_idx on restaurants (chain_tier);

create table if not exists restaurant_sources (
  restaurant_id text not null,
  source text not null,
  source_id text not null,
  provenance text not null,
  signals text not null,
  raw text,
  fetched_at text not null,
  primary key (restaurant_id, source)
);

create table if not exists restaurant_intelligence (
  restaurant_id text primary key,
  payload text not null,
  computed_at text not null
);

create table if not exists restaurant_scores (
  restaurant_id text not null,
  weights_version text not null,
  roulette_score real not null,
  base_score real not null,
  payload text not null,
  computed_at text not null,
  primary key (restaurant_id, weights_version)
);

create index if not exists restaurant_scores_rank_idx
  on restaurant_scores (weights_version, roulette_score desc);

create table if not exists users (
  id text primary key,
  created_at text not null
);

create table if not exists feedback (
  id integer primary key autoincrement,
  user_id text not null,
  restaurant_id text not null,
  phase text not null,
  action text not null,
  created_at text not null
);

create index if not exists feedback_user_idx on feedback (user_id, created_at desc);

create table if not exists taste_graph (
  user_id text primary key,
  graph text not null,
  updated_at text not null
);

create table if not exists spins (
  id integer primary key autoincrement,
  user_id text not null,
  mode text not null,
  filters text not null,
  origin_lat real not null,
  origin_lng real not null,
  candidate_count integer not null,
  pool_threshold real not null,
  selected_restaurant text,
  selection_reason text not null,
  created_at text not null
);

create index if not exists spins_user_idx on spins (user_id, created_at desc);

create table if not exists admin_overrides (
  restaurant_id text not null,
  field text not null,
  value text not null,
  note text,
  created_at text not null,
  primary key (restaurant_id, field)
);
`

const json = (v: unknown) => JSON.stringify(v ?? null)
const parse = <T,>(s: string | null, fallback: T): T => {
  if (s === null || s === undefined) return fallback
  try {
    const v = JSON.parse(s)
    return (v ?? fallback) as T
  } catch {
    return fallback
  }
}

interface RestaurantRow {
  id: string
  name: string
  lat: number
  lng: number
  address: string | null
  phone: string | null
  website: string | null
  google_place_id: string | null
  neighbourhood_id: string | null
  cuisines: string
  price_level: number
  vibes: string
  chain_tier: string
  chain_probability: number
  opened_at: string | null
  photo_url: string | null
  menu_url: string | null
  opening_hours: string | null
  provenance: string
}

export class SqliteStore implements Store {
  private db: DatabaseSync

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec('pragma journal_mode = WAL')
    this.db.exec('pragma foreign_keys = ON')
  }

  async init(): Promise<void> {
    this.db.exec(SCHEMA)
  }

  // -- geography ------------------------------------------------------------

  async upsertNeighbourhoods(items: Neighbourhood[]): Promise<void> {
    const stmt = this.db.prepare(`
      insert into neighbourhoods (id, name, city, lat, lng, radius_meters, tourist_index, aliases)
      values (?, ?, ?, ?, ?, ?, ?, ?)
      on conflict(id) do update set
        name = excluded.name, city = excluded.city, lat = excluded.lat,
        lng = excluded.lng, radius_meters = excluded.radius_meters,
        tourist_index = excluded.tourist_index, aliases = excluded.aliases
    `)
    for (const n of items) {
      stmt.run(n.id, n.name, n.city, n.lat, n.lng, n.radiusMeters, n.touristIndex, json(n.aliases))
    }
  }

  async listNeighbourhoods(): Promise<Neighbourhood[]> {
    const rows = this.db.prepare('select * from neighbourhoods order by name').all() as any[]
    return rows.map(this.toNeighbourhood)
  }

  /**
   * Location search. Exact id, then exact name, then alias, then prefix —
   * deliberately ordered so "Camden" doesn't resolve to "Camden Town Brewery"
   * style near-misses before the obvious answer.
   */
  async findNeighbourhood(query: string): Promise<Neighbourhood | null> {
    const q = query.trim().toLowerCase()
    if (!q) return null
    const rows = this.db.prepare('select * from neighbourhoods').all() as any[]
    const items = rows.map(this.toNeighbourhood)

    return (
      items.find((n) => n.id === q) ??
      items.find((n) => n.name.toLowerCase() === q) ??
      items.find((n) => n.aliases.some((a) => a.toLowerCase() === q)) ??
      items.find((n) => n.name.toLowerCase().startsWith(q)) ??
      items.find((n) => n.aliases.some((a) => a.toLowerCase().startsWith(q))) ??
      null
    )
  }

  private toNeighbourhood = (r: any): Neighbourhood => ({
    id: r.id,
    name: r.name,
    city: r.city,
    lat: r.lat,
    lng: r.lng,
    radiusMeters: r.radius_meters,
    touristIndex: r.tourist_index,
    aliases: parse<string[]>(r.aliases, []),
  })

  // -- restaurants ----------------------------------------------------------

  async upsertRestaurant(r: Restaurant): Promise<void> {
    this.db
      .prepare(`
        insert into restaurants (
          id, name, normalized_name, lat, lng, address, phone, website,
          google_place_id, neighbourhood_id, cuisines, price_level, vibes,
          chain_tier, chain_probability, opened_at, photo_url, menu_url,
          opening_hours, provenance, updated_at
        ) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        on conflict(id) do update set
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
          provenance = excluded.provenance, updated_at = excluded.updated_at
      `)
      .run(
        r.id, r.name, normalizeName(r.name), r.lat, r.lng,
        r.address, r.phone, r.website, r.googlePlaceId, r.neighbourhood,
        json(r.cuisines), r.priceLevel, json(r.vibes), r.chainTier,
        r.chainProbability, r.openedAt, r.photoUrl, r.menuUrl,
        json(r.openingHours), r.provenance, new Date().toISOString(),
      )

    // Source signals live in their own table; keep a denormalized copy on the
    // restaurant row out of the schema so there is exactly one place to look.
    if (r.signals && Object.keys(r.signals).length > 0) {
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
  }

  async getRestaurant(id: string): Promise<Restaurant | null> {
    const row = this.db.prepare('select * from restaurants where id = ?').get(id) as
      | RestaurantRow
      | undefined
    if (!row) return null
    return this.hydrate(row)
  }

  async countRestaurants(): Promise<number> {
    const r = this.db.prepare('select count(*) as n from restaurants').get() as any
    return r.n as number
  }

  async findWithinRadius(centre: GeoPoint, radiusMeters: number): Promise<Restaurant[]> {
    const rows = this.selectWithinRadius(centre, radiusMeters)
    return rows.map(({ row }) => this.hydrate(row))
  }

  /** Bounding-box prefilter (indexed) then exact distance — the ST_DWithin stand-in. */
  private selectWithinRadius(centre: GeoPoint, radiusMeters: number) {
    let rows: RestaurantRow[]
    if (!Number.isFinite(radiusMeters)) {
      rows = this.db.prepare('select * from restaurants').all() as unknown as RestaurantRow[]
    } else {
      const b = boundingBox(centre, radiusMeters)
      rows = this.db
        .prepare(`
          select * from restaurants
          where lat between ? and ? and lng between ? and ?
        `)
        .all(b.minLat, b.maxLat, b.minLng, b.maxLng) as unknown as RestaurantRow[]
    }

    return rows
      .map((row) => ({ row, distance: haversine(centre, { lat: row.lat, lng: row.lng }) }))
      .filter((r) => !Number.isFinite(radiusMeters) || r.distance <= radiusMeters)
      .sort((a, b) => a.distance - b.distance)
  }

  private hydrate(row: RestaurantRow): Restaurant {
    const sources = this.db
      .prepare('select source, signals from restaurant_sources where restaurant_id = ?')
      .all(row.id) as { source: string; signals: string }[]

    const signals: SourceSignals = {}
    for (const s of sources) {
      ;(signals as any)[s.source] = parse(s.signals, null)
    }

    return {
      id: row.id,
      name: row.name,
      lat: row.lat,
      lng: row.lng,
      address: row.address,
      phone: row.phone,
      website: row.website,
      googlePlaceId: row.google_place_id,
      neighbourhood: row.neighbourhood_id ?? '',
      cuisines: parse(row.cuisines, []),
      priceLevel: row.price_level as Restaurant['priceLevel'],
      vibes: parse(row.vibes, []),
      chainTier: row.chain_tier as ChainTier,
      chainProbability: row.chain_probability,
      openedAt: row.opened_at,
      photoUrl: row.photo_url,
      menuUrl: row.menu_url,
      openingHours: parse<OpeningHours | null>(row.opening_hours, null),
      signals,
      provenance: row.provenance as Provenance,
    }
  }

  // -- source payloads ------------------------------------------------------

  async putSource(s: StoredSource): Promise<void> {
    this.db
      .prepare(`
        insert into restaurant_sources
          (restaurant_id, source, source_id, provenance, signals, raw, fetched_at)
        values (?,?,?,?,?,?,?)
        on conflict(restaurant_id, source) do update set
          source_id = excluded.source_id, provenance = excluded.provenance,
          signals = excluded.signals, raw = excluded.raw,
          fetched_at = excluded.fetched_at
      `)
      .run(s.restaurantId, s.source, s.sourceId, s.provenance,
           json(s.signals), s.raw === null ? null : json(s.raw), s.fetchedAt)
  }

  async getSources(restaurantId: string): Promise<StoredSource[]> {
    const rows = this.db
      .prepare('select * from restaurant_sources where restaurant_id = ?')
      .all(restaurantId) as any[]
    return rows.map((r) => ({
      restaurantId: r.restaurant_id,
      source: r.source,
      sourceId: r.source_id,
      provenance: r.provenance,
      signals: parse(r.signals, null),
      raw: parse(r.raw, null),
      fetchedAt: r.fetched_at,
    }))
  }

  // -- derived --------------------------------------------------------------

  async putIntelligence(restaurantId: string, i: RestaurantIntelligence): Promise<void> {
    this.db
      .prepare(`
        insert into restaurant_intelligence (restaurant_id, payload, computed_at)
        values (?,?,?)
        on conflict(restaurant_id) do update set
          payload = excluded.payload, computed_at = excluded.computed_at
      `)
      .run(restaurantId, json(i), new Date().toISOString())
  }

  async getIntelligence(restaurantId: string): Promise<RestaurantIntelligence | null> {
    const row = this.db
      .prepare('select payload from restaurant_intelligence where restaurant_id = ?')
      .get(restaurantId) as { payload: string } | undefined
    return row ? parse<RestaurantIntelligence | null>(row.payload, null) : null
  }

  async putScore(restaurantId: string, s: ScoreBreakdown): Promise<void> {
    this.db
      .prepare(`
        insert into restaurant_scores
          (restaurant_id, weights_version, roulette_score, base_score, payload, computed_at)
        values (?,?,?,?,?,?)
        on conflict(restaurant_id, weights_version) do update set
          roulette_score = excluded.roulette_score, base_score = excluded.base_score,
          payload = excluded.payload, computed_at = excluded.computed_at
      `)
      .run(restaurantId, s.weightsVersion, s.rouletteScore, s.baseScore,
           json(s), s.computedAt)
  }

  async getScore(restaurantId: string, weightsVersion: string): Promise<ScoreBreakdown | null> {
    const row = this.db
      .prepare(
        'select payload from restaurant_scores where restaurant_id = ? and weights_version = ?',
      )
      .get(restaurantId, weightsVersion) as { payload: string } | undefined
    return row ? parse<ScoreBreakdown | null>(row.payload, null) : null
  }

  async loadScoredWithinRadius(
    centre: GeoPoint,
    radiusMeters: number,
    weightsVersion: string,
  ): Promise<ScoredRestaurant[]> {
    const near = this.selectWithinRadius(centre, radiusMeters)
    const out: ScoredRestaurant[] = []

    for (const { row, distance } of near) {
      const score = await this.getScore(row.id, weightsVersion)
      const intelligence = await this.getIntelligence(row.id)
      // A restaurant without computed intelligence and score is not yet
      // eligible — better to omit it than to guess a score for it.
      if (!score || !intelligence) continue
      out.push({
        restaurant: this.hydrate(row),
        intelligence,
        score,
        distanceMeters: distance,
      })
    }
    return out
  }

  async listScored(weightsVersion: string, limit: number): Promise<ScoredRestaurant[]> {
    const rows = this.db
      .prepare(`
        select r.* from restaurants r
        join restaurant_scores s on s.restaurant_id = r.id
        where s.weights_version = ?
        order by s.roulette_score desc
        limit ?
      `)
      .all(weightsVersion, limit) as unknown as RestaurantRow[]

    const out: ScoredRestaurant[] = []
    for (const row of rows) {
      const score = await this.getScore(row.id, weightsVersion)
      const intelligence = await this.getIntelligence(row.id)
      if (!score || !intelligence) continue
      out.push({ restaurant: this.hydrate(row), intelligence, score })
    }
    return out
  }

  // -- users + learning -----------------------------------------------------

  async ensureUser(id: string): Promise<void> {
    this.db
      .prepare('insert into users (id, created_at) values (?, ?) on conflict(id) do nothing')
      .run(id, new Date().toISOString())
  }

  async addFeedback(f: Omit<FeedbackRecord, 'createdAt'>): Promise<void> {
    this.db
      .prepare(`
        insert into feedback (user_id, restaurant_id, phase, action, created_at)
        values (?,?,?,?,?)
      `)
      .run(f.userId, f.restaurantId, f.phase, f.action, new Date().toISOString())
  }

  async listFeedback(userId: string): Promise<FeedbackRecord[]> {
    const rows = this.db
      .prepare('select * from feedback where user_id = ? order by created_at desc')
      .all(userId) as any[]
    return rows.map((r) => ({
      userId: r.user_id,
      restaurantId: r.restaurant_id,
      phase: r.phase,
      action: r.action,
      createdAt: r.created_at,
    }))
  }

  async getTasteGraph(userId: string): Promise<unknown | null> {
    const row = this.db
      .prepare('select graph from taste_graph where user_id = ?')
      .get(userId) as { graph: string } | undefined
    return row ? parse(row.graph, null) : null
  }

  async putTasteGraph(userId: string, graph: unknown): Promise<void> {
    this.db
      .prepare(`
        insert into taste_graph (user_id, graph, updated_at) values (?,?,?)
        on conflict(user_id) do update set
          graph = excluded.graph, updated_at = excluded.updated_at
      `)
      .run(userId, json(graph), new Date().toISOString())
  }

  async recordSpin(s: SpinRecord): Promise<number> {
    const r = this.db
      .prepare(`
        insert into spins (user_id, mode, filters, origin_lat, origin_lng,
                           candidate_count, pool_threshold, selected_restaurant,
                           selection_reason, created_at)
        values (?,?,?,?,?,?,?,?,?,?)
      `)
      .run(s.userId, s.mode, json(s.filters), s.originLat, s.originLng,
           s.candidateCount, s.poolThreshold, s.selectedRestaurant,
           s.selectionReason, new Date().toISOString())
    return Number(r.lastInsertRowid)
  }

  async recentSpins(userId: string, limit: number): Promise<SpinRecord[]> {
    const rows = this.db
      .prepare('select * from spins where user_id = ? order by created_at desc limit ?')
      .all(userId, limit) as any[]
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      mode: r.mode,
      filters: parse(r.filters, {} as any),
      originLat: r.origin_lat,
      originLng: r.origin_lng,
      candidateCount: r.candidate_count,
      poolThreshold: r.pool_threshold,
      selectedRestaurant: r.selected_restaurant,
      selectionReason: r.selection_reason,
      createdAt: r.created_at,
    }))
  }

  // -- overrides ------------------------------------------------------------

  async putOverride(o: AdminOverride): Promise<void> {
    this.db
      .prepare(`
        insert into admin_overrides (restaurant_id, field, value, note, created_at)
        values (?,?,?,?,?)
        on conflict(restaurant_id, field) do update set
          value = excluded.value, note = excluded.note, created_at = excluded.created_at
      `)
      .run(o.restaurantId, o.field, json(o.value), o.note, new Date().toISOString())
  }

  async listOverrides(restaurantId?: string): Promise<AdminOverride[]> {
    const rows = restaurantId
      ? (this.db
          .prepare('select * from admin_overrides where restaurant_id = ?')
          .all(restaurantId) as any[])
      : (this.db.prepare('select * from admin_overrides').all() as any[])
    return rows.map((r) => ({
      restaurantId: r.restaurant_id,
      field: r.field,
      value: parse(r.value, null),
      note: r.note,
    }))
  }
}
