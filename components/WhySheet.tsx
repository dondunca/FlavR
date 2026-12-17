'use client'

import { AnimatePresence, motion } from 'framer-motion'
import type { WhyDTO } from '@/services/presentation'

/**
 * "Why did Flavr pick this?"
 *
 * Shows the actual decomposition — the stored per-component contributions and
 * penalties, not a re-derivation — so the explanation cannot drift from the
 * score it explains. If the engine is going to override the user's judgement
 * about where to eat, it owes them a legible account of why.
 */

const SOURCE_LABEL: Record<string, string> = {
  michelin_star: 'Michelin Guide',
  michelin_bib: 'Bib Gourmand',
  michelin_selected: 'Michelin Selected',
  timeout: 'Time Out',
  eater: 'Eater London',
  infatuation: 'The Infatuation',
  guardian: 'The Guardian',
  standard: 'Evening Standard',
  local_blog: 'Local blog',
  award: 'Award',
}

function Bar({ label, value, tone = 'chilli' }: { label: string; value: number; tone?: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-[var(--color-cream-dim)]">{label}</span>
        <span className="data text-sm text-[var(--color-cream)]">{value}</span>
      </div>
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-[var(--color-ink-edge)]">
        <motion.div
          className="h-full rounded-full"
          style={{ background: `var(--color-${tone})` }}
          initial={{ width: 0 }}
          animate={{ width: `${Math.max(0, Math.min(100, value))}%` }}
          transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
        />
      </div>
    </div>
  )
}

/**
 * Marks a source row whose numbers were generated rather than fetched. The
 * home screen carries the corpus-wide disclosure, but this sheet is where the
 * figures are actually read, and a number is only as honest as the label next
 * to it.
 */
function DemoTag() {
  return (
    <span className="data ml-2 rounded-full border border-[var(--color-ink-edge)] px-2 py-0.5 align-middle text-[0.6rem] uppercase tracking-wider text-[var(--color-gold)]">
      demo
    </span>
  )
}

export function WhySheet({
  why,
  open,
  onClose,
}: {
  why: WhyDTO
  open: boolean
  onClose: () => void
}) {
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            className="fixed inset-0 z-40 bg-black/70 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />

          <motion.div
            className="fixed inset-x-0 bottom-0 z-50 max-h-[88dvh] overflow-y-auto rounded-t-3xl border-t border-[var(--color-ink-edge)] bg-[var(--color-ink-raised)]"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 32, stiffness: 320 }}
            role="dialog"
            aria-label="Why Flavr picked this restaurant"
          >
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[var(--color-ink-edge)] bg-[var(--color-ink-raised)]/95 px-5 py-4 backdrop-blur">
              <h2 className="display text-2xl">Why this one?</h2>
              <button
                onClick={onClose}
                className="chip"
                aria-label="Close explanation"
              >
                Close
              </button>
            </div>

            <div className="safe-bottom space-y-8 px-5 pt-6" style={{ ["--pad-bottom" as string]: "3rem" }}>
              {/* --- headline number --- */}
              <div className="flex items-end gap-4">
                <div>
                  <p className="eyebrow">Flavr Score</p>
                  <p className="display mt-1 text-6xl text-[var(--color-chilli)]">
                    {why.rouletteScore}
                    <span className="text-2xl text-[var(--color-muted)]">/100</span>
                  </p>
                </div>
                <p className="data mb-2 text-xs leading-relaxed text-[var(--color-muted)]">
                  {why.baseScore} base
                  {why.penalties.length > 0 && (
                    <>
                      <br />
                      {why.penalties.reduce((a, p) => a + p.points, 0).toFixed(0)} penalties
                    </>
                  )}
                </p>
              </div>

              {/* --- what each source says --- */}
              <section>
                <p className="eyebrow mb-3">What each source says</p>
                <div className="space-y-3">
                  {why.sources.google && (
                    <div className="flex items-baseline justify-between">
                      <span className="text-sm text-[var(--color-cream-dim)]">
                        Google
                        {why.sources.google.demo && <DemoTag />}
                      </span>
                      <span className="data text-sm">
                        {why.sources.google.rating.toFixed(1)} ★ ·{' '}
                        {why.sources.google.reviewCount.toLocaleString()} reviews
                      </span>
                    </div>
                  )}
                  {why.sources.yelp && (
                    <div className="flex items-baseline justify-between">
                      <span className="text-sm text-[var(--color-cream-dim)]">
                        Yelp
                        {why.sources.yelp!.demo && <DemoTag />}
                      </span>
                      <span className="data text-sm">
                        {why.sources.yelp.rating.toFixed(1)} ★ ·{' '}
                        {why.sources.yelp.reviewCount.toLocaleString()} reviews
                      </span>
                    </div>
                  )}
                  {why.sources.reddit && (
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-sm text-[var(--color-cream-dim)]">
                        Reddit
                        {why.sources.reddit!.demo && <DemoTag />}
                      </span>
                      <span className="data text-right text-sm">
                        {why.sources.reddit.organicMentions} organic mention
                        {why.sources.reddit.organicMentions === 1 ? '' : 's'}
                        <br />
                        <span className="text-xs text-[var(--color-muted)]">
                          {why.sources.reddit.distinctRecommenders} distinct people
                        </span>
                      </span>
                    </div>
                  )}
                  {why.sources.reddit && why.sources.reddit.quotes.length > 0 && (
                    <ul className="space-y-2 pt-1">
                      {why.sources.reddit.quotes.map((q) => (
                        <li
                          key={q.permalink}
                          className="border-l border-[var(--color-muted)] pl-3"
                        >
                          <p className="text-xs leading-relaxed text-[var(--color-cream-dim)]">
                            &ldquo;{q.excerpt}&rdquo;
                          </p>
                          <p className="mt-1 text-[11px] text-[var(--color-muted)]">
                            <a
                              href={q.permalink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline underline-offset-2"
                            >
                              r/{q.subreddit} · {q.threadTitle}
                            </a>
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                  {why.sources.editorial.length > 0 && (
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-sm text-[var(--color-cream-dim)]">Editorial</span>
                      <span className="text-right text-sm text-[var(--color-cream)]">
                        {why.sources.editorial
                          .slice(0, 3)
                          .map((m) => SOURCE_LABEL[m.source] ?? m.source)
                          .join(' · ')}
                      </span>
                    </div>
                  )}
                </div>
              </section>

              <div className="rule" />

              {/* --- attributes --- */}
              <section className="space-y-4">
                <p className="eyebrow">Intelligence breakdown</p>
                {why.attributes.map((a) => (
                  <Bar key={a.label} label={a.label} value={a.value} />
                ))}
              </section>

              <div className="rule" />

              {/* --- what moved the number --- */}
              <section>
                <p className="eyebrow mb-3">What moved the score</p>
                <div className="space-y-3">
                  {why.positive.map((s) => (
                    <div key={s.label} className="flex gap-3">
                      <span className="data w-12 shrink-0 text-sm text-[var(--color-mint)]">
                        +{s.points.toFixed(1)}
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm text-[var(--color-cream)]">{s.label}</p>
                        <p className="mt-0.5 text-xs leading-relaxed text-[var(--color-muted)]">
                          {s.detail}
                        </p>
                      </div>
                    </div>
                  ))}
                  {why.negative.map((s) => (
                    <div key={s.label} className="flex gap-3">
                      <span className="data w-12 shrink-0 text-sm text-[var(--color-chilli)]">
                        {s.points.toFixed(1)}
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm text-[var(--color-cream)]">{s.label}</p>
                        <p className="mt-0.5 text-xs leading-relaxed text-[var(--color-muted)]">
                          {s.detail}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {why.personalisation && (
                <>
                  <div className="rule" />
                  <section>
                    <p className="eyebrow mb-2">Your taste</p>
                    <p className="text-sm leading-relaxed text-[var(--color-cream-dim)]">
                      {why.personalisation}
                    </p>
                  </section>
                </>
              )}

              <p className="data pt-2 text-[0.65rem] leading-relaxed text-[var(--color-muted)]">
                Analysed by the {why.analyzer === 'llm' ? 'LLM' : 'deterministic heuristic'}{' '}
                review engine. Weights v1.
              </p>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}
