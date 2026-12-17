'use client'

import { AnimatePresence, motion } from 'framer-motion'
import { useCallback, useEffect, useState } from 'react'
import { ResultView } from '@/components/ResultView'
import { SpinReel } from '@/components/SpinReel'
import {
  currentPosition,
  haptic,
  loadFilters,
  requestSpin,
  saveFilters,
  type SpinResponse,
} from '@/lib/client'
import { NEIGHBOURHOOD_BY_ID, NEIGHBOURHOOD_GROUPS } from '@/data/seed/neighbourhoods'
import {
  CUISINES,
  DEFAULT_CHAIN_ELIGIBILITY,
  type ChainTier,
  type Cuisine,
  type PriceLevel,
  type SearchFilters,
  type Vibe,
} from '@/services/restaurants/types'

/**
 * Home.
 *
 * The brief is emphatic that this screen stays simple, so everything beyond
 * the four core questions — optional filters, the adventure slider, chain
 * settings — is collapsed by default. What you see on load is: where, how far,
 * what, how much, and one enormous button.
 */

const DISTANCES: { label: string; meters: number | null }[] = [
  { label: '500 m', meters: 500 },
  { label: '1 km', meters: 1000 },
  { label: '2 km', meters: 2000 },
  { label: '5 km', meters: 5000 },
  { label: '10 km', meters: 10_000 },
  { label: 'Anywhere', meters: null },
]

const BUDGETS: { label: string; level: PriceLevel | null }[] = [
  { label: '£', level: 1 },
  { label: '££', level: 2 },
  { label: '£££', level: 3 },
  { label: '££££', level: 4 },
  { label: 'Any', level: null },
]

const VIBES: { id: Vibe; label: string }[] = [
  { id: 'date_night', label: 'Date night' },
  { id: 'casual', label: 'Casual' },
  { id: 'quick_bite', label: 'Quick bite' },
  { id: 'groups', label: 'Groups' },
  { id: 'outdoor_seating', label: 'Outdoor seating' },
  { id: 'vegetarian_friendly', label: 'Vegetarian friendly' },
  { id: 'vegan_friendly', label: 'Vegan friendly' },
  { id: 'unusual', label: 'Something unusual' },
]

/** Driven off the real data, so the picker can never drift from the corpus. */
const AREA_GROUPS = NEIGHBOURHOOD_GROUPS.map((g) => ({
  label: g.label,
  places: g.ids
    .map((id) => NEIGHBOURHOOD_BY_ID.get(id))
    .filter((n): n is NonNullable<typeof n> => Boolean(n)),
}))

interface UiState {
  location: string
  useCurrentLocation: boolean
  radiusMeters: number | null
  cuisines: Cuisine[]
  priceLevels: PriceLevel[]
  openNow: boolean
  hiddenGemsOnly: boolean
  vibes: Vibe[]
  adventure: number
  chainEligibility: Record<ChainTier, boolean>
}

const INITIAL: UiState = {
  location: 'Soho',
  useCurrentLocation: false,
  radiusMeters: 2000,
  cuisines: [],
  priceLevels: [],
  openNow: false,
  hiddenGemsOnly: false,
  vibes: [],
  adventure: 0.35,
  chainEligibility: { ...DEFAULT_CHAIN_ELIGIBILITY },
}

type Phase = 'idle' | 'spinning' | 'result'

export default function Home() {
  const [ui, setUi] = useState<UiState>(INITIAL)
  const [phase, setPhase] = useState<Phase>('idle')
  const [pending, setPending] = useState<SpinResponse | null>(null)
  const [shown, setShown] = useState<SpinResponse | null>(null)
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null)
  const [showOptional, setShowOptional] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const saved = loadFilters<UiState>()
    if (saved) setUi({ ...INITIAL, ...saved })
  }, [])

  useEffect(() => {
    saveFilters(ui)
  }, [ui])

  const set = <K extends keyof UiState>(key: K, value: UiState[K]) =>
    setUi((prev) => ({ ...prev, [key]: value }))

  const toggle = <T,>(list: T[], value: T): T[] =>
    list.includes(value) ? list.filter((v) => v !== value) : [...list, value]

  const go = useCallback(
    async (mode: 'roulette' | 'surprise') => {
      haptic(20)
      setError(null)
      setLoading(true)

      const filters: SearchFilters = {
        cuisines: ui.cuisines,
        priceLevels: ui.priceLevels,
        openNow: ui.openNow,
        vibes: ui.vibes,
        hiddenGemsOnly: ui.hiddenGemsOnly,
        chainEligibility: ui.chainEligibility,
        adventure: ui.adventure,
      }

      try {
        let origin: { lat: number; lng: number } | undefined
        if (ui.useCurrentLocation) {
          origin = (await currentPosition()) ?? undefined
        }

        const data = await requestSpin({
          mode,
          location: origin ? undefined : ui.location,
          origin,
          radiusMeters: ui.radiusMeters,
          filters,
        })

        // Hold the result until the reel finishes so the animation always runs
        // its full length rather than snapping short on a fast response.
        setPending(data)
        setPhase('spinning')
      } catch (err) {
        const e = err as { message: string; hint?: string }
        setError({ message: e.message, hint: e.hint })
      } finally {
        setLoading(false)
      }
    },
    [ui],
  )

  const settle = useCallback(() => {
    setShown(pending)
    setPhase('result')
  }, [pending])

  if (phase === 'spinning' && pending) {
    return <SpinReel cards={pending.reel} onSettled={settle} />
  }

  if (phase === 'result' && shown) {
    return (
      <ResultView
        data={shown}
        onBack={() => setPhase('idle')}
        onSpinAgain={() => {
          setPhase('idle')
          void go('roulette')
        }}
      />
    )
  }

  const demoSources = shown?.meta.sources.filter((s) => !s.live) ?? []

  return (
    <main className="safe-top safe-bottom mx-auto max-w-[var(--page-max)] px-5">
      {/* --- masthead --------------------------------------------------- */}
      <header className="rise">
        <p className="eyebrow">London · Late edition</p>
        {/* The wordmark leans on the one letter that makes the name: the
            chilli italic "r" is the same accent the scores and the app icon
            use, so the masthead, the numbers and the home screen all read as
            one object. */}
        <h1 className="display mt-2 text-[clamp(3.5rem,18vw,5.5rem)] leading-none">
          Flav<span className="italic text-[var(--color-chilli)]">r</span>
        </h1>
        <p className="mt-4 max-w-sm text-[15px] leading-relaxed text-[var(--color-cream-dim)]">
          Stop scrolling. One genuinely great restaurant, picked the way a
          food-obsessed local would pick it — not the way Google ranks them.
        </p>
      </header>

      <div className="rule my-8" />

      {/* --- location --------------------------------------------------- */}
      <section className="rise" style={{ animationDelay: '60ms' }}>
        <p className="eyebrow mb-3">Where are you?</p>
        <div className="flex gap-2">
          <button
            className="chip"
            data-selected={ui.useCurrentLocation}
            aria-pressed={ui.useCurrentLocation}
            onClick={() => set('useCurrentLocation', !ui.useCurrentLocation)}
          >
            📍 Current location
          </button>
        </div>

        {!ui.useCurrentLocation && (
          <>
            <input
              value={ui.location}
              onChange={(e) => set('location', e.target.value)}
              placeholder="Neighbourhood or postcode"
              className="mt-3 w-full rounded-2xl border border-[var(--color-ink-edge)] bg-[var(--color-ink-raised)] px-4 py-3.5 text-[15px] outline-none placeholder:text-[var(--color-muted)] focus:border-[var(--color-chilli)]"
              aria-label="Neighbourhood or postcode"
            />
            <div className="mt-3 space-y-2.5">
              {AREA_GROUPS.map((group) => (
                <div key={group.label} className="flex items-start gap-2.5">
                  <span className="eyebrow w-12 shrink-0 pt-2 !text-[0.6rem]">
                    {group.label}
                  </span>
                  <div className="no-bar flex flex-1 gap-1.5 overflow-x-auto pb-1">
                    {group.places.map((n) => (
                      <button
                        key={n.id}
                        className="chip shrink-0 !py-1.5 !text-xs"
                        data-selected={ui.location.toLowerCase() === n.name.toLowerCase()}
                        onClick={() => set('location', n.name)}
                      >
                        {n.name}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      {/* --- distance --------------------------------------------------- */}
      <section className="rise mt-8" style={{ animationDelay: '110ms' }}>
        <p className="eyebrow mb-3">How far will you go?</p>
        <div className="flex flex-wrap gap-2">
          {DISTANCES.map((d) => (
            <button
              key={d.label}
              className="chip"
              data-selected={ui.radiusMeters === d.meters}
              onClick={() => set('radiusMeters', d.meters)}
            >
              {d.label}
            </button>
          ))}
        </div>
      </section>

      {/* --- cuisine ---------------------------------------------------- */}
      <section className="rise mt-8" style={{ animationDelay: '160ms' }}>
        <div className="mb-3 flex items-baseline justify-between">
          <p className="eyebrow">What are you after?</p>
          {ui.cuisines.length > 0 && (
            <button
              onClick={() => set('cuisines', [])}
              className="text-xs text-[var(--color-muted)] underline"
            >
              Clear
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            className="chip"
            data-selected={ui.cuisines.length === 0}
            onClick={() => set('cuisines', [])}
          >
            Anything
          </button>
          {CUISINES.map((c) => (
            <button
              key={c.id}
              className="chip"
              data-selected={ui.cuisines.includes(c.id)}
              onClick={() => set('cuisines', toggle(ui.cuisines, c.id))}
            >
              {c.label}
            </button>
          ))}
        </div>
      </section>

      {/* --- budget ----------------------------------------------------- */}
      <section className="rise mt-8" style={{ animationDelay: '210ms' }}>
        <p className="eyebrow mb-3">Budget</p>
        <div className="flex flex-wrap gap-2">
          {BUDGETS.map((b) => (
            <button
              key={b.label}
              className="chip min-w-[3.5rem]"
              data-selected={
                b.level === null
                  ? ui.priceLevels.length === 0
                  : ui.priceLevels.includes(b.level)
              }
              onClick={() =>
                set(
                  'priceLevels',
                  b.level === null ? [] : toggle(ui.priceLevels, b.level),
                )
              }
            >
              {b.label}
            </button>
          ))}
        </div>
      </section>

      {/* --- optional filters ------------------------------------------- */}
      <section className="rise mt-8" style={{ animationDelay: '260ms' }}>
        <button
          onClick={() => setShowOptional((v) => !v)}
          className="flex w-full items-center justify-between py-1"
        >
          <span className="eyebrow">
            Anything else?
            {(ui.vibes.length > 0 || ui.openNow || ui.hiddenGemsOnly) && (
              <span className="ml-2 text-[var(--color-chilli)]">
                {ui.vibes.length + (ui.openNow ? 1 : 0) + (ui.hiddenGemsOnly ? 1 : 0)} on
              </span>
            )}
          </span>
          <span className="text-[var(--color-muted)]">{showOptional ? '−' : '+'}</span>
        </button>

        <AnimatePresence>
          {showOptional && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden"
            >
              <div className="flex flex-wrap gap-2 pt-4">
                <button
                  className="chip"
                  data-selected={ui.openNow}
                  onClick={() => set('openNow', !ui.openNow)}
                >
                  🕒 Open now
                </button>
                <button
                  className="chip"
                  data-selected={ui.hiddenGemsOnly}
                  onClick={() => set('hiddenGemsOnly', !ui.hiddenGemsOnly)}
                >
                  💎 Hidden gems only
                </button>
                {VIBES.map((v) => (
                  <button
                    key={v.id}
                    className="chip"
                    data-selected={ui.vibes.includes(v.id)}
                    onClick={() => set('vibes', toggle(ui.vibes, v.id))}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {/* --- adventure slider ------------------------------------------- */}
      <section className="rise mt-9" style={{ animationDelay: '310ms' }}>
        <p className="eyebrow mb-1">How adventurous are you feeling?</p>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={ui.adventure}
          onChange={(e) => set('adventure', Number(e.target.value))}
          className="slider"
          aria-label="Adventurousness"
        />
        <div className="flex justify-between text-xs text-[var(--color-muted)]">
          <span>Safe</span>
          <span className="text-[var(--color-cream-dim)]">
            {ui.adventure < 0.25
              ? 'Proven favourites'
              : ui.adventure < 0.55
                ? 'A little discovery'
                : ui.adventure < 0.8
                  ? 'Off the beaten track'
                  : 'Surprise me properly'}
          </span>
          <span>Wild</span>
        </div>
      </section>

      {/* --- advanced ---------------------------------------------------- */}
      <section className="mt-8">
        <button
          onClick={() => setShowAdvanced((v) => !v)}
          className="text-xs text-[var(--color-muted)] underline"
        >
          Advanced settings
        </button>

        <AnimatePresence>
          {showAdvanced && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden"
            >
              <div className="panel mt-3 p-4">
                <p className="text-sm text-[var(--color-cream-dim)]">
                  Chains are excluded by default. That is the entire point — but
                  it&apos;s your dinner.
                </p>
                <p className="mt-2 text-xs leading-relaxed text-[var(--color-muted)]">
                  Allowing a tier puts it in the running and stops
                  double-penalising it. It still has to beat the independents
                  nearby, and most chains don&apos;t.
                </p>
                <div className="mt-3 space-y-2">
                  {(
                    [
                      ['regional_chain', 'Regional chains'],
                      ['national_chain', 'National chains'],
                      ['global_chain', 'Global chains'],
                    ] as [ChainTier, string][]
                  ).map(([tier, label]) => (
                    <label
                      key={tier}
                      className="flex cursor-pointer items-center justify-between py-1"
                    >
                      <span className="text-sm">{label}</span>
                      <input
                        type="checkbox"
                        checked={ui.chainEligibility[tier]}
                        onChange={(e) =>
                          set('chainEligibility', {
                            ...ui.chainEligibility,
                            [tier]: e.target.checked,
                          })
                        }
                        className="h-5 w-5 accent-[var(--color-chilli)]"
                      />
                    </label>
                  ))}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {/* --- error ------------------------------------------------------- */}
      {error && (
        <motion.div
          className="panel mt-6 border-[var(--color-chilli)]/40 p-4"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
        >
          <p className="text-sm text-[var(--color-cream)]">{error.message}</p>
          {error.hint && (
            <p className="mt-1 text-xs text-[var(--color-muted)]">{error.hint}</p>
          )}
        </motion.div>
      )}

      {/* --- the button -------------------------------------------------- */}
      <div className="rise cta-dock mt-10" style={{ animationDelay: '360ms' }}>
        <div className="relative">
          <span className="pulse-ring absolute inset-0 rounded-[1.25rem] border border-[var(--color-chilli)]" />
          <button
            onClick={() => go('roulette')}
            disabled={loading}
            className="cta"
            aria-label="Spin and pick a restaurant"
          >
            <span className="display text-4xl tracking-tight" aria-hidden="true">
              🎲 SPIN
            </span>
          </button>
        </div>

        <button
          onClick={() => go('surprise')}
          disabled={loading}
          className="mt-3 w-full rounded-2xl border border-[var(--color-ink-edge)] bg-[var(--color-ink-raised)]/80 py-4 text-sm font-semibold backdrop-blur transition-transform active:scale-[0.98]"
        >
          ✨ Surprise me — just distance and budget
        </button>
      </div>

      {/* --- provenance -------------------------------------------------- */}
      <footer className="mt-12 space-y-2">
        <div className="rule" />
        <p className="data pt-4 text-[0.65rem] leading-relaxed text-[var(--color-muted)]">
          <strong className="text-[var(--color-gold)]">Demo data.</strong> Restaurant
          names, neighbourhoods and cuisines are real; ratings, review counts and
          Reddit mention counts are generated for demonstration and are not
          measurements. Add API keys to switch each source to live.
          {demoSources.length > 0 && (
            <> Currently mock: {demoSources.map((s) => s.source).join(', ')}.</>
          )}
        </p>
        <p className="data flex gap-4 text-[0.65rem] text-[var(--color-muted)]">
          <a href="/privacy/" className="underline">
            Privacy
          </a>
          <a href="/support/" className="underline">
            Support
          </a>
          {process.env.NODE_ENV !== 'production' && (
            /* The engine dashboard has unauthenticated mutations behind it and
               is a development tool, so it is never linked from the shipped
               app — reachable by typing the path when you need it. */
            <a href="/admin" className="underline">
              Engine dashboard
            </a>
          )}
        </p>
      </footer>
    </main>
  )
}
