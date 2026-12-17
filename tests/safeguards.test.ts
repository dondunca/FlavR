import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PLATFORM_PRIOR_MEAN,
  balancePlatforms,
  bayesianRating,
  crossPlatformAgreement,
  dampPopularity,
  newRestaurantProtection,
  normaliseWithinNeighbourhood,
  suspiciousReviewRisk,
} from '@/services/scoring/safeguards'
import { toWhyDTO } from '@/services/presentation'
import { makeCandidate } from './factories'

describe('Bayesian shrinkage — the anti-popularity mechanism', () => {
  /**
   * The case the product brief calls out by name. If this ever flips, the
   * engine has become a review-count sort and the product is dead.
   */
  it('ranks 4.8 from 180 reviews above 4.6 from 8,000', () => {
    const big = bayesianRating(4.6, 8000, PLATFORM_PRIOR_MEAN.google)
    const small = bayesianRating(4.8, 180, PLATFORM_PRIOR_MEAN.google)

    expect(big).toBeCloseTo(4.597, 2)
    expect(small).toBeCloseTo(4.65, 2)
    expect(small).toBeGreaterThan(big)
  })

  it('shrinks a tiny sample hard toward the platform mean', () => {
    // 5.0 from 3 reviews is not evidence of the best restaurant in London.
    const shrunk = bayesianRating(5.0, 3, PLATFORM_PRIOR_MEAN.google)
    expect(shrunk).toBeLessThan(4.3)
  })

  it('barely moves a large sample', () => {
    const shrunk = bayesianRating(4.6, 50_000, PLATFORM_PRIOR_MEAN.google)
    expect(Math.abs(shrunk - 4.6)).toBeLessThan(0.01)
  })

  it('shrinks toward each platform’s own mean, not a shared one', () => {
    // Same rating, same volume — Yelp's lower mean must not read as worse food.
    const google = bayesianRating(4.0, 40, PLATFORM_PRIOR_MEAN.google)
    const yelp = bayesianRating(4.0, 40, PLATFORM_PRIOR_MEAN.yelp)
    expect(google).toBeGreaterThan(yelp)
  })
})

describe('dampPopularity', () => {
  it('saturates so 8,000 reviews is not 44x more trustworthy than 180', () => {
    const few = dampPopularity(180)
    const many = dampPopularity(8000)
    expect(many / few).toBeLessThan(1.6)
    expect(many).toBeLessThanOrEqual(1)
  })

  it('returns zero confidence with no reviews', () => {
    expect(dampPopularity(0)).toBe(0)
  })
})

describe('normaliseWithinNeighbourhood — the tourist-volume fix', () => {
  it('scores the same review count differently by neighbourhood', () => {
    const coventGarden = [3000, 4500, 6000, 8000, 12000]
    const peckham = [80, 140, 200, 320, 500]

    // 400 reviews is unremarkable in Covent Garden, exceptional in Peckham.
    const inCoventGarden = normaliseWithinNeighbourhood(400, coventGarden)
    const inPeckham = normaliseWithinNeighbourhood(400, peckham)

    expect(inCoventGarden).toBeLessThan(0.2)
    expect(inPeckham).toBeGreaterThan(0.7)
    // The claim that matters: identical raw volume reads as a substantially
    // different signal depending on the neighbourhood it sits in.
    expect(inPeckham / inCoventGarden).toBeGreaterThan(5)
  })

  it('is neutral when there is nothing to compare against', () => {
    expect(normaliseWithinNeighbourhood(500, [])).toBe(0.5)
  })
})

describe('newRestaurantProtection', () => {
  it('disables volume penalties entirely for a brand-new opening', () => {
    const result = newRestaurantProtection('2026-08-01', new Date('2026-08-12'))
    expect(result.isNew).toBe(true)
    expect(result.volumePenaltyMultiplier).toBeLessThan(0.05)
  })

  it('ramps penalties back to full by 18 months', () => {
    const result = newRestaurantProtection('2024-06-01', new Date('2026-08-12'))
    expect(result.isNew).toBe(false)
    expect(result.volumePenaltyMultiplier).toBe(1)
  })

  it('treats unknown opening dates as established', () => {
    expect(newRestaurantProtection(null).isNew).toBe(false)
  })
})

describe('balancePlatforms', () => {
  it('caps a dominant platform and redistributes to the others', () => {
    const balanced = balancePlatforms({ google: 10, yelp: 1, reddit: 1 }, 0.5)
    const total = Object.values(balanced).reduce((a, b) => a + b, 0)
    expect(balanced.google / total).toBeLessThanOrEqual(0.51)
    // The trimmed evidence is redistributed, not discarded.
    expect(total).toBeCloseTo(12, 5)
  })

  it('leaves a single-platform case untouched', () => {
    expect(balancePlatforms({ google: 10 })).toEqual({ google: 10 })
  })
})

describe('crossPlatformAgreement', () => {
  it('reports agreement when platforms concur relative to their own means', () => {
    const agreement = crossPlatformAgreement([
      { value: 4.6, platformMean: PLATFORM_PRIOR_MEAN.google },
      { value: 4.1, platformMean: PLATFORM_PRIOR_MEAN.yelp },
    ])
    expect(agreement).toBeGreaterThan(0.9)
  })

  it('reports disagreement when they genuinely diverge', () => {
    const agreement = crossPlatformAgreement([
      { value: 4.8, platformMean: PLATFORM_PRIOR_MEAN.google },
      { value: 2.9, platformMean: PLATFORM_PRIOR_MEAN.yelp },
    ])
    expect(agreement).toBeLessThan(0.3)
  })
})

describe('suspiciousReviewRisk', () => {
  it('flags a near-perfect average at scale with no dissent', () => {
    const risk = suspiciousReviewRisk({
      rating: 4.9,
      reviewCount: 900,
      reviewVelocity: 20,
      monthsOpen: 40,
      ratingDistributionSpread: 0.1,
    })
    expect(risk).toBeGreaterThan(0.6)
  })

  it('does not flag a normal well-liked restaurant', () => {
    const risk = suspiciousReviewRisk({
      rating: 4.5,
      reviewCount: 600,
      reviewVelocity: 12,
      monthsOpen: 50,
      ratingDistributionSpread: 0.8,
    })
    expect(risk).toBe(0)
  })
})

describe('Reddit citations — the provenance guarantee', () => {
  const mention = (permalink: string | null, score: number) => ({
    subreddit: 'london',
    threadTitle: 'Best tacos in London?',
    excerpt: 'Sonora Taqueria, no contest.',
    score,
    createdAt: '2026-06-01',
    organic: true,
    sentiment: 0.9,
    callsUnderrated: false,
    callsOverrated: false,
    dishes: [],
    permalink,
  })

  const whyFor = (mentions: ReturnType<typeof mention>[]) =>
    toWhyDTO(
      makeCandidate('sonora', 80, {
        restaurant: { signals: { reddit: { mentions, distinctRecommenders: mentions.length } } },
      }),
      null,
    )

  /**
   * The demo corpus writes plausible-sounding excerpts that nobody ever
   * posted. Attributing those to a real subreddit would be presenting
   * invented words as a real person's comment, so an unlinkable mention is
   * never quoted — it may only contribute to the counts.
   */
  it('never quotes a mention it cannot link back to', () => {
    const why = whyFor([mention(null, 500)])
    expect(why.sources.reddit?.organicMentions).toBe(1)
    expect(why.sources.reddit?.quotes).toEqual([])
  })

  /**
   * The leak this guards against. `permalink` arriving as `undefined` rather
   * than `null` — a mention object built without the key at all — passed the
   * original `!== null` test, so generated excerpts were served under real
   * r/london and r/AskLondon bylines for real, named restaurants. Both
   * absent-key and explicit-null have to be refused.
   */
  it('never quotes a mention whose permalink key is missing entirely', () => {
    const { permalink: _dropped, ...withoutKey } = mention(null, 500)
    const why = whyFor([withoutKey as ReturnType<typeof mention>])
    expect(why.sources.reddit?.organicMentions).toBe(1)
    expect(why.sources.reddit?.quotes).toEqual([])
  })

  it('never quotes anything while the Reddit adapter is not live', () => {
    const why = whyFor([
      mention('https://www.reddit.com/r/london/comments/a/t/loud/', 340),
    ])
    expect(why.sources.reddit?.quotes).toEqual([])
  })

  it('quotes live mentions, highest-voted first, and links to the source', () => {
    // Quoting is gated on the adapter being live, so the scenario this
    // describes — real mentions carrying real permalinks — only exists with
    // credentials present.
    vi.stubEnv('REDDIT_CLIENT_ID', 'id')
    vi.stubEnv('REDDIT_CLIENT_SECRET', 'secret')

    const why = whyFor([
      mention('https://www.reddit.com/r/london/comments/a/t/quiet/', 4),
      mention('https://www.reddit.com/r/london/comments/a/t/loud/', 340),
      mention(null, 999),
    ])

    expect(why.sources.reddit?.quotes.map((q) => q.permalink)).toEqual([
      'https://www.reddit.com/r/london/comments/a/t/loud/',
      'https://www.reddit.com/r/london/comments/a/t/quiet/',
    ])
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })
})

describe('Source labelling — generated figures are never unlabelled', () => {
  /**
   * The failure this guards against is a configured API key masking
   * generated data. A Google key can be present while the corpus being
   * served is still the snapshot, and labelling from configuration alone
   * left invented review counts for a real, named restaurant on screen with
   * nothing to say they were invented.
   */
  it('labels every source demo when the record provenance is mock, keys or not', () => {
    vi.stubEnv('GOOGLE_PLACES_API_KEY', 'key')
    vi.stubEnv('YELP_API_KEY', 'key')
    vi.stubEnv('REDDIT_CLIENT_ID', 'id')
    vi.stubEnv('REDDIT_CLIENT_SECRET', 'secret')

    const why = toWhyDTO(
      makeCandidate('sonora', 80, {
        restaurant: {
          provenance: 'mock',
          signals: {
            google: {
              placeId: null,
              rating: 4.6,
              reviewCount: 3990,
              priceLevel: 2,
              reviewVelocity: 12,
              ratingTrend: 0,
              recentReviews: [],
              openingHours: null,
              photoUrl: null,
            },
            yelp: {
              businessId: null,
              rating: 4.3,
              reviewCount: 349,
              priceLevel: 2,
              categories: [],
              recentRating: 4.3,
              recentReviews: [],
            },
            reddit: { mentions: [], distinctRecommenders: 0 },
          },
        },
      }),
      null,
    )

    expect(why.sources.google?.demo).toBe(true)
    expect(why.sources.yelp?.demo).toBe(true)
    expect(why.sources.reddit?.demo).toBe(true)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })
})

describe('Editorial citations — the provenance guarantee', () => {
  /**
   * An editorial citation names a real publication, and a Bib Gourmand names
   * a real award. Without a live editorial provider those entries are
   * generated, so publishing them would invent a credential on a named
   * restaurant's behalf.
   */
  it('never cites editorial coverage while no provider is live', () => {
    const why = toWhyDTO(
      makeCandidate('sonora', 80, {
        restaurant: {
          signals: {
            editorial: {
              mentions: [
                {
                  source: 'timeout',
                  title: 'Time Out review: Sonora',
                  year: 2024,
                  url: 'https://www.timeout.com/london/restaurants/sonora',
                  sentiment: 0.9,
                },
              ],
            },
          },
        },
      }),
      null,
    )
    expect(why.sources.editorial).toEqual([])
  })
})
