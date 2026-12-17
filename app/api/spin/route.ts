import { NextResponse } from 'next/server'
import { LONDON_CENTRE } from '@/data/seed/neighbourhoods'
import { ensureCorpus } from '@/services/bootstrap'
import { sourceStatuses } from '@/services/config'
import { toResultDTO, toWhyDTO } from '@/services/presentation'
import { spin, surpriseFilters } from '@/services/recommendation/roulette'
import { buildTasteGraph, type TasteGraph } from '@/services/recommendation/tasteGraph'
import { defaultFilters, type SearchFilters } from '@/services/restaurants/types'

/**
 * The core endpoint: one spin, one restaurant.
 *
 * Everything the result screen and the "why this?" sheet need comes back in a
 * single response, so the animation can run for its full 1.5s with the answer
 * already in hand rather than showing a spinner and then a second wait.
 */

export const dynamic = 'force-dynamic'

interface SpinBody {
  userId: string
  mode?: 'roulette' | 'surprise'
  /** Neighbourhood id, name, alias or postcode. Falls back to `origin`. */
  location?: string
  origin?: { lat: number; lng: number }
  /** Metres. `null` means anywhere. */
  radiusMeters?: number | null
  filters?: Partial<SearchFilters>
}

export async function POST(request: Request) {
  let body: SpinBody
  try {
    body = (await request.json()) as SpinBody
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  if (!body.userId) {
    return NextResponse.json({ error: 'userId is required.' }, { status: 400 })
  }

  const { store } = await ensureCorpus()
  await store.ensureUser(body.userId)

  // -- resolve the origin ---------------------------------------------------

  let origin = body.origin ?? LONDON_CENTRE
  let locationLabel = 'London'

  if (body.location) {
    const neighbourhood = await store.findNeighbourhood(body.location)
    if (!neighbourhood) {
      return NextResponse.json(
        {
          error: `We don't cover "${body.location}" yet.`,
          available: (await store.listNeighbourhoods()).map((n) => n.name),
        },
        { status: 404 },
      )
    }
    origin = { lat: neighbourhood.lat, lng: neighbourhood.lng }
    locationLabel = neighbourhood.name
  } else if (body.origin) {
    locationLabel = 'your location'
  }

  const radius =
    body.radiusMeters === null || body.radiusMeters === undefined
      ? Infinity
      : body.radiusMeters

  // -- taste graph ----------------------------------------------------------

  const feedback = await store.listFeedback(body.userId)
  let tasteGraph: TasteGraph | null = null
  if (feedback.length > 0) {
    const all = await store.listScored('v1', 2000)
    tasteGraph = buildTasteGraph(feedback, new Map(all.map((s) => [s.restaurant.id, s])))
    await store.putTasteGraph(body.userId, tasteGraph)
  }

  // -- candidates -----------------------------------------------------------

  const candidates = await store.loadScoredWithinRadius(origin, radius, 'v1')

  const mode = body.mode ?? 'roulette'
  const baseFilters: SearchFilters = { ...defaultFilters(), ...body.filters }
  const filters = mode === 'surprise' ? surpriseFilters(baseFilters, tasteGraph) : baseFilters

  // Don't repeat the last few results, and honour "never suggest again".
  const recent = await store.recentSpins(body.userId, 5)
  const excludeIds = [
    ...new Set([
      ...recent.map((s) => s.selectedRestaurant).filter((id): id is string => Boolean(id)),
      ...(tasteGraph?.blocked ?? []),
    ]),
  ]

  const result = spin({ candidates, filters, mode, tasteGraph, excludeIds })

  if (!result.chosen) {
    // Re-run ignoring the recency exclusions before giving up — in a sparse
    // area those alone can empty the pool, and "nothing found" would be wrong.
    const retry = spin({
      candidates, filters, mode, tasteGraph,
      excludeIds: tasteGraph?.blocked ?? [],
    })

    if (!retry.chosen) {
      return NextResponse.json(
        {
          error: 'No restaurant matches those filters here.',
          eligibleCount: result.eligible.length,
          hint:
            result.eligible.length === 0
              ? 'Try widening the distance or clearing a filter.'
              : 'Nothing in range cleared our quality bar. Try a wider distance.',
        },
        { status: 404 },
      )
    }
    Object.assign(result, retry)
  }

  const chosen = result.chosen!

  await store.recordSpin({
    userId: body.userId,
    mode,
    filters,
    originLat: origin.lat,
    originLng: origin.lng,
    candidateCount: result.pool.length,
    poolThreshold: result.poolThreshold,
    selectedRestaurant: chosen.restaurant.id,
    selectionReason: result.reason,
  })

  return NextResponse.json({
    result: toResultDTO(chosen, result.chosenScore),
    why: toWhyDTO(chosen, tasteGraph),
    reel: result.reel.map((c) => ({
      id: c.restaurant.id,
      name: c.restaurant.name,
      cuisine: c.restaurant.cuisines[0] ?? '',
      artSeed: c.restaurant.id,
    })),
    meta: {
      locationLabel,
      mode,
      eligibleCount: result.eligible.length,
      poolSize: result.pool.length,
      poolThreshold: result.poolThreshold,
      selectionReason: result.reason,
      // So the UI can be honest about which sources are live.
      sources: sourceStatuses().map(({ source, live }) => ({ source, live })),
    },
  })
}

/**
 * CORS preflight. The iOS shell posts JSON from `capacitor://localhost`, which
 * makes every call cross-origin and non-simple, so the browser sends OPTIONS
 * first. Without a handler Next answers 405 and the real request never runs.
 * The headers themselves come from `next.config.ts`.
 */
export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204 })
}
