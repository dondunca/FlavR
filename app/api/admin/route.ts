import { NextResponse } from 'next/server'
import { ensureCorpus, reingest } from '@/services/bootstrap'
import { config, sourceStatuses } from '@/services/config'
import { classifyChain } from '@/services/classification/chainDetection'
import { influentialSignals } from '@/services/scoring/restaurantScore'
import { CHAIN_TIERS, type ChainTier } from '@/services/restaurants/types'

/**
 * Admin / debugging API.
 *
 * Exposes the full derivation for any restaurant — raw per-source payloads,
 * every sub-score, the penalties, and the ranked signals that moved the number
 * — plus manual overrides for when entity matching or chain classification
 * gets it wrong.
 */

export const dynamic = 'force-dynamic'

/**
 * Guard.
 *
 * This endpoint has unauthenticated write paths behind it — chain-tier and
 * entity-resolution overrides — so it fails closed anywhere it could be
 * reached from the internet. Leaving ADMIN_TOKEN unset opens it only in
 * development, where the dashboard is the whole point and the server is on
 * localhost; in a production build an unset token denies rather than allows,
 * so forgetting to set it cannot silently publish the dashboard.
 */
function authorised(request: Request): boolean {
  const token = config.adminToken()
  if (!token) return process.env.NODE_ENV !== 'production'
  const url = new URL(request.url)
  return (
    request.headers.get('x-admin-token') === token || url.searchParams.get('token') === token
  )
}

export async function GET(request: Request) {
  if (!authorised(request)) {
    return NextResponse.json({ error: 'Unauthorised.' }, { status: 401 })
  }

  const url = new URL(request.url)
  const id = url.searchParams.get('id')
  const query = (url.searchParams.get('q') ?? '').toLowerCase()

  const { store } = await ensureCorpus()

  // -- single restaurant: the full derivation -------------------------------

  if (id) {
    const restaurant = await store.getRestaurant(id)
    if (!restaurant) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

    const [intelligence, score, sources, overrides] = await Promise.all([
      store.getIntelligence(id),
      store.getScore(id, 'v1'),
      store.getSources(id),
      store.listOverrides(id),
    ])

    const classification = classifyChain({ name: restaurant.name, website: restaurant.website })
    const influences = score ? influentialSignals(score) : { positive: [], negative: [] }

    return NextResponse.json({
      restaurant,
      intelligence,
      score,
      influences,
      classification,
      overrides,
      // Raw payloads exactly as each adapter returned them.
      sources: sources.map((s) => ({
        source: s.source,
        sourceId: s.sourceId,
        provenance: s.provenance,
        fetchedAt: s.fetchedAt,
        signals: s.signals,
      })),
    })
  }

  // -- listing --------------------------------------------------------------

  const all = await store.listScored('v1', 1000)
  const filtered = query
    ? all.filter(
        (s) =>
          s.restaurant.name.toLowerCase().includes(query) ||
          s.restaurant.neighbourhood.includes(query) ||
          s.restaurant.cuisines.some((c) => c.includes(query)),
      )
    : all

  return NextResponse.json({
    total: all.length,
    shown: filtered.length,
    sources: sourceStatuses(),
    restaurants: filtered.map(({ restaurant, intelligence, score }) => ({
      id: restaurant.id,
      name: restaurant.name,
      neighbourhood: restaurant.neighbourhood,
      cuisines: restaurant.cuisines,
      priceLevel: restaurant.priceLevel,
      chainTier: restaurant.chainTier,
      chainProbability: +restaurant.chainProbability.toFixed(2),
      provenance: restaurant.provenance,
      googleRating: restaurant.signals.google?.rating ?? null,
      googleReviews: restaurant.signals.google?.reviewCount ?? null,
      redditMentions:
        restaurant.signals.reddit?.mentions.filter((m) => m.organic).length ?? 0,
      localLove: intelligence.localLoveScore,
      hiddenGem: intelligence.hiddenGemScore,
      touristTrapRisk: +intelligence.touristTrapRisk.toFixed(2),
      foodQuality: intelligence.foodQualityScore,
      baseScore: Math.round(score.baseScore),
      penaltyTotal: Math.round(score.penalties.reduce((a, p) => a + p.points, 0)),
      rouletteScore: Math.round(score.rouletteScore),
      analyzer: intelligence.analyzer,
    })),
  })
}

/**
 * Manual corrections.
 *
 * An override always beats the computed value and survives re-ingestion, which
 * is what makes it useful: fix a misclassification once and it stays fixed.
 */
export async function POST(request: Request) {
  if (!authorised(request)) {
    return NextResponse.json({ error: 'Unauthorised.' }, { status: 401 })
  }

  let body: { action?: string; restaurantId?: string; field?: string; value?: unknown; note?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const { store } = await ensureCorpus()

  if (body.action === 'reingest') {
    const report = await reingest()
    return NextResponse.json({ ok: true, report })
  }

  if (!body.restaurantId || !body.field) {
    return NextResponse.json(
      { error: 'restaurantId and field are required.' },
      { status: 400 },
    )
  }

  if (body.field === 'chain_tier' && !CHAIN_TIERS.includes(body.value as ChainTier)) {
    return NextResponse.json(
      { error: 'Invalid chain tier.', allowed: CHAIN_TIERS },
      { status: 400 },
    )
  }

  await store.putOverride({
    restaurantId: body.restaurantId,
    field: body.field,
    value: body.value,
    note: body.note ?? null,
  })

  // Apply immediately so the dashboard reflects the correction without a
  // full re-ingest.
  if (body.field === 'chain_tier') {
    const restaurant = await store.getRestaurant(body.restaurantId)
    if (restaurant) {
      await store.upsertRestaurant({ ...restaurant, chainTier: body.value as ChainTier })
    }
  }

  return NextResponse.json({ ok: true, applied: body.field })
}
