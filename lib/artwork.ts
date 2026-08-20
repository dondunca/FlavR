import { hashSeed, mulberry32 } from '@/services/rng'

/**
 * Deterministic cover art.
 *
 * Google Places Photos would supply real photography, but that needs a key.
 * Rather than ship grey placeholders, each restaurant gets its own generated
 * plate: a warm duotone field, layered organic blobs, and a cuisine glyph —
 * stable for a given restaurant, and distinct enough that the reel reads as a
 * stack of different places flying past.
 *
 * When a Google key is present, `photoUrl` is populated and this is unused.
 */

export interface Artwork {
  base: string
  accent: string
  highlight: string
  blobs: { cx: number; cy: number; r: number; fill: string; opacity: number }[]
  glyph: string
  rotation: number
}

/**
 * Warm, food-adjacent palettes. Every pairing is deliberately high-contrast so
 * white type stays legible over any of them without a scrim.
 */
const PALETTES: [string, string, string][] = [
  ['#7a1f0c', '#ff5027', '#ffb38a'], // chilli
  ['#123028', '#2f9e6a', '#a8e6c4'], // herb
  ['#3d2408', '#d9932f', '#f7d9a0'], // saffron
  ['#2a1338', '#8e4ec6', '#d9b8f0'], // aubergine
  ['#0f2a3d', '#2b83b8', '#a8d8f0'], // ocean
  ['#3b0f22', '#c9295e', '#f2a8c4'], // beetroot
  ['#2d2a08', '#b8b02b', '#ecebac'], // olive
  ['#331a06', '#b0521f', '#e8b48c'], // paprika
]

const GLYPHS: Record<string, string> = {
  italian: '🍝', japanese: '🍣', mexican: '🌮', thai: '🌶️', indian: '🍛',
  chinese: '🥟', korean: '🍲', french: '🥐', spanish: '🥘', greek: '🫒',
  vietnamese: '🍜', middle_eastern: '🫓', african: '🍲', british: '🥧',
  american: '🍔', mediterranean: '🐙', caribbean: '🍹', turkish: '🥙',
  portuguese: '🍤', peruvian: '🐟',
}

export function artworkFor(seed: string, cuisine?: string): Artwork {
  const rng = mulberry32(hashSeed(seed))
  const [base, accent, highlight] = PALETTES[hashSeed(seed) % PALETTES.length]

  // Overlapping blobs biased toward the upper area, so the restaurant name has
  // quieter ground to sit on at the bottom of the card. Radii are kept well
  // under the 100-unit viewBox — oversized blobs plus blur flatten the whole
  // plate into one wash and the artwork stops reading as designed.
  const count = 4 + Math.floor(rng() * 3)
  const blobs = Array.from({ length: count }, (_, i) => ({
    cx: 8 + rng() * 84,
    cy: 6 + rng() * 52,
    r: 9 + rng() * 17,
    fill: i % 3 === 0 ? highlight : accent,
    opacity: 0.45 + rng() * 0.45,
  }))

  return {
    base,
    accent,
    highlight,
    blobs,
    glyph: (cuisine && GLYPHS[cuisine]) || '🍽️',
    rotation: -12 + rng() * 24,
  }
}
