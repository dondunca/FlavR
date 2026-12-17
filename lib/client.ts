'use client'

import type { ResultDTO, WhyDTO } from '@/services/presentation'
import type { SearchFilters } from '@/services/restaurants/types'

/** Browser-side helpers: identity, haptics, and the spin call. */

/**
 * Where the API lives.
 *
 * On the web the app is served from the same origin as its API, so a relative
 * path is correct and `API_BASE` stays empty. Inside the iOS shell the web
 * layer is loaded from `capacitor://localhost`, which has no API of its own —
 * there the build bakes in the absolute origin of the deployed backend.
 *
 * Trailing slashes are trimmed so `${API_BASE}/api/spin` can never produce a
 * double slash, which some CDNs treat as a different, uncached path.
 */
const API_BASE = (process.env.NEXT_PUBLIC_API_BASE ?? '').replace(/\/+$/, '')

function apiUrl(path: string): string {
  return `${API_BASE}${path}`
}

const USER_KEY = 'roulette:user-id'

/**
 * Anonymous, device-local identity. No account, no email, no third-party id —
 * the taste graph is built only from what this device has told us.
 */
export function getUserId(): string {
  if (typeof window === 'undefined') return 'server'
  let id = localStorage.getItem(USER_KEY)
  if (!id) {
    id = `u_${crypto.randomUUID()}`
    localStorage.setItem(USER_KEY, id)
  }
  return id
}

/**
 * Haptics. `navigator.vibrate` is unsupported on iOS Safari, so this is a
 * progressive enhancement — the spin must feel right without it.
 */
export function haptic(pattern: number | number[]): void {
  if (typeof navigator === 'undefined') return
  try {
    navigator.vibrate?.(pattern)
  } catch {
    /* unsupported; the animation carries the feedback on its own */
  }
}

export const HAPTIC_TICK = 8
export const HAPTIC_LAND = [40, 30, 90]

export interface ReelCard {
  id: string
  name: string
  cuisine: string
  artSeed: string
}

export interface SpinResponse {
  result: ResultDTO
  why: WhyDTO
  reel: ReelCard[]
  meta: {
    locationLabel: string
    mode: 'roulette' | 'surprise'
    eligibleCount: number
    poolSize: number
    poolThreshold: number
    selectionReason: string
    sources: { source: string; live: boolean }[]
  }
}

export interface SpinError {
  error: string
  hint?: string
  available?: string[]
}

export async function requestSpin(params: {
  mode: 'roulette' | 'surprise'
  location?: string
  origin?: { lat: number; lng: number }
  radiusMeters: number | null
  filters: SearchFilters
}): Promise<SpinResponse> {
  const response = await fetch(apiUrl('/api/spin'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: getUserId(), ...params }),
  })

  const data = await response.json()
  if (!response.ok) throw Object.assign(new Error(data.error ?? 'Spin failed'), data)
  return data as SpinResponse
}

export async function sendFeedback(
  restaurantId: string,
  action: string,
  phase: 'reaction' | 'visit' = 'reaction',
): Promise<void> {
  await fetch(apiUrl('/api/feedback'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: getUserId(), restaurantId, action, phase }),
  })
}

/** Browser geolocation, resolved to null rather than throwing on refusal. */
export function currentPosition(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return resolve(null)
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { timeout: 8000, maximumAge: 300_000 },
    )
  })
}

const FILTER_KEY = 'roulette:filters'

/** Filters survive a reload so a returning user doesn't re-pick everything. */
export function saveFilters(state: unknown): void {
  try {
    sessionStorage.setItem(FILTER_KEY, JSON.stringify(state))
  } catch {
    /* private mode; not worth surfacing */
  }
}

export function loadFilters<T>(): T | null {
  try {
    const raw = sessionStorage.getItem(FILTER_KEY)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}
