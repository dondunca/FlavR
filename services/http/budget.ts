/**
 * Request budget and persistent cache for paid APIs.
 *
 * Google Places bills per request, with the price set by how many fields you
 * ask for. Two things follow, and both are enforced here rather than trusted
 * to callers:
 *
 *   - A runaway loop must not be able to quietly spend money. Every priced
 *     call goes through `spend()`, which throws once the ceiling is reached.
 *   - Re-ingesting must not re-buy data that has not changed. Responses are
 *     cached on disk with a TTL, so a second ingest of the same area costs
 *     nothing.
 */

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Serverless filesystems are read-only apart from the temp directory, so a
 * repo-relative cache path silently never caches in production. `/tmp` is
 * per-instance and short-lived, but still worth having: one ingest makes many
 * repeated calls, and those dedupe within the run.
 */
const CACHE_DIR =
  process.env.HTTP_CACHE_DIR ??
  (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
    ? join(tmpdir(), 'roulette-http-cache')
    : '.data/http-cache')

/** Priced calls are worth caching for a long time; restaurant data moves slowly. */
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000

export class BudgetExceededError extends Error {
  constructor(
    readonly spent: number,
    readonly limit: number,
    readonly label: string,
  ) {
    super(
      `Request budget exhausted for ${label}: ${spent}/${limit} priced calls. ` +
        `Raise the limit deliberately (INGEST_REQUEST_BUDGET) rather than by accident.`,
    )
    this.name = 'BudgetExceededError'
  }
}

export class RequestBudget {
  private spent = 0
  private cacheHits = 0

  constructor(
    readonly limit: number,
    readonly label = 'ingest',
  ) {}

  /** Records one billable call, or throws if that would exceed the ceiling. */
  spend(cost = 1): void {
    if (this.spent + cost > this.limit) {
      throw new BudgetExceededError(this.spent + cost, this.limit, this.label)
    }
    this.spent += cost
  }

  /** True when another billable call is affordable — lets callers stop early. */
  canAfford(cost = 1): boolean {
    return this.spent + cost <= this.limit
  }

  recordCacheHit(): void {
    this.cacheHits++
  }

  get stats() {
    return { spent: this.spent, limit: this.limit, cacheHits: this.cacheHits }
  }
}

function cachePath(key: string): string {
  const hash = createHash('sha256').update(key).digest('hex')
  return join(CACHE_DIR, `${hash}.json`)
}

interface CacheEntry<T> {
  storedAt: number
  value: T
}

export function readCache<T>(key: string, ttlMs = DEFAULT_TTL_MS): T | null {
  try {
    const path = cachePath(key)
    if (!existsSync(path)) return null
    const entry = JSON.parse(readFileSync(path, 'utf8')) as CacheEntry<T>
    if (Date.now() - entry.storedAt > ttlMs) return null
    return entry.value
  } catch {
    return null
  }
}

export function writeCache<T>(key: string, value: T): void {
  try {
    mkdirSync(CACHE_DIR, { recursive: true })
    const entry: CacheEntry<T> = { storedAt: Date.now(), value }
    writeFileSync(cachePath(key), JSON.stringify(entry))
  } catch {
    // A cache that cannot be written is a performance problem, not a
    // correctness one — never fail an ingest over it.
  }
}

export function clearCache(): void {
  rmSync(CACHE_DIR, { recursive: true, force: true })
}

/**
 * Cache-then-spend wrapper.
 *
 * The ordering is the point: a cache hit costs nothing and is never charged
 * against the budget, so re-running an ingest after a code change is free.
 */
export async function pricedFetch<T>(
  params: {
    key: string
    budget: RequestBudget
    cost?: number
    ttlMs?: number
  },
  perform: () => Promise<T>,
): Promise<T> {
  const cached = readCache<T>(params.key, params.ttlMs)
  if (cached !== null) {
    params.budget.recordCacheHit()
    return cached
  }

  params.budget.spend(params.cost ?? 1)
  const value = await perform()
  writeCache(params.key, value)
  return value
}
