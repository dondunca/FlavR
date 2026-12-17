/**
 * Corpus snapshot builder: `npm run snapshot`
 *
 * Runs the full ingestion pipeline into memory and writes the finished corpus
 * to `data/snapshot.json`, which is committed and bundled into the deployment.
 *
 * This is what makes a database optional for a read-mostly deployment. The
 * pipeline is minutes of work — tiling, rate limits, per-restaurant analysis —
 * so it runs here, once, on a machine with no timeout, and the deployed app
 * only ever parses the result.
 *
 * `raw` source payloads are dropped by default: they are the bulk of the bytes
 * and only the admin dashboard's raw-data view reads them. Pass --with-raw to
 * keep them.
 *
 *   npm run snapshot
 *   npm run snapshot -- --with-raw
 */

import { writeFileSync, mkdirSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { LONDON_CENTRE, NEIGHBOURHOODS } from '@/data/seed/neighbourhoods'
import { MemoryStore, type CorpusSnapshot } from '@/services/db/memory'
import { ingest } from '@/services/restaurants/aggregate'
import { config, sourceStatuses } from '@/services/config'
import { defaultFilters } from '@/services/restaurants/types'
import { WEIGHTS_V1 } from '@/services/scoring/weights'

/**
 * Where to write.
 *
 * Defaults to the committed artifact. `--out=` exists because a trial run with
 * different settings will otherwise overwrite the real corpus with whatever it
 * happened to produce, and the only sign is a changed file — try a new radius
 * against a scratch path first.
 */
const OUT = resolve(process.cwd(), flagEarly('out') ?? 'data/snapshot.json')
function flagEarly(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit?.slice(name.length + 3)
}

const withRaw = process.argv.includes('--with-raw')
const live = process.argv.includes('--live')

/**
 * How much of London to take.
 *
 * The default 25km covers the whole city, which is right for the demo corpus
 * (no request budget to spend) and wrong for a live build: discovery finds
 * thousands of places and the budget runs out long before they are enriched,
 * so the coherence guard below rejects the result. A live snapshot wants a
 * radius small enough that the budget can enrich nearly everything it finds.
 *
 *   npm run snapshot -- --live --radius-km=4 --centre=51.5118,-0.1270
 */
const flag = flagEarly

const RADIUS_M = Math.round(Number(flag('radius-km') ?? 25) * 1000)
if (!Number.isFinite(RADIUS_M) || RADIUS_M <= 0) {
  console.error(`--radius-km must be a positive number, got ${flag('radius-km')}`)
  process.exit(1)
}

const centreFlag = flag('centre')
const CENTRE = centreFlag
  ? (() => {
      const [lat, lng] = centreFlag.split(',').map(Number)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        console.error(`--centre must be "lat,lng", got ${centreFlag}`)
        process.exit(1)
      }
      return { lat, lng }
    })()
  : LONDON_CENTRE

/**
 * Live ingestion is opt-in, and the flag exists because of a specific mistake.
 *
 * Adding a Google key to `.env.local` silently changed what this script
 * produced: a 4,027-restaurant corpus in which 3,854 live entries were
 * discovered but never enriched — the request budget stopped long before the
 * detail calls — while the 173 demo restaurants kept their full review text.
 * The result ranked demo data above real restaurants on evidence the real ones
 * had never been given, and it was 10MB of it.
 *
 * A build artifact must not change shape because of an environment variable.
 * Ask for live data explicitly, and take responsibility for the budget.
 */
if (!live) {
  process.env.GOOGLE_PLACES_API_KEY = ''
  process.env.YELP_API_KEY = ''
  process.env.REDDIT_CLIENT_ID = ''
  process.env.REDDIT_CLIENT_SECRET = ''
}

async function main() {
  console.log(`\nBuilding corpus snapshot (${live ? 'LIVE' : 'demo corpus'})`)
  console.log(
    `Area     : ${(RADIUS_M / 1000).toFixed(1)}km around ` +
      `${CENTRE.lat.toFixed(4)}, ${CENTRE.lng.toFixed(4)}`,
  )
  console.log(
    `Sources  : ${sourceStatuses().map((s) => `${s.source}${s.live ? '=live' : '=mock'}`).join(' ')}`,
  )
  console.log(
    `Budget   : ${config.ingest.requestBudget()} priced calls, ` +
      `${config.ingest.enrichLimit()} enrichments\n`,
  )

  const store = new MemoryStore()
  await store.init()
  await store.upsertNeighbourhoods(NEIGHBOURHOODS)

  const report = await ingest(
    store,
    { ...CENTRE, radiusMeters: RADIUS_M },
    defaultFilters(),
    // The snapshot is the whole product for a database-free deployment, so it
    // is built with the cost controls opened up rather than at demo defaults.
    { enrichLimit: Number.MAX_SAFE_INTEGER },
  )

  console.log(`  discovered : ${report.resolvedRestaurants}`)
  console.log(`  enriched   : ${report.enriched}`)
  console.log(`  scored     : ${report.scored}`)
  console.log(`  duration   : ${(report.durationMs / 1000).toFixed(1)}s\n`)

  // -- serialise ------------------------------------------------------------

  const scored = await store.listScored(WEIGHTS_V1.version, Number.MAX_SAFE_INTEGER)
  if (scored.length === 0) {
    console.error('Refusing to write an empty snapshot — the ingest produced nothing.')
    process.exit(1)
  }

  // A snapshot is only coherent if its restaurants were judged on comparable
  // evidence. Mixing enriched and unenriched entries produces a ranking that
  // measures how far the budget stretched rather than how good the cooking is.
  const withReviews = scored.filter(
    (s) => (s.restaurant.signals.google?.recentReviews?.length ?? 0) > 0,
  ).length
  const share = withReviews / scored.length

  if (share < 0.9) {
    console.error(
      `\nRefusing to write: only ${withReviews} of ${scored.length} restaurants ` +
        `(${(share * 100).toFixed(0)}%) have review text.\n\n` +
        'The rest were discovered but never enriched, so they are ranked on\n' +
        'evidence the enriched ones did not have to do without. Either raise\n' +
        'the budget:\n\n' +
        `  INGEST_REQUEST_BUDGET=${scored.length * 2} npm run snapshot -- --live\n\n` +
        'or narrow the area so the budget covers it properly.\n',
    )
    process.exit(1)
  }

  const restaurants = []
  const intelligence = []
  const scores = []
  const sources = []

  for (const entry of scored) {
    // `signals` is rebuilt from the source rows on load, exactly as the SQL
    // stores do it. Storing it on the restaurant too would duplicate the
    // largest field in the file and let the two copies drift.
    const { signals: _signals, ...restaurant } = entry.restaurant
    restaurants.push(restaurant)
    intelligence.push({ restaurantId: entry.restaurant.id, intelligence: entry.intelligence })
    scores.push({ restaurantId: entry.restaurant.id, score: entry.score })

    for (const s of await store.getSources(entry.restaurant.id)) {
      sources.push(withRaw ? s : { ...s, raw: null })
    }
  }

  const snapshot: CorpusSnapshot = {
    version: 1,
    generatedAt: new Date().toISOString(),
    weightsVersion: WEIGHTS_V1.version,
    neighbourhoods: await store.listNeighbourhoods(),
    restaurants: restaurants as CorpusSnapshot['restaurants'],
    intelligence,
    scores,
    sources,
  }

  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, JSON.stringify(snapshot))

  const mb = statSync(OUT).size / 1024 / 1024
  console.log(`Wrote ${OUT}`)
  console.log(
    `  ${restaurants.length} restaurants, ${sources.length} source records, ` +
      `${mb.toFixed(1)} MB${withRaw ? ' (with raw payloads)' : ''}\n`,
  )

  if (mb > 40) {
    console.log('  ⚠ Large for a serverless bundle. Re-run without --with-raw.\n')
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
