'use client'

import { artworkFor } from '@/lib/artwork'

/**
 * Generated cover art for a restaurant.
 *
 * Renders the real photo when one exists (live Google Places key) and falls
 * back to a deterministic generated plate otherwise, so a card never reads as
 * a missing image.
 */
export function RestaurantArt({
  seed,
  cuisine,
  photoUrl,
  className = '',
  showGlyph = true,
}: {
  seed: string
  cuisine?: string
  photoUrl?: string | null
  className?: string
  showGlyph?: boolean
}) {
  if (photoUrl) {
    return (
      // Remote host is unknown until a key is configured, so next/image's
      // domain allowlist can't be set ahead of time.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={photoUrl}
        alt=""
        className={`h-full w-full object-cover ${className}`}
        loading="lazy"
      />
    )
  }

  const art = artworkFor(seed, cuisine)
  const gradientId = `g-${seed.replace(/[^a-z0-9]/gi, '')}`

  return (
    <div className={`relative h-full w-full overflow-hidden ${className}`}>
      {/*
        `none` rather than `slice`: this component is used at wildly different
        aspect ratios (a tall hero, a square reel thumbnail), and slicing crops
        the composition down to a sliver of one blob, which reads as a flat
        smudge. Stretching turns the circles into ellipses — for abstract
        artwork that is a feature, and the whole composition always shows.
      */}
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="h-full w-full"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id={gradientId} cx="30%" cy="20%" r="90%">
            <stop offset="0%" stopColor={art.accent} stopOpacity="0.55" />
            <stop offset="100%" stopColor={art.base} stopOpacity="1" />
          </radialGradient>
          {/* Soft enough to blend, tight enough to keep distinct shapes. */}
          <filter id={`${gradientId}-blur`}>
            <feGaussianBlur stdDeviation="3.5" />
          </filter>
          {/* Grain, so the plate reads as printed rather than as a CSS gradient. */}
          <filter id={`${gradientId}-grain`}>
            <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" />
            <feColorMatrix type="saturate" values="0" />
          </filter>
        </defs>

        <rect width="100" height="100" fill={art.base} />
        <rect width="100" height="100" fill={`url(#${gradientId})`} />

        <g filter={`url(#${gradientId}-blur)`}>
          {art.blobs.map((b, i) => (
            <circle
              key={i}
              cx={b.cx}
              cy={b.cy}
              r={b.r}
              fill={b.fill}
              opacity={b.opacity}
            />
          ))}
        </g>

        <rect
          width="100"
          height="100"
          filter={`url(#${gradientId}-grain)`}
          opacity="0.18"
          style={{ mixBlendMode: 'overlay' }}
        />

        {/*
          Bottom scrim so overlaid type stays legible on every palette. The id
          is per-instance: the spin reel renders ~19 of these at once, and a
          shared `id="scrim"` is a duplicate-ID collision across the document.
        */}
        <defs>
          <linearGradient id={`${gradientId}-scrim`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0e0c0b" stopOpacity="0" />
            <stop offset="100%" stopColor="#0e0c0b" stopOpacity="0.85" />
          </linearGradient>
        </defs>
        <rect x="0" y="55" width="100" height="45" fill={`url(#${gradientId}-scrim)`} />
      </svg>

      {/*
        The glyph sits clear of the result screen's furniture: the back button
        is top-left, the score badge top-right, and the restaurant name runs
        along the bottom-left.
      */}
      {showGlyph && (
        <span
          className="pointer-events-none absolute bottom-24 right-5 select-none text-5xl opacity-70 drop-shadow-lg"
          style={{ transform: `rotate(${art.rotation}deg)` }}
          aria-hidden="true"
        >
          {art.glyph}
        </span>
      )}
    </div>
  )
}
