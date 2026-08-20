import { describe, expect, it } from 'vitest'
import {
  AUTO_MERGE_THRESHOLD,
  jaroWinkler,
  matchConfidence,
  resolveEntities,
} from '@/services/resolution/entityResolution'
import { baseName, classifyChain, countBranches } from '@/services/classification/chainDetection'
import { isEatingOut } from '@/services/restaurants/google'
import type { SourceName, SourceRestaurant } from '@/services/restaurants/types'

function record(
  source: SourceName,
  name: string,
  lat: number,
  lng: number,
  extra: Partial<SourceRestaurant> = {},
): SourceRestaurant {
  return {
    source,
    sourceId: `${source}:${name}`,
    provenance: 'mock',
    name,
    lat,
    lng,
    address: null,
    phone: null,
    website: null,
    googlePlaceId: null,
    cuisines: [],
    priceLevel: 2,
    vibes: [],
    openedAt: null,
    neighbourhoodHint: null,
    signals: {},
    raw: null,
    ...extra,
  }
}

describe('jaroWinkler', () => {
  it('scores identical strings 1', () => {
    expect(jaroWinkler('barrafina', 'barrafina')).toBe(1)
  })

  it('rewards shared prefixes, which restaurant names usually have', () => {
    expect(jaroWinkler('barrafina', 'barrafina soho')).toBeGreaterThan(0.9)
  })

  it('separates genuinely different names', () => {
    expect(jaroWinkler('barrafina', 'gymkhana')).toBeLessThan(0.7)
  })
})

describe('matchConfidence', () => {
  it('treats a shared Google Place ID as decisive', () => {
    const evidence = matchConfidence(
      record('google', 'Kiln', 51.5136, -0.1365, { googlePlaceId: 'abc' }),
      record('yelp', 'Completely Different Name', 51.6, -0.2, { googlePlaceId: 'abc' }),
    )
    expect(evidence.confidence).toBe(1)
  })

  it('merges the same restaurant described differently by two platforms', () => {
    const evidence = matchConfidence(
      record('google', 'Barrafina Dean Street', 51.5136, -0.1365),
      record('yelp', 'Barrafina - Dean St.', 51.5137, -0.1366),
    )
    expect(evidence.confidence).toBeGreaterThanOrEqual(AUTO_MERGE_THRESHOLD)
  })

  /**
   * The expensive error. Two branches of one group have near-identical names;
   * merging them would blend two businesses into a fiction and break the
   * branch counting the chain classifier depends on.
   */
  it('refuses to merge two branches of the same group', () => {
    const evidence = matchConfidence(
      record('google', 'Barrafina Dean Street', 51.5136, -0.1365),
      record('yelp', 'Barrafina Drury Lane', 51.5145, -0.1215), // ~1km away
    )
    expect(evidence.confidence).toBeLessThan(AUTO_MERGE_THRESHOLD)
    expect(evidence.distanceMeters).toBeGreaterThan(400)
  })

  it('does not let a shared group website force a merge on its own', () => {
    const evidence = matchConfidence(
      record('google', 'Dishoom Shoreditch', 51.5265, -0.0785, { website: 'https://dishoom.com' }),
      record('yelp', 'Dishoom Covent Garden', 51.5117, -0.124, { website: 'https://www.dishoom.com' }),
    )
    expect(evidence.sharedDomain).toBe(true)
    expect(evidence.confidence).toBeLessThan(AUTO_MERGE_THRESHOLD)
  })

  it('uses a shared phone number as strong corroboration', () => {
    const withPhone = matchConfidence(
      record('google', 'Som Saa', 51.5265, -0.0785, { phone: '020 7324 7790' }),
      record('yelp', 'Som Saa Restaurant', 51.5266, -0.0786, { phone: '+44 20 7324 7790' }),
    )
    expect(withPhone.sharedPhone).toBe(true)
    expect(withPhone.confidence).toBeGreaterThanOrEqual(AUTO_MERGE_THRESHOLD)
  })
})

describe('resolveEntities', () => {
  it('collapses three sources describing one restaurant into one cluster', () => {
    const clusters = resolveEntities([
      record('google', 'Kiln', 51.5136, -0.1365),
      record('yelp', 'Kiln Soho', 51.5137, -0.1364),
      record('editorial', 'Kiln', 51.5136, -0.1365),
    ])
    expect(clusters).toHaveLength(1)
    expect(clusters[0].records).toHaveLength(3)
  })

  it('keeps two branches of one group as separate restaurants', () => {
    const clusters = resolveEntities([
      record('google', 'Barrafina Dean Street', 51.5136, -0.1365),
      record('yelp', 'Barrafina Dean St', 51.5137, -0.1366),
      record('google', 'Barrafina Drury Lane', 51.5145, -0.1215),
      record('yelp', 'Barrafina Drury Ln', 51.5146, -0.1216),
    ])
    expect(clusters).toHaveLength(2)
    expect(clusters.every((c) => c.records.length === 2)).toBe(true)
  })

  it('never merges two records from the same source', () => {
    // Same source means two distinct businesses by construction.
    const clusters = resolveEntities([
      record('google', 'Pizza Place', 51.5136, -0.1365),
      record('google', 'Pizza Place', 51.5136, -0.1365),
    ])
    expect(clusters).toHaveLength(2)
  })

  it('leaves unrelated restaurants alone', () => {
    const clusters = resolveEntities([
      record('google', 'Kiln', 51.5136, -0.1365),
      record('yelp', 'Gymkhana', 51.5100, -0.1470),
    ])
    expect(clusters).toHaveLength(2)
  })
})

describe('Chain classification', () => {
  it('recognises known global and national chains regardless of branch suffix', () => {
    expect(classifyChain({ name: "McDonald's Leicester Square" }).tier).toBe('global_chain')
    expect(classifyChain({ name: "Nando's Camden" }).tier).toBe('national_chain')
    expect(classifyChain({ name: 'Pizza Express Soho' }).tier).toBe('national_chain')
  })

  it('treats an unknown single-site restaurant as independent', () => {
    const result = classifyChain({ name: 'Mangal 2', corpusNames: ['Mangal 2'] })
    expect(result.tier).toBe('independent')
    expect(result.probability).toBeLessThan(0.1)
  })

  it('detects an unknown chain by counting branches in the corpus', () => {
    const corpus = [
      'Some Group Soho', 'Some Group Shoreditch', 'Some Group Camden',
      'Some Group Angel', 'Some Group Borough', 'Some Group Brixton',
    ]
    const result = classifyChain({ name: 'Some Group Soho', corpusNames: corpus })
    expect(result.tier).toBe('regional_chain')
    expect(result.evidence.join(' ')).toContain('6 premises')
  })

  it('treats two or three sites as a small local group, not a chain', () => {
    const corpus = ['Little Group Soho', 'Little Group Hackney']
    expect(classifyChain({ name: 'Little Group Soho', corpusNames: corpus }).tier)
      .toBe('small_local_group')
  })

  it('lets a manual override beat the heuristics outright', () => {
    const result = classifyChain({ name: "Nando's Camden", declaredTier: 'independent' })
    expect(result.tier).toBe('independent')
    expect(result.evidence).toContain('Manually classified')
  })

  it('strips branch suffixes when deriving the base name', () => {
    expect(baseName('Barrafina Dean Street')).toBe(baseName('Barrafina Soho'))
  })

  it('counts branches by base name', () => {
    const corpus = ['Kiln', 'Barrafina Soho', 'Barrafina Covent Garden']
    expect(countBranches('Barrafina Soho', corpus)).toBe(2)
    expect(countBranches('Kiln', corpus)).toBe(1)
  })
})

/**
 * Regressions found by pointing the pipeline at live Google data for the first
 * time. Every restaurant below came back classified "independent" on that run,
 * including a global hotpot chain with well over a thousand sites.
 */
describe('Chain classification against real London operators', () => {
  it('catches global operators the UK-centric list missed', () => {
    expect(classifyChain({ name: 'Haidilao Hot Pot London Piccadilly' }).tier).toBe('global_chain')
    expect(classifyChain({ name: 'Din Tai Fung Covent Garden' }).tier).toBe('global_chain')
  })

  it('catches national chains that read as bakeries or neighbourhood cafes', () => {
    expect(classifyChain({ name: "GAIL's Bakery Marylebone" }).tier).toBe('national_chain')
    expect(classifyChain({ name: "Rosa's Thai Soho" }).tier).toBe('national_chain')
  })

  /**
   * The case branch counting structurally cannot reach: one operator, many
   * brand names, so no shared name stem exists for the corpus to count.
   */
  it('links multi-brand group restaurants that share no name', () => {
    const corpusNames = ['Circolo Popolare', 'Ave Mario']
    const circolo = classifyChain({ name: 'Circolo Popolare', corpusNames })
    const mario = classifyChain({ name: 'Ave Mario', corpusNames })

    expect(circolo.tier).toBe('regional_chain')
    expect(mario.tier).toBe('regional_chain')
    expect(circolo.evidence.join(' ')).toContain('Big Mamma Group')
  })

  it('still leaves genuine independents alone', () => {
    for (const name of ['Naroon Fitzrovia', 'Kibele Restaurant', 'The Jackalope', 'Abuelo']) {
      expect(classifyChain({ name, corpusNames: [name] }).tier, name).toBe('independent')
    }
  })
})

/**
 * Google's `includedTypes: ['restaurant']` admits anything with a dining
 * room. On the first live ingest that put a members' club at the top of the
 * corpus, alongside two hotels and a supermarket food hall.
 */
describe('Filtering Google results down to places you eat at', () => {
  it('rejects venues whose primary business is not a restaurant', () => {
    for (const primaryType of ['hotel', 'supermarket', 'movie_theater', 'lodging', 'gym']) {
      expect(isEatingOut({ primaryType }), primaryType).toBe(false)
    }
  })

  it('keeps restaurants, pubs and every cuisine subtype', () => {
    for (const primaryType of [
      'restaurant', 'japanese_restaurant', 'pub', 'steak_house',
      'seafood_restaurant', 'brunch_restaurant', 'cafe', 'bar_and_grill',
    ]) {
      expect(isEatingOut({ primaryType }), primaryType).toBe(true)
    }
  })

  /** Google keeps adding cuisine types; unknown ones must not be dropped. */
  it('lets an unrecognised type through rather than silently dropping it', () => {
    expect(isEatingOut({ primaryType: 'birria_restaurant' })).toBe(true)
    expect(isEatingOut({})).toBe(true)
  })
})
