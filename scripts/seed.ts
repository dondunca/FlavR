/**
 * One-off corpus seed: `npm run seed`
 *
 * Runs the full ingestion pipeline from your machine and writes to whatever
 * DATABASE_URL points at — including a production Postgres.
 *
 * This exists because ingestion cannot run inside a serverless request. A full
 * ingest tiles the search area, waits on Reddit's rate limit, and analyses
 * every shortlisted restaurant; that is minutes of work against a function
 * timeout measured in seconds. Seeding is an operator action, not a user one.
 *
 *   npm run seed                      # local SQLite
 *   npm run seed -- --area soho       # one neighbourhood
 *   STORE_DRIVER=postgres DATABASE_URL=... npm run seed
 */

import { NEIGHBOURHOODS, NEIGHBOURHOOD_BY_ID, LONDON_CENTRE } from '@/data/seed/neighbourhoods'
import { getStore } from '@/services/db'
import { ingest } from '@/services/restaurants/aggregate'
import { config, sourceStatuses } from '@/services/config'
import { defaultFilters } from '@/services/restaurants/types'

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`)
  return i > -1 ? process.argv[i + 1] : undefined
}

async function main() {
  const areaId = arg('area')
  const radius = Number(arg('radius') ?? (areaId ? 2000 : 25_000))
  const budget = arg('budget') ? Number(arg('budget')) : undefined
  const enrich = arg('enrich') ? Number(arg('enrich')) : undefined

  const area = areaId
    ? (() => {
        const n = NEIGHBOURHOOD_BY_ID.get(areaId)
        if (!n) {
          console.error(
            `Unknown area "${areaId}". Known: ${[...NEIGHBOURHOOD_BY_ID.keys()].join(', ')}`,
          )
          process.exit(1)
        }
        return { lat: n.lat, lng: n.lng, radiusMeters: radius }
      })()
    : { ...LONDON_CENTRE, radiusMeters: radius }

  console.log(`\nStore    : ${config.store.driver()}`)
  console.log(`Area     : ${areaId ?? 'all London'} (${radius}m)`)
  console.log(
    `Budget   : ${budget ?? config.ingest.requestBudget()} priced calls, ` +
      `${enrich ?? config.ingest.enrichLimit()} enrichments`,
  )
  console.log(
    `Sources  : ${sourceStatuses().map((s) => `${s.source}${s.live ? '=live' : '=mock'}`).join(' ')}\n`,
  )

  const store = await getStore()
  await store.upsertNeighbourhoods(NEIGHBOURHOODS)

  const report = await ingest(store, area, defaultFilters(), {
    requestBudget: budget,
    enrichLimit: enrich,
  })

  console.log('Done.')
  console.log(`  discovered : ${report.resolvedRestaurants}`)
  console.log(`  enriched   : ${report.enriched}`)
  console.log(`  scored     : ${report.scored}`)
  console.log(
    `  requests   : ${report.requests.spent}/${report.requests.limit} priced` +
      ` (${report.requests.cacheHits} cache hits)`,
  )
  if (report.budgetExhausted) {
    console.log('\n  ⚠ Budget was exhausted — coverage is partial.')
    console.log('    Re-run to continue: cached calls are free, so it picks up cheaply.')
  }
  console.log(`  duration   : ${(report.durationMs / 1000).toFixed(1)}s\n`)

  const total = await store.countRestaurants()
  console.log(`Corpus now holds ${total} restaurants.\n`)

  // Postgres pools keep the process alive.
  await (store as { close?: () => Promise<void> }).close?.()
  process.exit(0)
}

main().catch((error) => {
  console.error('\nSeed failed:', error instanceof Error ? error.message : error)
  process.exit(1)
})
