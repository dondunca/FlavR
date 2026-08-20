/**
 * Seedable RNG.
 *
 * Used in two places that both need determinism:
 *   - corpus generation, so the demo data is stable across restarts
 *   - the weighted roulette, so selection distributions can be unit-tested
 */

/** mulberry32 — small, fast, good enough distribution for selection weighting. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** FNV-1a — turns a stable string key into a seed. */
export function hashSeed(key: string): number {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function rngFor(key: string): () => number {
  return mulberry32(hashSeed(key))
}

/** Uniform float in [min, max). */
export function between(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min)
}

export function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]
}

/** Shuffle a copy; never mutates the input. */
export function shuffle<T>(rng: () => number, items: readonly T[]): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

export const clamp = (v: number, min = 0, max = 1) => Math.min(max, Math.max(min, v))
