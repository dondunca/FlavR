import { NextResponse } from 'next/server'
import { ensureCorpus } from '@/services/bootstrap'
import { buildTasteGraph } from '@/services/recommendation/tasteGraph'
import type { FeedbackAction, FeedbackPhase } from '@/services/db/types'

/**
 * Feedback capture and taste-graph update.
 *
 * The graph is rebuilt from the full event history on every write rather than
 * mutated in place, so it is always reproducible from stored events and can be
 * replayed after a weighting change.
 */

export const dynamic = 'force-dynamic'

const REACTIONS: FeedbackAction[] = ['love', 'like', 'dislike', 'never']
const VERDICTS: FeedbackAction[] = ['amazing', 'good', 'average', 'terrible']

export async function POST(request: Request) {
  let body: {
    userId?: string
    restaurantId?: string
    phase?: FeedbackPhase
    action?: FeedbackAction
  }

  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const { userId, restaurantId, phase = 'reaction', action } = body

  if (!userId || !restaurantId || !action) {
    return NextResponse.json(
      { error: 'userId, restaurantId and action are required.' },
      { status: 400 },
    )
  }

  const allowed = phase === 'visit' ? VERDICTS : REACTIONS
  if (!allowed.includes(action)) {
    return NextResponse.json(
      { error: `action "${action}" is not valid for phase "${phase}".`, allowed },
      { status: 400 },
    )
  }

  const { store } = await ensureCorpus()
  await store.ensureUser(userId)

  const restaurant = await store.getRestaurant(restaurantId)
  if (!restaurant) {
    return NextResponse.json({ error: 'Unknown restaurant.' }, { status: 404 })
  }

  await store.addFeedback({ userId, restaurantId, phase, action })

  const feedback = await store.listFeedback(userId)
  const all = await store.listScored('v1', 2000)
  const graph = buildTasteGraph(feedback, new Map(all.map((s) => [s.restaurant.id, s])))
  await store.putTasteGraph(userId, graph)

  return NextResponse.json({
    ok: true,
    tasteGraph: {
      sampleSize: graph.sampleSize,
      topCuisines: Object.entries(graph.cuisineAffinity)
        .filter(([, v]) => v > 0.2)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([cuisine, affinity]) => ({ cuisine, affinity: +affinity.toFixed(2) })),
      independencePreference: +graph.independencePreference.toFixed(2),
      hiddenGemPreference: +graph.hiddenGemPreference.toFixed(2),
      adventurousness: +graph.adventurousness.toFixed(2),
      favouriteDishes: graph.favouriteDishes.slice(0, 6),
      blockedCount: graph.blocked.length,
    },
  })
}

/** Returns the current taste graph — powers the "what Flavr knows" panel. */
export async function GET(request: Request) {
  const userId = new URL(request.url).searchParams.get('userId')
  if (!userId) return NextResponse.json({ error: 'userId is required.' }, { status: 400 })

  const { store } = await ensureCorpus()
  const graph = await store.getTasteGraph(userId)
  return NextResponse.json({ tasteGraph: graph })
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
