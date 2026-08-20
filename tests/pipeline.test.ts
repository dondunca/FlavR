import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NEIGHBOURHOODS } from '@/data/seed/neighbourhoods'
import { SqliteStore } from '@/services/db/sqlite'
import type { ScoredRestaurant, Store } from '@/services/db/types'
import { ingest } from '@/services/restaurants/aggregate'
import { spin } from '@/services/recommendation/roulette'
import { buildTasteGraph, affinityFor, emptyTasteGraph } from '@/services/recommendation/tasteGraph'
import { defaultFilters } from '@/services/restaurants/types'
import { makeCandidate } from './factories'

/**
 * End-to-end pipeline test against the real SQLite store.
 *
 * Runs the whole chain — mock adapters, entity resolution, chain
 * classification, heuristic review analysis, scoring, persistence — then spins.
 * This is what catches integration breakage that the unit tests, which all
 * work on fixtures, cannot see.
 */

let dir: string
let store: Store
let scored: ScoredRestaurant[]

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'roulette-test-'))
  store = new SqliteStore(join(dir, 'test.db'))
  await store.init()
  await store.upsertNeighbourhoods(NEIGHBOURHOODS)

  // Score the whole corpus: these tests are about the scoring engine, not the
  // cost-control shortlist (which ingest-cost.test.ts covers separately).
  await ingest(
    store,
    { lat: 51.5074, lng: -0.1278, radiusMeters: 25_000 },
    defaultFilters(),
    { enrichLimit: 1000 },
  )

  scored = await store.listScored('v1', 500)
}, 120_000)

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('Ingestion pipeline', () => {
  it('resolves and scores the whole London corpus', () => {
    expect(scored.length).toBeGreaterThan(100)
  })

  it('gives every restaurant a score in range with a full decomposition', () => {
    for (const { restaurant, score } of scored) {
      expect(score.rouletteScore, restaurant.name).toBeGreaterThanOrEqual(0)
      expect(score.rouletteScore, restaurant.name).toBeLessThanOrEqual(100)
      expect(score.components, restaurant.name).toHaveLength(7)
    }
  })

  it('classifies known chains correctly through the full pipeline', () => {
    const byName = new Map(scored.map((s) => [s.restaurant.name, s]))

    expect(byName.get("McDonald's Leicester Square")?.restaurant.chainTier).toBe('global_chain')
    expect(byName.get("Nando's Camden")?.restaurant.chainTier).toBe('national_chain')
    expect(byName.get('Mangal 2')?.restaurant.chainTier).toBe('independent')
  })

  it('does not merge distinct restaurants that share a name stem', () => {
    const mangals = scored.filter((s) => s.restaurant.name.startsWith('Mangal'))
    expect(mangals).toHaveLength(2) // Mangal 1 and Mangal 2 are separate businesses
  })

  it('ranks independents above chains at the top of the corpus', () => {
    const top20 = [...scored]
      .sort((a, b) => b.score.rouletteScore - a.score.rouletteScore)
      .slice(0, 20)

    const chains = top20.filter((s) =>
      ['national_chain', 'global_chain'].includes(s.restaurant.chainTier),
    )
    expect(chains).toHaveLength(0)
  })

  it('scores the archetypal tourist traps near the bottom', () => {
    const byName = new Map(scored.map((s) => [s.restaurant.name, s]))
    const median = [...scored].sort((a, b) => a.score.rouletteScore - b.score.rouletteScore)[
      Math.floor(scored.length / 2)
    ].score.rouletteScore

    for (const name of ['Angus Steakhouse Leicester Square', 'Hard Rock Cafe London']) {
      expect(byName.get(name)!.score.rouletteScore, name).toBeLessThan(median)
    }
  })

  it('persists intelligence and raw source payloads for every restaurant', async () => {
    const sample = scored[0]
    expect(await store.getIntelligence(sample.restaurant.id)).not.toBeNull()

    const sources = await store.getSources(sample.restaurant.id)
    expect(sources.length).toBeGreaterThan(0)
    // Provenance must survive to the UI so demo data is never shown as fact.
    expect(sources.every((s) => s.provenance === 'mock')).toBe(true)
  })
})

describe('Geographic search', () => {
  it('returns only restaurants inside the radius', async () => {
    const soho = NEIGHBOURHOODS.find((n) => n.id === 'soho')!
    const near = await store.loadScoredWithinRadius(soho, 1000, 'v1')

    expect(near.length).toBeGreaterThan(0)
    expect(near.every((r) => (r.distanceMeters ?? 0) <= 1000)).toBe(true)
  })

  it('orders results nearest first', async () => {
    const soho = NEIGHBOURHOODS.find((n) => n.id === 'soho')!
    const near = await store.loadScoredWithinRadius(soho, 3000, 'v1')
    const distances = near.map((r) => r.distanceMeters ?? 0)
    expect([...distances].sort((a, b) => a - b)).toEqual(distances)
  })

  it('resolves neighbourhoods by name, alias and postcode prefix', async () => {
    expect((await store.findNeighbourhood('Soho'))?.id).toBe('soho')
    // London Fields is its own area now, not a Hackney alias — a more precise
    // answer, and the one a Londoner would give.
    expect((await store.findNeighbourhood('london fields'))?.id).toBe('london-fields')
    expect((await store.findNeighbourhood('Hackney Central'))?.id).toBe('hackney')
    expect((await store.findNeighbourhood('exmouth market'))?.id).toBe('clerkenwell')
    expect((await store.findNeighbourhood('SE15'))?.id).toBe('peckham')
    expect(await store.findNeighbourhood('Paris')).toBeNull()
  })
})

describe('Spinning against the real corpus', () => {
  it('never returns a chain by default', async () => {
    const soho = NEIGHBOURHOODS.find((n) => n.id === 'soho')!
    const candidates = await store.loadScoredWithinRadius(soho, 2000, 'v1')

    for (let seed = 0; seed < 120; seed++) {
      const result = spin({
        candidates, filters: defaultFilters(), mode: 'roulette',
        tasteGraph: null, excludeIds: [], seed,
      })
      expect(['independent', 'small_local_group']).toContain(
        result.chosen!.restaurant.chainTier,
      )
    }
  })

  /**
   * The adventure slider has to actually change what you get. Temperature
   * alone does not do this — it only redistributes probability within a fixed
   * pool — so this test guards the pool-width behaviour specifically.
   */
  it('widens discovery as the adventure slider moves toward wild', async () => {
    const soho = NEIGHBOURHOODS.find((n) => n.id === 'soho')!
    const candidates = await store.loadScoredWithinRadius(soho, 2000, 'v1')

    const distinctAt = (adventure: number) => {
      const seen = new Set<string>()
      for (let seed = 0; seed < 100; seed++) {
        const result = spin({
          candidates,
          filters: { ...defaultFilters(), adventure },
          mode: 'roulette', tasteGraph: null, excludeIds: [], seed,
        })
        if (result.chosen) seen.add(result.chosen.restaurant.id)
      }
      return seen.size
    }

    const safe = distinctAt(0)
    const mid = distinctAt(0.5)
    const wild = distinctAt(1)

    expect(safe).toBeGreaterThan(3)      // even "safe" is not one fixed answer
    expect(mid).toBeGreaterThan(safe)
    expect(wild).toBeGreaterThan(mid)
    expect(wild).toBeGreaterThan(15)
  })

  it('respects a cuisine filter end to end', async () => {
    const dalston = NEIGHBOURHOODS.find((n) => n.id === 'dalston')!
    const candidates = await store.loadScoredWithinRadius(dalston, 2000, 'v1')

    const result = spin({
      candidates,
      filters: { ...defaultFilters(), cuisines: ['turkish'] },
      mode: 'roulette', tasteGraph: null, excludeIds: [], seed: 11,
    })
    expect(result.chosen?.restaurant.cuisines).toContain('turkish')
  })
})

describe('Taste graph', () => {
  const italian = makeCandidate('italian-spot', 90, {
    restaurant: { cuisines: ['italian'], chainTier: 'independent' },
    intelligence: { hiddenGemScore: 80 },
  })
  const korean = makeCandidate('korean-spot', 90, {
    restaurant: { cuisines: ['korean'], chainTier: 'independent' },
  })
  const lookup = new Map([
    [italian.restaurant.id, italian],
    [korean.restaurant.id, korean],
  ])

  const feedback = (action: string, restaurantId: string, i: number) => ({
    userId: 'u1',
    restaurantId,
    phase: 'reaction' as const,
    action: action as never,
    createdAt: `2026-08-${String(i + 1).padStart(2, '0')}`,
  })

  it('learns a cuisine preference from repeated positive feedback', () => {
    const graph = buildTasteGraph(
      Array.from({ length: 6 }, (_, i) => feedback('love', 'italian-spot', i)),
      lookup,
    )
    expect(graph.cuisineAffinity.italian).toBeGreaterThan(0.5)
    expect(graph.sampleSize).toBe(6)
  })

  it('learns a negative preference and blocks "never suggest again"', () => {
    const graph = buildTasteGraph(
      [feedback('never', 'korean-spot', 0), feedback('dislike', 'korean-spot', 1)],
      lookup,
    )
    expect(graph.cuisineAffinity.korean).toBeLessThan(0)
    expect(graph.blocked).toContain('korean-spot')
  })

  it('weights post-visit verdicts above pre-visit reactions', () => {
    const reaction = buildTasteGraph([feedback('like', 'italian-spot', 0)], lookup)
    const visit = buildTasteGraph(
      [{ ...feedback('amazing', 'italian-spot', 0), phase: 'visit' as const }],
      lookup,
    )
    expect(visit.cuisineAffinity.italian!).toBeGreaterThan(reaction.cuisineAffinity.italian!)
  })

  it('applies almost no influence before it has enough data', () => {
    const cold = buildTasteGraph([feedback('love', 'italian-spot', 0)], lookup)
    const warm = buildTasteGraph(
      Array.from({ length: 30 }, (_, i) => feedback('love', 'italian-spot', i)),
      lookup,
    )
    expect(Math.abs(affinityFor(cold, italian))).toBeLessThan(Math.abs(affinityFor(warm, italian)))
  })

  it('is neutral with no history at all', () => {
    expect(affinityFor(emptyTasteGraph(), italian)).toBe(0)
  })

  it('learns an independence preference from what the user picks', () => {
    const chain = makeCandidate('chain-spot', 90, {
      restaurant: { cuisines: ['american'], chainTier: 'national_chain' },
    })
    const graph = buildTasteGraph(
      Array.from({ length: 8 }, (_, i) => feedback('love', 'italian-spot', i)),
      new Map([...lookup, [chain.restaurant.id, chain]]),
    )
    expect(graph.independencePreference).toBeGreaterThan(0.5)
  })

  it('tilts selection toward the learned cuisine without excluding others', async () => {
    const candidates = [italian, korean]
    const graph = buildTasteGraph(
      Array.from({ length: 30 }, (_, i) => feedback('love', 'italian-spot', i)),
      lookup,
    )

    let italianWins = 0
    let koreanWins = 0
    for (let seed = 0; seed < 600; seed++) {
      const result = spin({
        candidates, filters: defaultFilters(), mode: 'roulette',
        tasteGraph: graph, excludeIds: [], seed,
      })
      if (result.chosen?.restaurant.id === 'italian-spot') italianWins++
      else koreanWins++
    }

    expect(italianWins).toBeGreaterThan(koreanWins)
    // A tilt, not an echo chamber — the un-preferred cuisine still appears.
    expect(koreanWins).toBeGreaterThan(0)
  })
})
