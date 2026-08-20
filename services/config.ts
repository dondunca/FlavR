/**
 * Single place that knows which credentials exist.
 *
 * Adapters ask `isLive()` rather than reading process.env directly, so the
 * live/mock decision is uniform, testable, and reportable to the UI.
 */

export interface SourceStatus {
  source: string
  live: boolean
  /** What to do about it, shown in the admin dashboard. */
  hint: string
}

const env = (k: string): string | null => {
  const v = process.env[k]
  return v && v.trim().length > 0 ? v.trim() : null
}

export const config = {
  google: {
    apiKey: () => env('GOOGLE_PLACES_API_KEY'),
    isLive: () => env('GOOGLE_PLACES_API_KEY') !== null,
  },
  yelp: {
    apiKey: () => env('YELP_API_KEY'),
    isLive: () => env('YELP_API_KEY') !== null,
  },
  reddit: {
    clientId: () => env('REDDIT_CLIENT_ID'),
    clientSecret: () => env('REDDIT_CLIENT_SECRET'),
    userAgent: () => env('REDDIT_USER_AGENT') ?? 'restaurant-roulette/0.1',
    isLive: () =>
      env('REDDIT_CLIENT_ID') !== null && env('REDDIT_CLIENT_SECRET') !== null,
  },
  anthropic: {
    apiKey: () => env('ANTHROPIC_API_KEY'),
    isLive: () => env('ANTHROPIC_API_KEY') !== null,
  },
  /**
   * Ingest cost controls. Both exist because Google Places bills per request:
   * the budget is a hard ceiling on priced calls, and the enrich limit caps how
   * many restaurants get the expensive top-tier detail call and LLM analysis.
   *
   * Defaults are deliberately conservative — a first live run should cost
   * pocket change, and raising the ceiling should be a decision, not a default.
   */
  ingest: {
    requestBudget: () => Number(env('INGEST_REQUEST_BUDGET') ?? 300),
    enrichLimit: () => Number(env('INGEST_ENRICH_LIMIT') ?? 200),
  },
  store: {
    /**
     * Explicit `STORE_DRIVER` always wins. Otherwise the default depends on
     * where we are: a serverless host has no writable disk, so SQLite cannot
     * be the fallback there — it would fail on the first write with an
     * unhelpful EROFS. A snapshot-backed memory store is the honest default
     * for a deployment nobody has given a database to yet.
     */
    driver: (): 'sqlite' | 'postgres' | 'memory' => {
      const explicit = env('STORE_DRIVER')
      if (explicit === 'postgres') return 'postgres'
      if (explicit === 'memory') return 'memory'
      if (explicit === 'sqlite') return 'sqlite'
      if (env('DATABASE_URL')) return 'postgres'
      return env('VERCEL') ? 'memory' : 'sqlite'
    },
    databaseUrl: () => env('DATABASE_URL'),
  },
  adminToken: () => env('ADMIN_TOKEN'),
}

/** Editorial has no single credential — it is a registry of small adapters. */
export function sourceStatuses(): SourceStatus[] {
  return [
    {
      source: 'google',
      live: config.google.isLive(),
      hint: 'Set GOOGLE_PLACES_API_KEY (Google Cloud → Places API (New) → API key, billing enabled)',
    },
    {
      source: 'yelp',
      live: config.yelp.isLive(),
      hint: 'Set YELP_API_KEY (yelp.com/developers/v3/manage_app)',
    },
    {
      source: 'reddit',
      live: config.reddit.isLive(),
      hint: 'Set REDDIT_CLIENT_ID + REDDIT_CLIENT_SECRET (reddit.com/prefs/apps → type: script)',
    },
    {
      source: 'editorial',
      live: false,
      hint: 'Curated public guide data. Plug licensed feeds into services/restaurants/editorial.ts',
    },
    {
      source: 'anthropic',
      live: config.anthropic.isLive(),
      hint: 'Set ANTHROPIC_API_KEY to swap the heuristic review analyzer for the LLM one',
    },
  ]
}

/** True when at least one restaurant source is serving real data. */
export function anySourceLive(): boolean {
  return config.google.isLive() || config.yelp.isLive() || config.reddit.isLive()
}
