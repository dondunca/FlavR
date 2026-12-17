import type { ScoredRestaurant } from './db/types'
import { formatDistance, walkingMinutes } from './geo'
import { influentialSignals } from './scoring/restaurantScore'
import type { SignalInfluence } from './scoring/types'
import { explainAffinity, type TasteGraph } from './recommendation/tasteGraph'
import { CUISINES } from './restaurants/types'
import { config } from './config'
import { editorialSource } from './restaurants/editorial'

/**
 * Shapes engine output into what the result screen shows.
 *
 * Kept out of the React layer so the copy rules — three chips, two sentences,
 * no jargon — are testable and consistent everywhere they appear.
 */

export interface IntelligenceChip {
  icon: string
  label: string
}

export interface ResultDTO {
  id: string
  name: string
  cuisines: string[]
  neighbourhood: string
  priceLabel: string
  priceLevel: number
  rating: number | null
  reviewCount: number | null
  rouletteScore: number
  distanceLabel: string
  walkingMinutes: number
  explanation: string
  chips: IntelligenceChip[]
  summary: string
  mapsUrl: string
  menuUrl: string | null
  /** True when any displayed figure came from the bundled demo corpus. */
  isDemoData: boolean
  artSeed: string
  photoUrl: string | null
}

export interface WhyDTO {
  rouletteScore: number
  baseScore: number
  components: { key: string; label: string; raw: number; weight: number; explanation: string }[]
  penalties: { key: string; label: string; points: number; reason: string }[]
  positive: SignalInfluence[]
  negative: SignalInfluence[]
  sources: {
    google: { rating: number; reviewCount: number; demo: boolean } | null
    yelp: { rating: number; reviewCount: number; demo: boolean } | null
    reddit: {
      organicMentions: number
      distinctRecommenders: number
      sentiment: number
      /** True when these numbers are generated rather than fetched. */
      demo: boolean
      /**
       * A few of the organic mentions, shown as attributed citations. Reddit
       * is the source of the recommendation, so it gets the credit and the
       * link — we quote, we do not republish.
       */
      quotes: {
        subreddit: string
        threadTitle: string
        excerpt: string
        permalink: string
      }[]
    } | null
    editorial: { source: string; title: string; year: number }[]
  }
  attributes: { label: string; value: number }[]
  personalisation: string | null
  analyzer: 'llm' | 'heuristic'
}

const PRICE_LABEL = ['', '£', '££', '£££', '££££']

const CUISINE_LABEL = new Map(CUISINES.map((c) => [c.id, c.label]))

/**
 * Exactly three chips, chosen by what is most decisive about this restaurant.
 *
 * The brief is explicit that the result screen must not overwhelm, so this
 * ranks candidate chips and takes the top three rather than showing every
 * true statement.
 */
export function buildChips(entry: ScoredRestaurant): IntelligenceChip[] {
  const { intelligence, restaurant } = entry
  const candidates: { icon: string; label: string; weight: number }[] = []

  if (intelligence.hiddenGemScore >= 70) {
    candidates.push({ icon: '💎', label: 'Hidden gem', weight: intelligence.hiddenGemScore })
  }
  if (intelligence.localLoveScore >= 70) {
    candidates.push({ icon: '🔥', label: 'Local favourite', weight: intelligence.localLoveScore })
  }
  if (intelligence.valueScore >= 78) {
    candidates.push({ icon: '💸', label: 'Exceptional value', weight: intelligence.valueScore })
  }
  if (intelligence.editorialScore >= 60) {
    candidates.push({ icon: '📖', label: 'Critically acclaimed', weight: intelligence.editorialScore })
  }
  if (intelligence.authenticityScore >= 80) {
    candidates.push({ icon: '🌍', label: 'The real thing', weight: intelligence.authenticityScore })
  }
  if (restaurant.chainTier === 'independent' && intelligence.foodQualityScore >= 80) {
    candidates.push({ icon: '👨‍🍳', label: 'Chef-led independent', weight: intelligence.foodQualityScore })
  }

  // The single most useful chip: what to actually order.
  const dish = intelligence.positiveThemes.find((t) => t.dish)
  if (dish?.dish) {
    candidates.push({
      icon: '🍽️',
      label: `${capitalise(dish.dish)} is the move`,
      weight: 200, // always wins a slot when present
    })
  }

  // One honest warning is worth more than a third piece of praise.
  const warning = intelligence.negativeThemes[0]
  if (warning) {
    candidates.push({ icon: '⚠️', label: warning.label, weight: 90 })
  }

  return candidates
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 3)
    .map(({ icon, label }) => ({ icon, label }))
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** Two sentences, plain language, no numbers the user has to interpret. */
export function buildExplanation(entry: ScoredRestaurant): string {
  const { intelligence, restaurant } = entry
  const parts: string[] = []

  const scale =
    intelligence.hiddenGemScore >= 70
      ? 'A tiny neighbourhood favourite'
      : intelligence.localLoveScore >= 75
        ? 'A local institution'
        : intelligence.editorialScore >= 70
          ? 'A critics’ pick'
          : 'A dependable neighbourhood spot'

  // Cuisine names are proper adjectives — "for British", not "for british".
  const cuisine = restaurant.cuisines[0]
    ? (CUISINE_LABEL.get(restaurant.cuisines[0]) ?? '')
    : ''

  parts.push(`${scale}${cuisine ? ` for ${cuisine}` : ''}.`)

  const dish = intelligence.positiveThemes.find((t) => t.dish)?.dish
  const organic = entry.restaurant.signals.reddit?.mentions.filter((m) => m.organic).length ?? 0

  /**
   * Naming Reddit is only honest when the Reddit adapter is actually live.
   * Without credentials the mentions are generated demonstration data, and a
   * sentence asserting cross-source agreement would claim a measurement the
   * app has not made — exactly the sort of unsupported claim App Review reads
   * as misleading, and a third-party brand we have no standing to invoke.
   * The dish itself comes from review text, so that half still holds.
   */
  const namesReddit = organic > 0 && config.reddit.isLive()

  if (dish && namesReddit) {
    parts.push(`Locals repeatedly recommend the ${dish}, and it scores unusually well across Google and Reddit.`)
  } else if (dish) {
    parts.push(`Reviewers keep coming back to the ${dish}.`)
  } else if (namesReddit) {
    parts.push('Recommended organically by locals rather than by press.')
  } else if (intelligence.valueScore >= 75) {
    parts.push('Consistently described as strong value for the cooking.')
  } else {
    parts.push(intelligence.summary || 'Scores well across every source we check.')
  }

  return parts.join(' ')
}

/**
 * @param displayScore Score to publish. Defaults to the stored score; the spin
 *   endpoint passes the effective score so the number on screen is the one
 *   selection actually used.
 */
export function toResultDTO(entry: ScoredRestaurant, displayScore?: number): ResultDTO {
  const { restaurant, intelligence, score } = entry
  const google = restaurant.signals.google
  const meters = entry.distanceMeters ?? 0

  return {
    id: restaurant.id,
    name: restaurant.name,
    cuisines: restaurant.cuisines.map((c) => CUISINE_LABEL.get(c) ?? c),
    neighbourhood: restaurant.neighbourhood,
    priceLabel: PRICE_LABEL[restaurant.priceLevel] ?? '££',
    priceLevel: restaurant.priceLevel,
    rating: google?.rating ?? null,
    reviewCount: google?.reviewCount ?? null,
    rouletteScore: Math.round(displayScore ?? score.rouletteScore),
    distanceLabel: formatDistance(meters),
    walkingMinutes: walkingMinutes(meters),
    explanation: buildExplanation(entry),
    chips: buildChips(entry),
    summary: intelligence.summary,
    mapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
      `${restaurant.name} ${restaurant.neighbourhood} London`,
    )}`,
    menuUrl: restaurant.menuUrl ?? restaurant.website,
    isDemoData: restaurant.provenance === 'mock',
    artSeed: restaurant.id,
    photoUrl: restaurant.photoUrl,
  }
}

export function toWhyDTO(entry: ScoredRestaurant, taste: TasteGraph | null): WhyDTO {
  const { restaurant, intelligence, score } = entry
  const { positive, negative } = influentialSignals(score)
  const isDemo = restaurant.provenance === 'mock'
  const reddit = restaurant.signals.reddit
  const organic = reddit?.mentions.filter((m) => m.organic) ?? []

  return {
    rouletteScore: Math.round(score.rouletteScore),
    baseScore: Math.round(score.baseScore),
    components: score.components.map((c) => ({
      key: c.key, label: c.label, raw: c.raw, weight: c.weight, explanation: c.explanation,
    })),
    penalties: score.penalties.map((p) => ({
      key: p.key, label: p.label, points: p.points, reason: p.reason,
    })),
    positive: positive.slice(0, 4),
    negative: negative.slice(0, 4),
    sources: {
      // Each row carries whether it was actually fetched. The home screen
      // discloses the corpus as a whole, but this sheet is where the figures
      // are read closely, so the label has to travel with them.
      //
      // Liveness is taken from the record's own provenance stamp first and
      // the adapter's configuration second. Configuration alone is not
      // enough: a Google key can be present while the corpus being served is
      // still the generated snapshot, which would leave invented review
      // counts for a real, named restaurant sitting on the screen unlabelled.
      //
      // `provenance` is the aggregate across contributing sources, so this
      // over-labels rather than under-labels when one source is live and
      // another is not. That is the safe direction for the error to run.
      google: restaurant.signals.google
        ? {
            rating: restaurant.signals.google.rating,
            reviewCount: restaurant.signals.google.reviewCount,
            demo: isDemo || !config.google.isLive(),
          }
        : null,
      yelp: restaurant.signals.yelp
        ? {
            rating: restaurant.signals.yelp.rating,
            reviewCount: restaurant.signals.yelp.reviewCount,
            demo: isDemo || !config.yelp.isLive(),
          }
        : null,
      reddit: reddit
        ? {
            organicMentions: organic.length,
            distinctRecommenders: reddit.distinctRecommenders,
            sentiment: intelligence.redditSentimentScore,
            demo: isDemo || !config.reddit.isLive(),
            // Only quote mentions we can link back to a real thread. The
            // demo corpus's excerpts are generated text, and showing them
            // under an "r/london" byline would present invented words as
            // something a real person actually posted about a real business.
            //
            // The test is positive — the adapter must be live AND the mention
            // must carry a reddit.com permalink — rather than "permalink is
            // not null". A missing key is `undefined`, which passes a `!==
            // null` check, so the negative form let generated quotes through
            // and shipped them under real subreddit names.
            //
            // Highest-voted first: the mentions the community itself endorsed.
            quotes: (config.reddit.isLive() ? organic : [])
              .filter((m): m is typeof m & { permalink: string } =>
                typeof m.permalink === 'string' &&
                m.permalink.startsWith('https://www.reddit.com/'),
              )
              .sort((a, b) => b.score - a.score)
              .slice(0, 3)
              .map((m) => ({
                subreddit: m.subreddit,
                threadTitle: m.threadTitle,
                excerpt: m.excerpt,
                permalink: m.permalink,
              })),
          }
        : null,
      // Same rule as the Reddit quotes. An editorial citation names a real
      // publication and, in the case of a Bib Gourmand, a real award. Without
      // a live editorial provider those entries are generated, so asserting
      // them about a named restaurant would be inventing a credential on that
      // business's behalf.
      editorial: (editorialSource.isLive()
        ? (restaurant.signals.editorial?.mentions ?? [])
        : []
      ).map((m) => ({
        source: m.source, title: m.title, year: m.year,
      })),
    },
    attributes: [
      { label: 'Food quality', value: intelligence.foodQualityScore },
      { label: 'Local love', value: intelligence.localLoveScore },
      { label: 'Value', value: intelligence.valueScore },
      { label: 'Hidden gem', value: intelligence.hiddenGemScore },
      { label: 'Authenticity', value: intelligence.authenticityScore },
      { label: 'Consistency', value: intelligence.consistencyScore },
    ],
    personalisation: taste ? explainAffinity(taste, entry) : null,
    analyzer: intelligence.analyzer,
  }
}
