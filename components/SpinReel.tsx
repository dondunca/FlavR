'use client'

import { motion } from 'framer-motion'
import { useEffect, useRef } from 'react'
import { RestaurantArt } from './RestaurantArt'
import { HAPTIC_LAND, HAPTIC_TICK, haptic, type ReelCard } from '@/lib/client'

/**
 * The spin.
 *
 * Cards fly upward past a fixed window and decelerate onto the winner over
 * ~1.6s. The deceleration is the whole trick: a linear stop feels like a
 * loading spinner, an ease-out feels like a wheel losing momentum. Haptic
 * ticks fire on a decaying schedule that matches the visual slowdown, so the
 * phone and the screen agree about what is happening.
 *
 * The reel shows real eligible candidates, not filler — what whips past is
 * genuinely what you could have got.
 */

const CARD_HEIGHT = 168
const DURATION_MS = 1600

export function SpinReel({
  cards,
  onSettled,
}: {
  cards: ReelCard[]
  onSettled: () => void
}) {
  const settled = useRef(false)

  // The winner is the last card; land it in the window.
  const distance = Math.max(0, (cards.length - 1) * CARD_HEIGHT)

  useEffect(() => {
    settled.current = false

    // Ticks on a decaying cadence: frequent while the reel is fast, sparse as
    // it slows. Scheduled up front rather than driven by animation frames so
    // it stays in sync even if the main thread stutters.
    const timers: ReturnType<typeof setTimeout>[] = []
    let elapsed = 0
    let gap = 55
    while (elapsed < DURATION_MS - 120) {
      timers.push(setTimeout(() => haptic(HAPTIC_TICK), elapsed))
      elapsed += gap
      gap *= 1.22 // matches the ease-out curve
    }

    const landing = setTimeout(() => {
      if (settled.current) return
      settled.current = true
      haptic(HAPTIC_LAND)
      onSettled()
    }, DURATION_MS)

    return () => {
      timers.forEach(clearTimeout)
      clearTimeout(landing)
    }
  }, [cards, onSettled])

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-5">
      <p className="eyebrow mb-6 animate-pulse">Consulting the locals…</p>

      <div
        className="relative w-full overflow-hidden rounded-3xl border border-[var(--color-ink-edge)] bg-[var(--color-ink-raised)]"
        style={{ height: CARD_HEIGHT }}
      >
        {/* Feathered edges so cards enter and leave rather than pop. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-12 bg-gradient-to-b from-[var(--color-ink)] to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-12 bg-gradient-to-t from-[var(--color-ink)] to-transparent" />

        <motion.div
          initial={{ y: 0 }}
          animate={{ y: -distance }}
          transition={{
            duration: DURATION_MS / 1000,
            // Long, slow tail — the wheel running out of momentum.
            ease: [0.12, 0.78, 0.15, 1],
          }}
        >
          {cards.map((card, i) => (
            <div
              key={`${card.id}-${i}`}
              className="flex items-center gap-4 px-4"
              style={{ height: CARD_HEIGHT }}
            >
              <div className="h-28 w-28 shrink-0 overflow-hidden rounded-2xl">
                <RestaurantArt seed={card.artSeed} cuisine={card.cuisine} showGlyph={false} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="display truncate text-3xl text-[var(--color-cream)]">
                  {card.name}
                </p>
                <p className="eyebrow mt-2">{card.cuisine.replace(/_/g, ' ')}</p>
              </div>
            </div>
          ))}
        </motion.div>

        {/* Selection line — the thing the reel lands against. */}
        <div className="pointer-events-none absolute inset-x-0 top-1/2 z-20 h-px -translate-y-1/2 bg-[var(--color-chilli)] opacity-30" />
      </div>

      <div className="mt-8 flex gap-1.5" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="h-1.5 w-1.5 rounded-full bg-[var(--color-chilli)]"
            style={{ animation: `rise 0.7s ${i * 0.15}s ease-in-out infinite alternate` }}
          />
        ))}
      </div>
    </div>
  )
}
