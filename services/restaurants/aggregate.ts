import { NEIGHBOURHOODS, NEIGHBOURHOOD_BY_ID } from '@/data/seed/neighbourhoods'
import { classifyChain } from '../classification/chainDetection'
import { config } from '../config'
import { BudgetExceededError, RequestBudget } from '../http/budget'
import { prescore, shortlist } from '../scoring/prescore'
import type { Store } from '../db/types'
import { assignNeighbourhood } from '../geo'
import { analyzeRestaurant } from '../intelligence/reviewIntelligence'
import { resolveEntities } from '../resolution/entityResolution'
import { scoreRestaurant } from '../scoring/restaurantScore'
import { getWeights } from '../scoring/weights'
import { editorialSource } from './editorial'
import { googleSource } from './google'
import { redditSource } from './reddit'
import type {
  ChainTier,
  GeoArea,
  Restaurant,
  RestaurantSourceAdapter,
  SearchFilters,
  SourceRestaurant,
  SourceSignals,
} from './types'
import { yelpSource } from './yelp'

/**
 * The ingestion pipeline.
 *
 *   search across sources → resolve duplicates → classify chains →
 *   enrich (Reddit, editorial) → analyze reviews → score → persist
 *
 * Ordering matters and is not arbitrary: chain classification needs the full
 * resolved corpus to count branches, and scoring needs neighbourhood-wide
 * review counts to normalise volume. Both are corpus-level facts, so neither
 * can be computed one restaurant at a time.
 */

/** Discovery sources — the ones that can enumerate restaurants by geography. */
const DISCOVERY: RestaurantSourceAdapter[] = [googleSource, yelpSource]
/** Enrichment sources — they describe restaurants but cannot find them. */
const ENRICHMENT: RestaurantSourceAdapter[] = [redditSource, editorialSource]

export interface IngestReport {
  sourceRecords: number
  resolvedRestaurants: number
  /** How many survived the shortlist and got the expensive enrichment. */
  enriched: number
  scored: number
  liveSources: string[]
  mockSources: string[]
  /** Priced calls made, cache hits avoided, and the ceiling in force. */
  requests: { spent: number; limit: number; cacheHits: number }
  budgetExhausted: boolean
  durationMs: number
}

export interface IngestOptions {
  weightsVersion?: string
  /** Hard ceiling on priced API calls for this run. */
  requestBudget?: number
  /** How many restaurants get the expensive enrichment pass. */
  enrichLimit?: number
}

/**
 * A source that knows the neighbourhood always beats geometry. Only Google-style
 * discovery data needs assigning, and that is what `assignNeighbourhood` is for.
 */
function resolveNeighbourhood(records: SourceRestaurant[], lat: number, lng: number): string {
  const hinted = records.find((r) => r.neighbourhoodHint)?.neighbourhoodHint
  if (hinted && NEIGHBOURHOOD_BY_ID.has(hinted)) return hinted
  return assignNeighbourhood({ lat, lng }, NEIGHBOURHOODS) ?? ''
}

/** Merges the per-source records in a cluster into one canonical restaurant. */
function mergeCluster(id: string, records: SourceRestaurant[]): Restaurant {
  const byPriority = [...records].sort((a, b) =>
    a.source === 'google' ? -1 : b.source === 'google' ? 1 : 0,
  )
  const primary = byPriority[0]

  const signals: SourceSignals = {}
  for (const r of records) Object.assign(signals, r.signals)

  // Union of cuisines — platforms categorise differently and each is partially
  // right; intersecting would throw away real information.
  const cuisines = [...new Set(records.flatMap((r) => r.cuisines))]

  // Price: modal value across sources, defaulting to mid-range.
  const priceCounts = new Map<number, number>()
  for (const r of records) {
    if (r.priceLevel) priceCounts.set(r.priceLevel, (priceCounts.get(r.priceLevel) ?? 0) + 1)
  }
  const priceLevel =
    [...priceCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 2

  return {
    id,
    name: primary.name,
    lat: primary.lat,
    lng: primary.lng,
    address: records.find((r) => r.address)?.address ?? null,
    phone: records.find((r) => r.phone)?.phone ?? null,
    website: records.find((r) => r.website)?.website ?? null,
    googlePlaceId: records.find((r) => r.googlePlaceId)?.googlePlaceId ?? null,
    neighbourhood: resolveNeighbourhood(records, primary.lat, primary.lng),
    cuisines,
    priceLevel: priceLevel as Restaurant['priceLevel'],
    // Union across sources — each platform knows a different subset of these.
    vibes: [...new Set(records.flatMap((r) => r.vibes))],
    chainTier: 'independent',
    chainProbability: 0,
    // Earliest known opening date wins; a later source claiming a newer date
    // is almost always reporting a refurbishment or a re-listing.
    openedAt:
      records
        .map((r) => r.openedAt)
        .filter((d): d is string => Boolean(d))
        .sort()[0] ?? null,
    photoUrl: signals.google?.photoUrl ?? null,
    menuUrl: null,
    openingHours: signals.google?.openingHours ?? null,
    signals,
    // A restaurant is only 'live' if every contributing source was live.
    provenance: records.every((r) => r.provenance === 'live') ? 'live' : 'mock',
  }
}

export async function ingest(
  store: Store,
  area: GeoArea,
  filters: SearchFilters,
  options: IngestOptions = {},
): Promise<IngestReport> {
  const started = Date.now()
  const weights = getWeights(options.weightsVersion ?? 'v1')

  const budget = new RequestBudget(
    options.requestBudget ?? config.ingest.requestBudget(),
    'ingest',
  )
  const enrichLimit = options.enrichLimit ?? config.ingest.enrichLimit()
  let budgetExhausted = false

  // Which adapters hold real credentials. The scorer needs this to distinguish
  // a source that found nothing from one we never asked — see `ScoreContext`.
  const all = [...DISCOVERY, ...ENRICHMENT]
  const liveSources = all.filter((s) => s.isLive()).map((s) => s.name)

  // 1. Discovery — cheap field mask, tiled across the area. Fan out tolerating
  //    per-source failure: one dead API must not take the whole search down.
  const searches = await Promise.allSettled(
    DISCOVERY.map((s) => s.search(area, filters, { budget })),
  )
  const records: SourceRestaurant[] = []
  for (const result of searches) {
    if (result.status === 'fulfilled') records.push(...result.value)
  }

  // 2. Entity resolution.
  const clusters = resolveEntities(records)
  let restaurants = clusters.map((c) => mergeCluster(c.id, c.records))

  // 3. Chain classification, against the whole corpus so branches can be counted.
  const overrides = await store.listOverrides()
  const overrideByRestaurant = new Map(
    overrides.filter((o) => o.field === 'chain_tier').map((o) => [o.restaurantId, o.value as ChainTier]),
  )
  const corpusNames = restaurants.map((r) => r.name)

  restaurants = restaurants.map((r) => {
    const assessment = classifyChain({
      name: r.name,
      website: r.website,
      corpusNames,
      declaredTier: overrideByRestaurant.get(r.id) ?? null,
    })
    return { ...r, chainTier: assessment.tier, chainProbability: assessment.probability }
  })

  // 4. Neighbourhood review-count distributions, for volume normalisation.
  //    Computed over everything discovered, not just the shortlist, so "quiet
  //    for this area" is measured against the real local distribution.
  const countsByNeighbourhood = new Map<string, number[]>()
  for (const r of restaurants) {
    const list = countsByNeighbourhood.get(r.neighbourhood) ?? []
    list.push(r.signals.google?.reviewCount ?? 0)
    countsByNeighbourhood.set(r.neighbourhood, list)
  }

  // 5. Shortlist. This is the cost control: the expensive detail call and the
  //    LLM analysis run only on restaurants that look worth the money, ranked
  //    on discovery-only data. A quiet-candidate reservation stops the
  //    shortlist from quietly rebuilding the popularity bias.
  const prescored = restaurants.map((restaurant) => ({
    restaurant,
    prescore: prescore({
      restaurant,
      neighbourhoodReviewCounts: countsByNeighbourhood.get(restaurant.neighbourhood) ?? [],
      touristIndex: NEIGHBOURHOOD_BY_ID.get(restaurant.neighbourhood)?.touristIndex ?? 0.3,
    }),
  }))

  const shortlisted = new Set(
    shortlist(prescored, enrichLimit).map((r) => r.id),
  )

  // 6. Enrichment — expensive fields, shortlisted restaurants only.
  let enriched = 0
  for (const restaurant of restaurants) {
    if (!shortlisted.has(restaurant.id)) continue

    for (const source of [...DISCOVERY, ...ENRICHMENT]) {
      // Google's enrich() is the priced detail call; the others are free.
      try {
        const signals = await source.enrich(restaurant, { budget })
        if (signals) Object.assign(restaurant.signals, signals)
      } catch (error) {
        if (error instanceof BudgetExceededError) {
          budgetExhausted = true
          break
        }
        // An enrichment failure degrades the evidence base; it must not drop
        // the restaurant from the corpus.
      }
    }
    enriched++
    if (budgetExhausted) break
  }

  // 7. Intelligence + scoring + persistence. Only shortlisted restaurants get
  //    a full opinion — the rest were never enriched, so scoring them would be
  //    scoring an absence of evidence.
  let scored = 0
  for (const restaurant of restaurants) {
    if (!shortlisted.has(restaurant.id)) continue
    const neighbourhood = NEIGHBOURHOOD_BY_ID.get(restaurant.neighbourhood)
    const neighbourhoodReviewCounts = countsByNeighbourhood.get(restaurant.neighbourhood) ?? []

    const intelligence = await analyzeRestaurant({
      restaurant,
      neighbourhoodReviewCounts,
      touristIndex: neighbourhood?.touristIndex ?? 0.3,
      chainProbability: restaurant.chainProbability,
    })

    const score = scoreRestaurant(
      {
        restaurant,
        intelligence,
        neighbourhoodReviewCounts,
        touristIndex: neighbourhood?.touristIndex ?? 0.3,
        liveSources,
      },
      weights,
    )

    await store.upsertRestaurant(restaurant)
    await store.putIntelligence(restaurant.id, intelligence)
    await store.putScore(restaurant.id, score)
    scored++
  }

  return {
    sourceRecords: records.length,
    resolvedRestaurants: restaurants.length,
    enriched,
    scored,
    liveSources,
    mockSources: all.filter((s) => !s.isLive()).map((s) => s.name),
    requests: budget.stats,
    budgetExhausted,
    durationMs: Date.now() - started,
  }
}
