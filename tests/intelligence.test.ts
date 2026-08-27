import { describe, expect, it } from 'vitest'
import {
  detectCategories,
  extractPhrases,
  prevalenceOf,
  sentenceSentiment,
} from '@/services/intelligence/textAnalysis'
import { analyzeHeuristically } from '@/services/intelligence/reviewIntelligence'
import { classifyMention, lexicalSentiment } from '@/services/restaurants/reddit'
import { redditFor } from '@/data/seed/generate'
import { LONDON_SEED } from '@/data/seed/london'
import { makeRestaurant } from './factories'
import type { GoogleSignals, RedditSignals } from '@/services/restaurants/types'

describe('sentenceSentiment', () => {
  it('reads praise as positive and complaint as negative', () => {
    expect(sentenceSentiment('The food was absolutely delicious.')).toBeGreaterThan(0.7)
    expect(sentenceSentiment('The food was bland and disappointing.')).toBeLessThan(0.3)
  })

  /** Without negation handling, "not amazing" scores as praise. */
  it('handles negation', () => {
    const positive = sentenceSentiment('The service was amazing.')
    const negated = sentenceSentiment('The service was not amazing.')
    expect(negated).toBeLessThan(positive)
    expect(negated).toBeLessThan(0.5)
  })

  it('is mildly positive when no sentiment words appear', () => {
    const neutral = sentenceSentiment('We went on a Tuesday evening.')
    expect(neutral).toBeGreaterThan(0.4)
    expect(neutral).toBeLessThan(0.7)
  })
})

describe('extractPhrases', () => {
  /**
   * The distinction the whole layer rests on: a theme is something several
   * independent reviewers said, not one person's opinion quoted back.
   */
  it('requires support from multiple reviews', () => {
    const reviews = [
      'The al pastor was incredible.',
      'The al pastor is the best in London.',
      'Get the al pastor, seriously.',
      'The horchata was fine I suppose.',
    ]
    const phrases = extractPhrases(reviews, { minSupport: 3 })
    const labels = phrases.map((p) => p.phrase)

    expect(labels.some((l) => l.includes('pastor'))).toBe(true)
    expect(labels.some((l) => l.includes('horchata'))).toBe(false)
  })

  it('flags food phrases as dishes', () => {
    const reviews = [
      'The beef shin pappardelle was superb.',
      'Came back for the beef shin pappardelle.',
      'That beef shin pappardelle is worth the queue.',
    ]
    const dishes = extractPhrases(reviews, { minSupport: 2 }).filter((p) => p.isDish)
    expect(dishes.length).toBeGreaterThan(0)
    expect(dishes[0].phrase).toContain('pappardelle')
  })

  /**
   * Dish labels are shown to users on a chip, so the phrase has to be the name
   * of the thing to order — not the reviewer's adjective ("best lamb chops")
   * and not trailing filler ("lamb chops around").
   */
  it('extracts a dish without surrounding opinion or filler words', () => {
    const reviews = Array(4).fill('The lamb chops were excellent, best lamb chops around.')
    const phrases = extractPhrases(reviews, { minSupport: 2 })

    expect(phrases.some((p) => p.phrase === 'lamb chops')).toBe(true)
    expect(phrases.some((p) => p.phrase.includes('best'))).toBe(false)
    expect(phrases.some((p) => p.phrase.includes('around'))).toBe(false)
  })

  it('returns nothing from a single review', () => {
    expect(extractPhrases(['The tacos were great.'], { minSupport: 3 })).toHaveLength(0)
  })
})

describe('detectCategories', () => {
  it('detects queues, value and tourist language as distinct themes', () => {
    const reviews = [
      'Be prepared to queue — after 19:30 it gets long.',
      'We waited nearly an hour. Worth it, but plan for it.',
      'Ridiculous value for the quality of the cooking.',
      'Clearly aimed at tourists — overpriced and forgettable.',
    ]
    const hits = detectCategories(reviews)

    expect(prevalenceOf(hits, 'queue')).toBeGreaterThan(0.3)
    expect(prevalenceOf(hits, 'value')).toBeGreaterThan(0)
    expect(prevalenceOf(hits, 'tourist')).toBeGreaterThan(0)
  })

  it('reports prevalence as a share of reviews so restaurants compare fairly', () => {
    const twoOfFour = detectCategories([
      'Be prepared to queue.', 'We waited nearly an hour.',
      'Lovely room.', 'Great staff.',
    ])
    expect(prevalenceOf(twoOfFour, 'queue')).toBeCloseTo(0.5, 1)
  })
})

describe('Reddit mention classification', () => {
  /**
   * The differentiator. An answer to "best tacos in London?" is worth far more
   * than the restaurant announcing its own new menu — collapsing them would
   * reproduce exactly the marketing-budget bias the product exists to avoid.
   */
  it('marks an answer to a recommendation thread as organic', () => {
    const mention = classifyMention({
      subreddit: 'london',
      threadTitle: 'Best tacos in London?',
      body: 'Casa Morita in Brixton, no question. Get the al pastor.',
      score: 84,
      createdAt: '2026-06-01',
      isSubmissionByRestaurant: false,
      dishVocabulary: ['al pastor'],
      permalink: null,
    })
    expect(mention.organic).toBe(true)
    expect(mention.dishes).toContain('al pastor')
  })

  it('marks a self-promotional post as non-organic', () => {
    const mention = classifyMention({
      subreddit: 'london',
      threadTitle: 'We have just launched our new menu at Casa Morita',
      body: 'Come and try our new menu this weekend.',
      score: 2,
      createdAt: '2026-06-01',
      isSubmissionByRestaurant: true,
      dishVocabulary: [],
      permalink: null,
    })
    expect(mention.organic).toBe(false)
  })

  it('carries a link back to the source thread, and never invents one', () => {
    const live = classifyMention({
      subreddit: 'london', threadTitle: 'Best tacos in London?',
      body: 'Sonora Taqueria, no contest.', score: 88,
      createdAt: '2026-06-01', isSubmissionByRestaurant: false, dishVocabulary: [],
      permalink: 'https://www.reddit.com/r/london/comments/abc123/best_tacos/def456/',
    })
    expect(live.permalink).toBe(
      'https://www.reddit.com/r/london/comments/abc123/best_tacos/def456/',
    )

    // The demo corpus has no real threads behind it. A fabricated reddit.com
    // URL would present invented content as a real post, so it must stay null.
    const mock = redditFor(LONDON_SEED[0])
    expect(mock.mentions.length).toBeGreaterThan(0)
    expect(mock.mentions.every((m) => m.permalink === null)).toBe(true)
  })

  it('detects underrated and overrated framing', () => {
    const underrated = classifyMention({
      subreddit: 'london', threadTitle: 'Underrated restaurants in Peckham?',
      body: 'Silk Road is criminally underrated.', score: 40,
      createdAt: '2026-06-01', isSubmissionByRestaurant: false, dishVocabulary: [],
      permalink: null,
    })
    const overrated = classifyMention({
      subreddit: 'london', threadTitle: 'Best restaurants in London?',
      body: 'Honestly it is a total tourist trap these days.', score: 12,
      createdAt: '2026-06-01', isSubmissionByRestaurant: false, dishVocabulary: [],
      permalink: null,
    })

    expect(underrated.callsUnderrated).toBe(true)
    expect(overrated.callsOverrated).toBe(true)
  })

  it('scores lexical sentiment in the right direction', () => {
    expect(lexicalSentiment('This place is incredible, best meal all year')).toBeGreaterThan(0.7)
    expect(lexicalSentiment('Overpriced and mediocre, avoid')).toBeLessThan(0.3)
  })
})

describe('Heuristic analyzer', () => {
  function analyze(reviews: string[], reddit?: RedditSignals) {
    const google: GoogleSignals = {
      placeId: 'p', rating: 4.6, reviewCount: 250, priceLevel: 2,
      reviewVelocity: 6, ratingTrend: 0,
      recentReviews: reviews.map((text, i) => ({
        text, rating: 5, createdAt: `2026-0${(i % 8) + 1}-01`,
      })),
      openingHours: null, photoUrl: null,
    }
    return analyzeHeuristically({
      restaurant: makeRestaurant({ signals: { google, ...(reddit ? { reddit } : {}) } }),
      neighbourhoodReviewCounts: [100, 200, 300, 500, 900],
      touristIndex: 0.2,
      chainProbability: 0.03,
    })
  }

  it('produces every structured attribute in range', () => {
    const result = analyze(['Excellent tacos.', 'The tacos are superb.', 'Great tacos.'])

    for (const key of [
      'foodQualityScore', 'authenticityScore', 'localLoveScore', 'valueScore',
      'serviceScore', 'consistencyScore', 'hypeVsQualityScore', 'hiddenGemScore',
      'redditSentimentScore', 'editorialScore',
    ] as const) {
      expect(result[key], key).toBeGreaterThanOrEqual(0)
      expect(result[key], key).toBeLessThanOrEqual(100)
    }
    expect(result.touristTrapRisk).toBeGreaterThanOrEqual(0)
    expect(result.touristTrapRisk).toBeLessThanOrEqual(1)
    expect(result.analyzer).toBe('heuristic')
  })

  it('surfaces a repeatedly-praised dish as a positive theme', () => {
    const result = analyze([
      'The al pastor was incredible.',
      'Get the al pastor, best in London.',
      'That al pastor is worth the trip.',
      'The al pastor tacos are unreal.',
    ])
    expect(result.positiveThemes.some((t) => t.dish?.includes('pastor'))).toBe(true)
  })

  it('surfaces queues as a negative theme without tanking food quality', () => {
    const result = analyze([
      'Incredible pasta. Be prepared to queue — after 19:30 it gets long.',
      'The pasta is superb. We waited nearly an hour. Worth it, but plan for it.',
      'Best pasta around. No bookings, so go early or expect to wait 40 minutes.',
    ])
    expect(result.negativeThemes.some((t) => /queue/i.test(t.label))).toBe(true)
    expect(result.foodQualityScore).toBeGreaterThan(50)
  })

  it('rates local love higher when organic Reddit recommendations exist', () => {
    const reviews = ['Great food.', 'Really good.', 'Very enjoyable.']
    const without = analyze(reviews)
    const withReddit = analyze(reviews, {
      distinctRecommenders: 9,
      mentions: Array.from({ length: 12 }, (_, i) => ({
        subreddit: 'london',
        threadTitle: 'Best Thai in London?',
        excerpt: 'This place, without question. Incredible food.',
        score: 40 + i,
        createdAt: '2026-06-01',
        organic: true,
        sentiment: 0.9,
        callsUnderrated: true,
        callsOverrated: false,
        dishes: [],
        permalink: null,
      })),
    })

    expect(withReddit.localLoveScore).toBeGreaterThan(without.localLoveScore + 20)
    expect(withReddit.hiddenGemScore).toBeGreaterThan(without.hiddenGemScore)
  })

  it('writes a non-empty summary', () => {
    const result = analyze(['Excellent tacos.', 'The tacos are superb.', 'Great tacos.'])
    expect(result.summary.length).toBeGreaterThan(15)
  })
})

/**
 * Local advocacy without Reddit.
 *
 * Reddit refused this project API access, and the original formula was 85%
 * Reddit-derived — so the whole 20-point component was being dropped. These
 * pin the review-text fallback that replaced it.
 */
describe('Local love from review text alone', () => {
  const analyzeText = (reviews: string[]) =>
    analyzeHeuristically({
      restaurant: makeRestaurant({
        signals: {
          google: {
            placeId: 'p', rating: 4.6, reviewCount: 250, priceLevel: 2,
            reviewVelocity: 6, ratingTrend: 0,
            recentReviews: reviews.map((text, i) => ({
              text, rating: 5, createdAt: `2026-0${(i % 8) + 1}-01`,
            })),
            openingHours: null, photoUrl: null,
          },
        },
      }),
      neighbourhoodReviewCounts: [100, 200, 300, 500, 900],
      touristIndex: 0.2,
      chainProbability: 0.03,
    }).localLoveScore

  const REGULARS = [
    'This is my local and I have been coming here for years.',
    'We come every Friday, never had a bad meal.',
    'Our go-to place, we live round the corner from here.',
    'Regulars here for over a decade, still the best on the street.',
    'A proper neighbourhood institution, locals know it well.',
  ]

  const VISITORS = [
    'Went here whilst visiting London for the weekend.',
    'Lovely spot on our trip, we were staying near Covent Garden.',
    'Ate here before our flight home, very convenient.',
    'First night in London and we stumbled across it.',
    'Great stop while sightseeing around the area.',
  ]

  const NEUTRAL = [
    'The pasta was very good and the room is pleasant.',
    'Service was attentive and the wine list is fair.',
    'Enjoyed the lamb, would order it again.',
    'Nice food, reasonable prices.',
    'Pleasant evening, no complaints.',
  ]

  it('reads regulars as strong local advocacy', () => {
    expect(analyzeText(REGULARS)).toBeGreaterThan(70)
  })

  it('reads a visitor-written review set as weak local advocacy', () => {
    expect(analyzeText(VISITORS)).toBeLessThan(35)
  })

  it('separates the two by a wide margin', () => {
    expect(analyzeText(REGULARS) - analyzeText(VISITORS)).toBeGreaterThan(40)
  })

  /** Thin evidence should land near neutral, not at zero. */
  it('stays mid-scale when reviews say nothing either way', () => {
    const neutral = analyzeText(NEUTRAL)
    expect(neutral).toBeGreaterThan(30)
    expect(neutral).toBeLessThan(60)
  })

  /**
   * The regression that the loose pattern caused: `/\blocals?\b/` matched
   * "locals would not eat here", so the tourist-trap phrase was counted as
   * evidence of local love.
   */
  it('does not read a tourist-trap complaint as local advocacy', () => {
    const damning = analyzeText([
      'Total tourist trap, locals would not eat here.',
      'Full of tourists, only busy because of where it is.',
      'Aimed at tourists, the locals would not bother.',
      'Overpriced spot that no local would choose.',
      'Only full because it sits next to the station.',
    ])
    expect(damning).toBeLessThanOrEqual(analyzeText(NEUTRAL))
  })

  /**
   * A Reddit record that mentions the restaurant nowhere is evidence, not
   * absence of evidence, and must score below having no Reddit record at all.
   */
  it('scores a silent Reddit record below no Reddit record', () => {
    const withSilentReddit = analyzeHeuristically({
      restaurant: makeRestaurant({
        signals: {
          google: {
            placeId: 'p', rating: 4.6, reviewCount: 250, priceLevel: 2,
            reviewVelocity: 6, ratingTrend: 0,
            recentReviews: NEUTRAL.map((text, i) => ({
              text, rating: 5, createdAt: `2026-0${(i % 8) + 1}-01`,
            })),
            openingHours: null, photoUrl: null,
          },
          reddit: { mentions: [], distinctRecommenders: 0 },
        },
      }),
      neighbourhoodReviewCounts: [100, 200, 300, 500, 900],
      touristIndex: 0.2,
      chainProbability: 0.03,
    }).localLoveScore

    expect(withSilentReddit).toBeLessThan(analyzeText(NEUTRAL))
  })
})
