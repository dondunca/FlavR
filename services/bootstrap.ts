import { NEIGHBOURHOODS } from '@/data/seed/neighbourhoods'
import { config } from './config'
import { getStore } from './db'
import type { Store } from './db/types'
import { defaultFilters } from './restaurants/types'
import { ingest, type IngestReport } from './restaurants/aggregate'

/**
 * Corpus bootstrap.
 *
 * Runs the full ingestion pipeline the first time the app needs data, so
 * `npm run dev` is the only setup step. Memoized on a promise rather than a
 * boolean because Next dev serves requests concurrently — two simultaneous
 * spins would otherwise both trigger a full ingest.
 */

let bootstrapping: Promise<{ store: Store; report: IngestReport | null }> | null = null

/** Centre and radius covering every seeded London neighbourhood. */
const LONDON_WIDE = { lat: 51.5074, lng: -0.1278, radiusMeters: 25_000 }

export function ensureCorpus(): Promise<{ store: Store; report: IngestReport | null }> {
  if (bootstrapping) return bootstrapping

  bootstrapping = (async () => {
    const store = await getStore()
    await store.upsertNeighbourhoods(NEIGHBOURHOODS)

    const existing = await store.countRestaurants()
    if (existing > 0) return { store, report: null }

    // Lazy ingest is a local-development convenience only.
    //
    // A full ingest tiles the search area, waits on Reddit's rate limit, and
    // analyses every shortlisted restaurant — minutes of work against a
    // serverless timeout measured in seconds. Doing it inside a request would
    // produce a hung function and a half-written corpus, so a deployed
    // instance is told to seed properly instead.
    const driver = config.store.driver()
    if (driver !== 'sqlite') {
      throw new Error(
        'The corpus is empty. Fill it before serving traffic — ingestion is too ' +
          'slow to run inside a request:\n\n' +
          (driver === 'postgres'
            ? '  STORE_DRIVER=postgres DATABASE_URL=... npm run seed\n'
            : '  npm run snapshot   # then commit data/snapshot.json and redeploy\n'),
      )
    }

    const report = await ingest(store, LONDON_WIDE, defaultFilters())
    return { store, report }
  })()

  return bootstrapping
}

/** Forces a re-ingest — used by the admin dashboard after a manual correction. */
export async function reingest(): Promise<IngestReport> {
  const store = await getStore()
  await store.upsertNeighbourhoods(NEIGHBOURHOODS)
  const report = await ingest(store, LONDON_WIDE, defaultFilters())
  bootstrapping = Promise.resolve({ store, report })
  return report
}
