'use client'

import { motion } from 'framer-motion'
import { useState } from 'react'
import { RestaurantArt } from './RestaurantArt'
import { WhySheet } from './WhySheet'
import { haptic, sendFeedback, type SpinResponse } from '@/lib/client'

/**
 * The result.
 *
 * One restaurant, presented like a magazine cover: full-bleed art, the name
 * set enormous in the display serif, and exactly three intelligence chips.
 * Deliberately no list of alternatives — the entire product promise is that
 * the deciding is done.
 */

const REACTIONS = [
  { action: 'love', icon: '❤️', label: 'Love this' },
  { action: 'like', icon: '👍', label: 'Looks good' },
  { action: 'dislike', icon: '👎', label: 'Not for me' },
  { action: 'never', icon: '🚫', label: 'Never again' },
] as const

const VERDICTS = [
  { action: 'amazing', icon: '🔥', label: 'Amazing' },
  { action: 'good', icon: '🙂', label: 'Good' },
  { action: 'average', icon: '😐', label: 'Average' },
  { action: 'terrible', icon: '💀', label: 'Never again' },
] as const

export function ResultView({
  data,
  onSpinAgain,
  onBack,
}: {
  data: SpinResponse
  onSpinAgain: (opts?: { reject?: string }) => void
  onBack: () => void
}) {
  const { result, why, meta } = data
  const [whyOpen, setWhyOpen] = useState(false)
  const [reaction, setReaction] = useState<string | null>(null)
  const [verdict, setVerdict] = useState<string | null>(null)

  async function react(action: string) {
    haptic(12)
    setReaction(action)
    await sendFeedback(result.id, action)
    // "Never suggest again" is also a request to move on immediately.
    if (action === 'never') onSpinAgain({ reject: result.id })
  }

  async function rate(action: string) {
    haptic(12)
    setVerdict(action)
    await sendFeedback(result.id, action, 'visit')
  }

  return (
    <>
      {/* Transform-only entrance, so the result is never invisible. */}
      <div className="nudge-up safe-bottom min-h-dvh" style={{ ["--pad-bottom" as string]: "2.5rem" }}>
        {/* --- cover ---------------------------------------------------- */}
        <div className="relative h-[52dvh] min-h-[340px] w-full">
          <RestaurantArt
            seed={result.artSeed}
            cuisine={result.cuisines[0]?.toLowerCase()}
            photoUrl={result.photoUrl}
          />

          <button
            onClick={onBack}
            className="absolute left-4 top-4 z-10 rounded-full border border-white/15 bg-black/40 px-4 py-2 text-sm backdrop-blur"
            aria-label="Back to filters"
          >
            ← Filters
          </button>

          {/*
            Score badge, set as a stamp over the artwork. Deliberately a CSS
            transform animation rather than a JS opacity fade — this is the
            headline number and it must be on screen even if no animation ever
            runs.
          */}
          <div className="stamp-in absolute right-4 top-4 z-20 flex h-20 w-20 flex-col items-center justify-center rounded-full border-2 border-[var(--color-chilli)] bg-[var(--color-ink)]/90 shadow-xl backdrop-blur">
            <span className="display text-3xl leading-none text-[var(--color-chilli)]">
              {result.rouletteScore}
            </span>
            <span className="data text-[0.55rem] tracking-widest text-[var(--color-muted)]">
              /100
            </span>
          </div>

          {/* Name overlaps the artwork's lower edge, magazine-cover style. */}
          <div className="absolute inset-x-0 bottom-0 translate-y-4 px-5">
            <p className="eyebrow mb-2">
              {result.cuisines.slice(0, 2).join(' · ') || 'Restaurant'} · {result.priceLabel}
            </p>
            <h1 className="display text-[clamp(2.75rem,13vw,4.5rem)] text-[var(--color-cream)] drop-shadow-2xl">
              {result.name}
            </h1>
          </div>
        </div>

        <div className="mx-auto max-w-[var(--page-max)] px-5 pt-10">
          {/* --- facts row --------------------------------------------- */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <span className="data text-sm">
              🚶 {result.walkingMinutes} min · {result.distanceLabel}
            </span>
            {result.rating !== null && (
              <span className="data text-sm">
                ★ {result.rating.toFixed(1)}
                {result.reviewCount !== null && (
                  <span className="text-[var(--color-muted)]">
                    {' '}
                    ({result.reviewCount.toLocaleString()})
                  </span>
                )}
              </span>
            )}
          </div>

          {/* --- the pitch ---------------------------------------------- */}
          <p className="mt-6 text-lg leading-relaxed text-[var(--color-cream-dim)]">
            {result.explanation}
          </p>

          {/* --- three chips -------------------------------------------- */}
          <div className="mt-6 flex flex-wrap gap-2">
            {result.chips.map((chip, i) => (
              <span
                key={chip.label}
                className="nudge-up rounded-full border border-[var(--color-ink-edge)] bg-[var(--color-ink-raised)] px-3.5 py-2 text-sm"
                style={{ animationDelay: `${i * 80}ms` }}
              >
                <span className="mr-1.5">{chip.icon}</span>
                {chip.label}
              </span>
            ))}
          </div>

          <button
            onClick={() => setWhyOpen(true)}
            className="mt-6 w-full rounded-2xl border border-dashed border-[var(--color-ink-edge)] py-3.5 text-sm text-[var(--color-cream-dim)] transition-colors hover:border-[var(--color-chilli)] hover:text-[var(--color-cream)]"
          >
            Why did Flavr pick this? →
          </button>

          {/* --- actions ------------------------------------------------ */}
          <div className="mt-8 grid grid-cols-2 gap-3">
            <a
              href={result.mapsUrl}
              target="_blank"
              rel="noreferrer"
              className="rounded-2xl bg-[var(--color-cream)] py-4 text-center font-semibold text-[var(--color-ink)] transition-transform active:scale-95"
            >
              Take me there
            </a>
            {result.menuUrl ? (
              <a
                href={result.menuUrl}
                target="_blank"
                rel="noreferrer"
                className="rounded-2xl border border-[var(--color-ink-edge)] py-4 text-center font-semibold transition-transform active:scale-95"
              >
                View menu
              </a>
            ) : (
              <a
                href={`https://www.google.com/search?q=${encodeURIComponent(`${result.name} London menu`)}`}
                target="_blank"
                rel="noreferrer"
                className="rounded-2xl border border-[var(--color-ink-edge)] py-4 text-center font-semibold transition-transform active:scale-95"
              >
                View menu
              </a>
            )}
          </div>

          <button
            onClick={() => onSpinAgain()}
            className="cta mt-4"
            aria-label="Spin again for a different restaurant"
          >
            <span className="display text-3xl tracking-tight" aria-hidden="true">
              🎲 Spin again
            </span>
          </button>

          <div className="rule my-9" />

          {/* --- feedback ----------------------------------------------- */}
          <section>
            <p className="eyebrow mb-3">What do you reckon?</p>
            <div className="grid grid-cols-4 gap-2">
              {REACTIONS.map((r) => (
                <button
                  key={r.action}
                  onClick={() => react(r.action)}
                  data-selected={reaction === r.action}
                  className="chip flex flex-col items-center gap-1 !px-2 !py-3"
                  aria-pressed={reaction === r.action}
                >
                  <span className="text-xl">{r.icon}</span>
                  <span className="text-[0.65rem] leading-tight">{r.label}</span>
                </button>
              ))}
            </div>

            {reaction && reaction !== 'never' && (
              <motion.div
                className="mt-6"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
              >
                <p className="eyebrow mb-3">Been already? Was Flavr right?</p>
                <div className="grid grid-cols-4 gap-2">
                  {VERDICTS.map((v) => (
                    <button
                      key={v.action}
                      onClick={() => rate(v.action)}
                      data-selected={verdict === v.action}
                      className="chip flex flex-col items-center gap-1 !px-2 !py-3"
                      aria-pressed={verdict === v.action}
                    >
                      <span className="text-xl">{v.icon}</span>
                      <span className="text-[0.65rem] leading-tight">{v.label}</span>
                    </button>
                  ))}
                </div>
                {verdict && (
                  <p className="mt-3 text-xs text-[var(--color-muted)]">
                    Noted — that shifts what Flavr picks for you next time.
                  </p>
                )}
              </motion.div>
            )}
          </section>

          {/* --- provenance --------------------------------------------- */}
          <p className="data mt-10 text-[0.65rem] leading-relaxed text-[var(--color-muted)]">
            Drawn from {meta.poolSize} restaurant{meta.poolSize === 1 ? '' : 's'} scoring{' '}
            {Math.round(meta.poolThreshold)}+ within range of {meta.locationLabel}
            {meta.selectionReason === 'serendipity' && ' · surfaced by the serendipity draw'}.
          </p>
        </div>
      </div>

      <WhySheet why={why} open={whyOpen} onClose={() => setWhyOpen(false)} />
    </>
  )
}
