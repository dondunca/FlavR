'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { CHAIN_TIERS, type ChainTier } from '@/services/restaurants/types'

/**
 * Engine dashboard.
 *
 * Every number the recommendation engine produced, per restaurant, with the
 * raw source payloads underneath and manual overrides for when entity
 * matching or chain classification gets it wrong. This is the tool for
 * answering "why on earth did it pick that?" — and for fixing it.
 */

interface Row {
  id: string
  name: string
  neighbourhood: string
  cuisines: string[]
  priceLevel: number
  chainTier: ChainTier
  chainProbability: number
  provenance: string
  googleRating: number | null
  googleReviews: number | null
  redditMentions: number
  localLove: number
  hiddenGem: number
  touristTrapRisk: number
  foodQuality: number
  baseScore: number
  penaltyTotal: number
  rouletteScore: number
  analyzer: string
}

interface Detail {
  restaurant: Record<string, unknown> & { name: string; chainTier: ChainTier }
  intelligence: Record<string, unknown>
  score: {
    components: { key: string; label: string; raw: number; weight: number; contribution: number; explanation: string }[]
    penalties: { key: string; label: string; points: number; reason: string }[]
    baseScore: number
    /** Unclamped: legitimately negative for heavily-penalised restaurants. */
    rawScore: number
    rouletteScore: number
  }
  influences: {
    positive: { label: string; points: number; detail: string }[]
    negative: { label: string; points: number; detail: string }[]
  }
  classification: { tier: string; probability: number; evidence: string[] }
  sources: { source: string; provenance: string; fetchedAt: string; signals: unknown }[]
}

type SortKey = 'rouletteScore' | 'localLove' | 'hiddenGem' | 'touristTrapRisk' | 'chainProbability' | 'googleReviews'

export default function AdminPage() {
  const [rows, setRows] = useState<Row[]>([])
  const [sources, setSources] = useState<{ source: string; live: boolean; hint: string }[]>([])
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortKey>('rouletteScore')
  const [ascending, setAscending] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [loading, setLoading] = useState(true)
  const [rawOpen, setRawOpen] = useState(false)
  const [report, setReport] = useState<Record<string, unknown> | null>(null)
  const [reingesting, setReingesting] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch('/api/admin')
    const data = await res.json()
    setRows(data.restaurants ?? [])
    setSources(data.sources ?? [])
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!selected) return setDetail(null)
    setRawOpen(false)
    void fetch(`/api/admin?id=${encodeURIComponent(selected)}`)
      .then((r) => r.json())
      .then(setDetail)
  }, [selected])

  const visible = useMemo(() => {
    const q = query.toLowerCase()
    const filtered = q
      ? rows.filter(
          (r) =>
            r.name.toLowerCase().includes(q) ||
            r.neighbourhood.includes(q) ||
            r.cuisines.some((c) => c.includes(q)),
        )
      : rows
    return [...filtered].sort((a, b) => {
      const av = (a[sort] ?? 0) as number
      const bv = (b[sort] ?? 0) as number
      return ascending ? av - bv : bv - av
    })
  }, [rows, query, sort, ascending])

  async function override(restaurantId: string, tier: ChainTier) {
    await fetch('/api/admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        restaurantId,
        field: 'chain_tier',
        value: tier,
        note: 'Manual correction from dashboard',
      }),
    })
    await load()
    void fetch(`/api/admin?id=${encodeURIComponent(restaurantId)}`)
      .then((r) => r.json())
      .then(setDetail)
  }

  const columns: { key: SortKey; label: string }[] = [
    { key: 'rouletteScore', label: 'Score' },
    { key: 'foodQuality' as SortKey, label: 'Food' },
    { key: 'localLove', label: 'Local' },
    { key: 'hiddenGem', label: 'Gem' },
    { key: 'touristTrapRisk', label: 'Trap' },
    { key: 'chainProbability', label: 'Chain' },
    { key: 'googleReviews', label: 'Reviews' },
  ]

  return (
    <main className="mx-auto max-w-6xl px-5 py-10">
      <header className="mb-8">
        <p className="eyebrow">Internal</p>
        <h1 className="display mt-1 text-5xl">Engine dashboard</h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[var(--color-cream-dim)]">
          Every score the engine computed, with the raw source payloads and the
          signals that moved each number. Corrections here beat the heuristics
          and survive re-ingestion.
        </p>
      </header>

      {/* --- source status ---------------------------------------------- */}
      <div className="panel mb-6 p-4">
        <p className="eyebrow mb-3">Data sources</p>
        <div className="flex flex-wrap gap-2">
          {sources.map((s) => (
            <span
              key={s.source}
              title={s.hint}
              className="chip !cursor-help"
              data-selected={s.live}
            >
              {s.live ? '● live' : '○ mock'} {s.source}
            </span>
          ))}
        </div>
      </div>

      {report && (
        <div className="panel mb-6 p-4">
          <p className="eyebrow mb-2">Last ingest</p>
          <p className="data text-sm leading-relaxed text-[var(--color-cream-dim)]">
            {String(report.resolvedRestaurants)} discovered ·{' '}
            {String(report.enriched)} enriched ·{' '}
            {String(report.scored)} scored
            <br />
            <span className="text-[var(--color-muted)]">
              {String((report.requests as { spent: number }).spent)} priced calls of{' '}
              {String((report.requests as { limit: number }).limit)} budget ·{' '}
              {String((report.requests as { cacheHits: number }).cacheHits)} cache hits ·{' '}
              {String(report.durationMs)}ms
              {report.budgetExhausted ? ' · BUDGET EXHAUSTED' : ''}
            </span>
          </p>
        </div>
      )}

      {/* --- controls ---------------------------------------------------- */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter by name, neighbourhood or cuisine…"
          className="min-w-[16rem] flex-1 rounded-xl border border-[var(--color-ink-edge)] bg-[var(--color-ink-raised)] px-4 py-2.5 text-sm outline-none focus:border-[var(--color-chilli)]"
        />
        <span className="data text-xs text-[var(--color-muted)]">
          {visible.length} of {rows.length}
        </span>
        <button
          disabled={reingesting}
          onClick={async () => {
            setReingesting(true)
            const res = await fetch('/api/admin', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'reingest' }),
            })
            const data = await res.json()
            setReport(data.report ?? null)
            await load()
            setReingesting(false)
          }}
          className="chip !py-2"
        >
          {reingesting ? 'Re-ingesting…' : 'Re-ingest'}
        </button>
      </div>

      {loading ? (
        <p className="data py-16 text-center text-sm text-[var(--color-muted)]">
          Running the ingestion pipeline…
        </p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-[var(--color-ink-edge)]">
          <table className="w-full min-w-[52rem] text-left text-sm">
            <thead className="bg-[var(--color-ink-raised)]">
              <tr>
                <th className="px-4 py-3 font-medium">Restaurant</th>
                {columns.map((c) => (
                  <th key={c.key} className="px-3 py-3">
                    <button
                      onClick={() => {
                        if (sort === c.key) setAscending((v) => !v)
                        else {
                          setSort(c.key)
                          setAscending(false)
                        }
                      }}
                      className={`eyebrow !text-[0.6rem] ${
                        sort === c.key ? '!text-[var(--color-chilli)]' : ''
                      }`}
                    >
                      {c.label} {sort === c.key ? (ascending ? '↑' : '↓') : ''}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr
                  key={r.id}
                  onClick={() => setSelected(r.id === selected ? null : r.id)}
                  className={`cursor-pointer border-t border-[var(--color-ink-edge)] transition-colors hover:bg-[var(--color-ink-raised)] ${
                    selected === r.id ? 'bg-[var(--color-ink-raised)]' : ''
                  }`}
                >
                  <td className="px-4 py-3">
                    <div className="font-medium">{r.name}</div>
                    <div className="text-xs text-[var(--color-muted)]">
                      {r.neighbourhood} · {'£'.repeat(r.priceLevel)} ·{' '}
                      <span
                        className={
                          r.chainTier === 'independent'
                            ? 'text-[var(--color-mint)]'
                            : r.chainTier === 'small_local_group'
                              ? 'text-[var(--color-gold)]'
                              : 'text-[var(--color-chilli)]'
                        }
                      >
                        {r.chainTier.replace(/_/g, ' ')}
                      </span>
                    </div>
                  </td>
                  <td className="data px-3 py-3 text-base font-medium">
                    {r.rouletteScore}
                    {/* Parenthesised so "93" and a -5 penalty never read as "93-5". */}
                    {r.penaltyTotal < 0 && (
                      <span className="ml-1.5 text-[0.65rem] text-[var(--color-chilli)]">
                        ({r.penaltyTotal})
                      </span>
                    )}
                  </td>
                  <td className="data px-3 py-3">{r.foodQuality}</td>
                  <td className="data px-3 py-3">{r.localLove}</td>
                  <td className="data px-3 py-3">{r.hiddenGem}</td>
                  <td className="data px-3 py-3">{r.touristTrapRisk.toFixed(2)}</td>
                  <td className="data px-3 py-3">{r.chainProbability.toFixed(2)}</td>
                  <td className="data px-3 py-3 text-[var(--color-muted)]">
                    {r.googleReviews?.toLocaleString() ?? '—'}
                    <span className="ml-1 text-[0.65rem]">({r.redditMentions}r)</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* --- detail ------------------------------------------------------ */}
      {detail && (
        <section className="panel mt-6 p-6">
          <div className="mb-5 flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="display text-3xl">{detail.restaurant.name}</h2>
            <span className="data text-sm text-[var(--color-muted)]">
              base {detail.score.baseScore.toFixed(1)} → raw{' '}
              {detail.score.rawScore.toFixed(1)} → published{' '}
              <span className="text-[var(--color-chilli)]">
                {detail.score.rouletteScore.toFixed(1)}
              </span>
            </span>
          </div>

          <div className="grid gap-8 md:grid-cols-2">
            {/* components */}
            <div>
              <p className="eyebrow mb-3">Score components</p>
              <div className="space-y-3">
                {detail.score.components.map((c) => (
                  <div key={c.key}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm">{c.label}</span>
                      <span className="data text-xs">
                        {c.raw}/100 × {c.weight}% ={' '}
                        <span className="text-[var(--color-cream)]">
                          {c.contribution.toFixed(1)}
                        </span>
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs leading-relaxed text-[var(--color-muted)]">
                      {c.explanation}
                    </p>
                  </div>
                ))}
              </div>

              {detail.score.penalties.length > 0 && (
                <>
                  <p className="eyebrow mb-3 mt-6">Penalties</p>
                  <div className="space-y-2">
                    {detail.score.penalties.map((p) => (
                      <div key={p.key}>
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-sm">{p.label}</span>
                          <span className="data text-xs text-[var(--color-chilli)]">
                            {p.points.toFixed(1)}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs leading-relaxed text-[var(--color-muted)]">
                          {p.reason}
                        </p>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* influences + classification + override */}
            <div>
              <p className="eyebrow mb-3">Most influential signals</p>
              <div className="space-y-2">
                {detail.influences.positive.slice(0, 3).map((s) => (
                  <div key={s.label} className="flex gap-2 text-sm">
                    <span className="data w-12 shrink-0 text-[var(--color-mint)]">
                      +{s.points.toFixed(1)}
                    </span>
                    <span>{s.label}</span>
                  </div>
                ))}
                {detail.influences.negative.slice(0, 3).map((s) => (
                  <div key={s.label} className="flex gap-2 text-sm">
                    <span className="data w-12 shrink-0 text-[var(--color-chilli)]">
                      {s.points.toFixed(1)}
                    </span>
                    <span>{s.label}</span>
                  </div>
                ))}
              </div>

              <p className="eyebrow mb-2 mt-6">Chain classification</p>
              <p className="text-sm">
                {detail.classification.tier.replace(/_/g, ' ')} ·{' '}
                <span className="data text-xs text-[var(--color-muted)]">
                  p={detail.classification.probability.toFixed(2)}
                </span>
              </p>
              <ul className="mt-1 space-y-0.5">
                {detail.classification.evidence.map((e) => (
                  <li key={e} className="text-xs text-[var(--color-muted)]">
                    · {e}
                  </li>
                ))}
              </ul>

              <p className="eyebrow mb-2 mt-6">Manual correction</p>
              <div className="flex flex-wrap gap-1.5">
                {CHAIN_TIERS.map((tier) => (
                  <button
                    key={tier}
                    onClick={() => override(detail.restaurant.id as string, tier)}
                    className="chip !py-1.5 !text-xs"
                    data-selected={detail.restaurant.chainTier === tier}
                  >
                    {tier.replace(/_/g, ' ')}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs text-[var(--color-muted)]">
                Overrides beat the classifier and persist across re-ingestion.
              </p>
            </div>
          </div>

          {/* raw payloads */}
          <div className="mt-8">
            <button
              onClick={() => setRawOpen((v) => !v)}
              className="eyebrow hover:text-[var(--color-cream)]"
            >
              {rawOpen ? '− Hide' : '+ Show'} raw source data ({detail.sources.length})
            </button>
            {rawOpen && (
              <div className="mt-3 space-y-3">
                {detail.sources.map((s) => (
                  <details key={s.source} className="rounded-xl bg-[var(--color-ink)] p-3">
                    <summary className="cursor-pointer text-sm">
                      {s.source}{' '}
                      <span className="data text-xs text-[var(--color-muted)]">
                        {s.provenance} · {new Date(s.fetchedAt).toLocaleString()}
                      </span>
                    </summary>
                    <pre className="data mt-2 max-h-80 overflow-auto text-[0.65rem] leading-relaxed text-[var(--color-cream-dim)]">
                      {JSON.stringify(s.signals, null, 2)}
                    </pre>
                  </details>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
    </main>
  )
}
