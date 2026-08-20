import { config } from '../config'
import type { Store } from './types'

export * from './types'
export { normalizeName } from './normalize'

const DB_PATH = process.env.SQLITE_PATH ?? '.data/roulette.db'

let instance: Store | null = null
let ready: Promise<Store> | null = null

/**
 * Process-wide store singleton.
 *
 * Next dev reloads modules per request, so the promise is memoized rather than
 * the raw instance — otherwise concurrent requests race on `init()`.
 */
export function getStore(): Promise<Store> {
  if (ready) return ready

  ready = (async () => {
    // Every driver loads dynamically so a Postgres deployment never pulls in
    // `node:sqlite` — which is not present on every Node runtime — and a local
    // SQLite run never pulls in `pg` or the corpus snapshot.
    const driver = config.store.driver()

    if (driver === 'postgres') {
      const url = config.store.databaseUrl()
      if (!url) {
        throw new Error(
          'STORE_DRIVER=postgres but DATABASE_URL is not set. Set the connection ' +
            'string, or unset STORE_DRIVER to fall back to the local default.',
        )
      }
      const { PostgresStore } = await import('./postgres')
      instance = new PostgresStore(url)
    } else if (driver === 'memory') {
      const [{ MemoryStore }, { loadSnapshot }] = await Promise.all([
        import('./memory'),
        import('./snapshot'),
      ])
      instance = new MemoryStore(loadSnapshot())
    } else {
      const { SqliteStore } = await import('./sqlite')
      instance = new SqliteStore(DB_PATH)
    }
    await instance.init()
    return instance
  })()

  return ready
}

/** Test hook — drops the memoized instance so a fresh store can be built. */
export function resetStore(): void {
  instance = null
  ready = null
}
