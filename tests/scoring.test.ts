import { describe, expect, it } from 'vitest'
import { calibrate, influentialSignals } from '@/services/scoring/restaurantScore'
import { makeIntelligence, makeRestaurant, scoreFixture } from './factories'
import type { GoogleSignals, SourceName } from '@/services/restaurants/types'

function google(overrides: Partial<GoogleSignals> = {}): GoogleSignals {
  return {
    placeId: 'p',
    rating: 4.5,
    reviewCount: 400,
    priceLevel: 2,
    reviewVelocity: 8,
    ratingTrend: 0,
    recentReviews: [
      { text: 'Lovely food.', rating: 5, createdAt: '2026-06-01' },
      { text: 'Very good.', rating: 4, createdAt: '2026-05-01' },
      { text: 'Enjoyable.', rating: 5, createdAt: '2026-04-01' },
    ],
    openingHours: null,
    photoUrl: null,
    ...overrides,
  }
}

describe('Roulette Score composition', () => {
  it('sums component contributions to the base score', () => {
    const score = scoreFixture(
      makeRestaurant({ signals: { google: google() } }),
      makeIntelligence(),
    )
    const summed = score.components.reduce((a, c) => a + c.contribution, 0)
    expect(score.baseScore).toBeCloseTo(summed, 1)
  })

  it('weights components exactly as configured', () => {
    const score = scoreFixture(
      makeRestaurant({ signals: { google: google() } }),
      makeIntelligence(),
    )
    const byKey = Object.fromEntries(score.components.map((c) => [c.key, c.weight]))
    expect(byKey).toEqual({
      food_quality: 30, local_love: 20, consistency: 15,
      momentum: 10, value: 10, independence: 10, editorial: 5,
    })
  })

  it('clamps the final score to 0–100 even under stacked penalties', () => {
    const score = scoreFixture(
      makeRestaurant({
        chainTier: 'global_chain',
        chainProbability: 0.98,
        signals: { google: google({ rating: 3.1, ratingTrend: -0.9 }) },
      }),
      makeIntelligence({
        foodQualityScore: 20, localLoveScore: 5, touristTrapRisk: 0.95,
        hypeVsQualityScore: 10, chainProbability: 0.98,
      }),
    )
    expect(score.rouletteScore).toBeGreaterThanOrEqual(0)
    expect(score.rouletteScore).toBeLessThanOrEqual(100)
  })
})

describe('Calibration curve', () => {
  /**
   * The curve restates the scale; it must never restate the ranking. If this
   * ever fails, calibration has become a thumb on the scales rather than a
   * presentation decision.
   */
  it('is strictly monotonic, so it cannot reorder any two restaurants', () => {
    let previous = -1
    for (let raw = 0; raw <= 100; raw += 0.5) {
      const value = calibrate(raw)
      expect(value, `raw=${raw}`).toBeGreaterThanOrEqual(previous)
      previous = value
    }
  })

  it('keeps the ends pinned', () => {
    expect(calibrate(0)).toBe(0)
    expect(calibrate(100)).toBe(100)
  })

  it('maps a typical corpus into the ranges the product promises', () => {
    expect(calibrate(63)).toBeGreaterThan(60) // median restaurant reads as decent
    expect(calibrate(63)).toBeLessThan(75)
    expect(calibrate(77)).toBeGreaterThan(90) // best in the corpus reads as exceptional
    expect(calibrate(40)).toBeLessThan(35) // a chain still reads as poor
  })

  it('preserves order through the real scorer', () => {
    const good = scoreFixture(
      makeRestaurant({ signals: { google: google({ rating: 4.7 }) } }),
      makeIntelligence({ foodQualityScore: 90, localLoveScore: 88 }),
    )
    const worse = scoreFixture(
      makeRestaurant({ signals: { google: google({ rating: 4.0 }) } }),
      makeIntelligence({ foodQualityScore: 55, localLoveScore: 40 }),
    )
    expect(good.rawScore).toBeGreaterThan(worse.rawScore)
    expect(good.rouletteScore).toBeGreaterThan(worse.rouletteScore)
  })
})

describe('Anti-chain behaviour', () => {
  /**
   * The load-bearing test for the product's core stance: given identical
   * cooking, an independent must beat a national chain decisively.
   */
  it('demotes a national chain below an equally-rated independent', () => {
    const intelligence = makeIntelligence({ foodQualityScore: 80, localLoveScore: 70 })

    const independent = scoreFixture(
      makeRestaurant({ id: 'indie', chainTier: 'independent', chainProbability: 0.03, signals: { google: google() } }),
      { ...intelligence, chainProbability: 0.03 },
    )
    const chain = scoreFixture(
      makeRestaurant({ id: 'chain', chainTier: 'national_chain', chainProbability: 0.9, signals: { google: google() } }),
      { ...intelligence, chainProbability: 0.9 },
    )

    expect(independent.rouletteScore).toBeGreaterThan(chain.rouletteScore)
    expect(independent.rouletteScore - chain.rouletteScore).toBeGreaterThan(25)
  })

  it('does not penalise a small local group', () => {
    const intelligence = makeIntelligence()
    const independent = scoreFixture(
      makeRestaurant({ chainTier: 'independent', signals: { google: google() } }),
      intelligence,
    )
    const smallGroup = scoreFixture(
      makeRestaurant({ chainTier: 'small_local_group', signals: { google: google() } }),
      intelligence,
    )
    expect(smallGroup.penalties.find((p) => p.key === 'chain')).toBeUndefined()
    expect(Math.abs(smallGroup.rouletteScore - independent.rouletteScore)).toBeLessThan(1)
  })
})

describe('Popularity and tourist bias', () => {
  /**
   * A high-volume Covent Garden tourist restaurant must not outrank a quiet
   * Peckham favourite with better food. This is the whole "not Google Maps
   * with extra steps" claim, tested end to end through the real scorer.
   */
  it('ranks a quiet neighbourhood favourite above a busy tourist restaurant', () => {
    const touristSpot = scoreFixture(
      makeRestaurant({
        id: 'tourist',
        neighbourhood: 'covent-garden',
        signals: { google: google({ rating: 4.4, reviewCount: 9000, reviewVelocity: 90 }) },
      }),
      makeIntelligence({
        foodQualityScore: 62, localLoveScore: 20, touristTrapRisk: 0.75,
        hypeVsQualityScore: 35, hiddenGemScore: 5, valueScore: 35,
      }),
      [3000, 4500, 6000, 9000, 12000],
      0.95,
    )

    const localFavourite = scoreFixture(
      makeRestaurant({
        id: 'local',
        neighbourhood: 'peckham',
        signals: { google: google({ rating: 4.6, reviewCount: 260, reviewVelocity: 6 }) },
      }),
      makeIntelligence({
        foodQualityScore: 88, localLoveScore: 86, touristTrapRisk: 0.05,
        hypeVsQualityScore: 85, hiddenGemScore: 82, valueScore: 88,
      }),
      [80, 140, 200, 320, 500],
      0.15,
    )

    expect(localFavourite.rouletteScore).toBeGreaterThan(touristSpot.rouletteScore)
  })

  it('applies a tourist-trap penalty proportional to the risk', () => {
    const low = scoreFixture(
      makeRestaurant({ signals: { google: google() } }),
      makeIntelligence({ touristTrapRisk: 0.05 }),
    )
    const high = scoreFixture(
      makeRestaurant({ signals: { google: google() } }),
      makeIntelligence({ touristTrapRisk: 0.8 }),
    )
    const lowPenalty = low.penalties.find((p) => p.key === 'tourist_trap')?.points ?? 0
    const highPenalty = high.penalties.find((p) => p.key === 'tourist_trap')!.points
    expect(highPenalty).toBeLessThan(lowPenalty)
    expect(highPenalty).toBeCloseTo(-16, 0) // 0.8 x 20-point maximum
  })
})

describe('New restaurant protection', () => {
  it('does not punish a strong new opening for a thin record', () => {
    const intelligence = makeIntelligence({ foodQualityScore: 85, localLoveScore: 70 })

    const brandNew = scoreFixture(
      makeRestaurant({
        id: 'new',
        openedAt: '2026-05-01',
        signals: { google: google({ reviewCount: 45, reviewVelocity: 15, ratingTrend: 0.2 }) },
      }),
      intelligence,
    )
    const established = scoreFixture(
      makeRestaurant({
        id: 'old',
        openedAt: '2015-01-01',
        signals: { google: google({ reviewCount: 1200, reviewVelocity: 9 }) },
      }),
      intelligence,
    )

    // Within a few points — the new place is not disqualified by its age.
    expect(brandNew.rouletteScore).toBeGreaterThan(established.rouletteScore - 8)
  })

  it('suppresses suspicious-review penalties for very new restaurants', () => {
    const score = scoreFixture(
      makeRestaurant({
        openedAt: '2026-07-15',
        signals: { google: google({ rating: 4.9, reviewCount: 400, reviewVelocity: 200 }) },
      }),
      makeIntelligence(),
    )
    expect(score.penalties.find((p) => p.key === 'suspicious_reviews')).toBeUndefined()
  })
})

describe('Sentiment decline', () => {
  it('penalises a restaurant whose recent reviews are sliding', () => {
    const score = scoreFixture(
      makeRestaurant({ signals: { google: google({ ratingTrend: -0.4 }) } }),
      makeIntelligence(),
    )
    const penalty = score.penalties.find((p) => p.key === 'sentiment_decline')
    expect(penalty).toBeDefined()
    expect(penalty!.points).toBeLessThan(-5)
  })

  it('leaves a stable restaurant alone', () => {
    const score = scoreFixture(
      makeRestaurant({ signals: { google: google({ ratingTrend: 0.05 }) } }),
      makeIntelligence(),
    )
    expect(score.penalties.find((p) => p.key === 'sentiment_decline')).toBeUndefined()
  })
})

describe('Explainability', () => {
  it('decomposes influence against a neutral baseline, not raw contribution', () => {
    const score = scoreFixture(
      makeRestaurant({ signals: { google: google() } }),
      makeIntelligence({ foodQualityScore: 40, localLoveScore: 95 }),
    )
    const { positive, negative } = influentialSignals(score)

    // A 30-point component scoring 40/100 is a drag, despite its large weight.
    expect(negative.some((n) => n.label === 'Food quality')).toBe(true)
    expect(positive.some((p) => p.label === 'Local & Reddit love')).toBe(true)
    // Ranked strongest-first in both directions.
    expect(positive[0].points).toBeGreaterThanOrEqual(positive.at(-1)!.points)
    expect(negative[0].points).toBeLessThanOrEqual(negative.at(-1)!.points)
  })

  it('gives every component a human-readable explanation', () => {
    const score = scoreFixture(
      makeRestaurant({ signals: { google: google() } }),
      makeIntelligence(),
    )
    for (const component of score.components) {
      expect(component.explanation.length).toBeGreaterThan(10)
    }
  })
})

/**
 * Evidence-aware weighting.
 *
 * Found by running the pipeline against live Google data with no Reddit or
 * editorial key: the best restaurant in Soho scored 40/100, because 25 of the
 * 100 points were unreachable rather than unearned. The score has to describe
 * the restaurant, not our API configuration.
 */
describe('Scoring with only some sources configured', () => {
  const onlyGoogle = () =>
    scoreFixture(
      makeRestaurant({ signals: { google: google() } }),
      makeIntelligence({ localLoveScore: 0, editorialScore: 0 }),
      [100, 200, 400, 800, 1600],
      0.3,
      ['google'],
    )

  const everything = () =>
    scoreFixture(makeRestaurant({ signals: { google: google() } }), makeIntelligence())

  it('drops components no configured source can evidence', () => {
    const keys = onlyGoogle().components.map((c) => c.key)
    expect(keys).not.toContain('editorial')
    // One platform cannot corroborate itself.
    expect(keys).not.toContain('consistency')
    expect(keys).toContain('food_quality')
  })

  /**
   * `local_love` survives a Google-only configuration on purpose. Reddit is
   * its best evidence, not its only evidence — review text carries
   * repeat-visit and residency language — and after Reddit refused API access
   * for this project, dropping the component outright would have surrendered a
   * fifth of the model permanently.
   */
  it('keeps local love, which review text can also evidence', () => {
    expect(onlyGoogle().components.map((c) => c.key)).toContain('local_love')
  })

  it('renormalises so the score still spans 0-100', () => {
    const score = onlyGoogle()
    const weightInPlay = score.components.reduce((a, c) => a + c.weight, 0)
    const summed = score.components.reduce((a, c) => a + c.contribution, 0)

    expect(weightInPlay).toBeLessThan(100)
    expect(score.baseScore).toBeCloseTo((summed * 100) / weightInPlay, 1)
    expect(score.baseScore).toBeGreaterThan(summed)
  })

  it('reports how much of the model had evidence behind it', () => {
    expect(onlyGoogle().evidenceCoverage).toBeLessThan(1)
    expect(everything().evidenceCoverage).toBe(1)
  })

  it('changes nothing when every source is configured', () => {
    const score = everything()
    const summed = score.components.reduce((a, c) => a + c.contribution, 0)
    expect(score.components).toHaveLength(7)
    expect(score.baseScore).toBeCloseTo(summed, 1)
  })

  /**
   * The distinction that makes dropping components safe: a source we never
   * asked is not the same as a source that answered "nothing".
   *
   * Adding editorial to the live list without any editorial record must pull
   * the score down, because that zero is now earned. If absence were treated
   * as "no data, renormalise it away", the engine would quietly reward
   * restaurants for being uncovered — the exact bias it exists to fight.
   *
   * The equivalent guarantee for Reddit now lives in the analyzer, where a
   * silent Reddit record scores far below no Reddit record at all; see
   * intelligence.test.ts.
   */
  it('counts a live source that found nothing as a genuine zero', () => {
    // Both runs see the same restaurant and the same two rating platforms, so
    // every other component is identical and `consistency` cannot flip. The
    // only difference is whether editorial was asked.
    const restaurant = makeRestaurant({ signals: { google: google() } })
    const intelligence = makeIntelligence({ editorialScore: 0 })
    const score = (liveSources: SourceName[]) =>
      scoreFixture(restaurant, intelligence, [100, 200, 400, 800, 1600], 0.3, liveSources)

    const notAsked = score(['google', 'yelp'])
    const askedAndSilent = score(['google', 'yelp', 'editorial'])

    expect(notAsked.components.map((c) => c.key)).not.toContain('editorial')
    expect(askedAndSilent.components.find((c) => c.key === 'editorial')!.raw).toBe(0)
    expect(askedAndSilent.baseScore).toBeLessThan(notAsked.baseScore)
  })
})
