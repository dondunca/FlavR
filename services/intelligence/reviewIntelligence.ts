import { config } from '../config'
import { authorityOf } from '../restaurants/editorial'
import type { Restaurant, RestaurantIntelligence, Theme } from '../restaurants/types'
import {
  PLATFORM_PRIOR_MEAN,
  bayesianRating,
  clamp01,
  dampPopularity,
  normaliseWithinNeighbourhood,
  ratingSpread,
  recencyWeightedMean,
  to100,
} from '../scoring/safeguards'
import {
  detectCategories,
  extractPhrases,
  prevalenceOf,
  titleCase,
  type CategoryHit,
} from './textAnalysis'
import { analyzeWithLLM } from './llmAnalyzer'

/**
 * Review intelligence layer.
 *
 * Turns raw reviews and Reddit comments into the structured attributes the
 * scoring engine consumes. Two implementations behind one function:
 *
 *   - heuristic (default): deterministic text mining, no API key, no cost,
 *     fully testable
 *   - llm: Claude reads the same text and returns the same shape
 *
 * The heuristic is not a placeholder — it is the fallback that keeps the
 * product working when the LLM is unavailable or too slow, and it is what the
 * unit tests assert against because it is deterministic.
 */

export interface IntelligenceInput {
  restaurant: Restaurant
  /** Review counts for every restaurant in the same neighbourhood. */
  neighbourhoodReviewCounts: number[]
  /** Tourist density of the neighbourhood, 0–1. */
  touristIndex: number
  chainProbability: number
}

/**
 * How well known this restaurant is *for its neighbourhood*, 0–1.
 *
 * Fame has to be judged locally. Measuring against an absolute yardstick makes
 * a 250-review Dalston grill look widely known simply because 250 is not a
 * small number in isolation — when in its own street it is one of the quietest
 * places on the road. Every "is this under-the-radar?" judgement below uses
 * this rather than the raw count.
 */
function relativeFame(input: IntelligenceInput): number {
  return normaliseWithinNeighbourhood(
    input.restaurant.signals.google?.reviewCount ?? 0,
    input.neighbourhoodReviewCounts,
  )
}

export async function analyzeRestaurant(
  input: IntelligenceInput,
): Promise<RestaurantIntelligence> {
  if (config.anthropic.isLive()) {
    const llm = await analyzeWithLLM(input).catch(() => null)
    // A failed or malformed LLM response must never take the product down;
    // the heuristic covers it silently.
    if (llm) {
      // Editorial strength is weighted arithmetic over known awards, so it is
      // computed the same way regardless of which analyzer ran.
      return { ...llm, editorialScore: to100(editorialStrength(input.restaurant)) }
    }
  }
  return analyzeHeuristically(input)
}

// ---------------------------------------------------------------------------
// Heuristic analyzer
// ---------------------------------------------------------------------------

export function analyzeHeuristically(input: IntelligenceInput): RestaurantIntelligence {
  const { restaurant, touristIndex, chainProbability } = input
  const { google, yelp, reddit, editorial } = restaurant.signals

  const googleTexts = (google?.recentReviews ?? []).map((r) => r.text).filter(Boolean)
  const yelpTexts = (yelp?.recentReviews ?? []).map((r) => r.text).filter(Boolean)
  const redditTexts = (reddit?.mentions ?? []).map((m) => m.excerpt).filter(Boolean)
  const platformTexts = [...googleTexts, ...yelpTexts]
  const allTexts = [...platformTexts, ...redditTexts]

  const categories = detectCategories(allTexts)
  const phrases = extractPhrases(allTexts, { minSupport: 2, maxPhrases: 14 })

  // -- ratings ---------------------------------------------------------------

  const googleAdjusted = google
    ? bayesianRating(google.rating, google.reviewCount, PLATFORM_PRIOR_MEAN.google)
    : null
  const yelpAdjusted = yelp
    ? bayesianRating(yelp.rating, yelp.reviewCount, PLATFORM_PRIOR_MEAN.yelp)
    : null

  // Normalise each platform onto 0–1 against its own mean before blending, so
  // Yelp's structurally lower scale does not read as lower quality.
  const normalised: { value: number; weight: number }[] = []
  if (googleAdjusted !== null && google) {
    normalised.push({
      value: clamp01((googleAdjusted - 3.0) / 1.9),
      weight: dampPopularity(google.reviewCount),
    })
  }
  if (yelpAdjusted !== null && yelp) {
    normalised.push({
      value: clamp01((yelpAdjusted - 2.5) / 2.0),
      weight: dampPopularity(yelp.reviewCount) * 0.8, // thinner UK coverage
    })
  }

  const weightSum = normalised.reduce((a, b) => a + b.weight, 0)
  const ratingQuality =
    weightSum > 0
      ? normalised.reduce((a, b) => a + b.value * b.weight, 0) / weightSum
      : 0.5

  // -- food quality ----------------------------------------------------------

  // Dish enthusiasm: how much of the review text is people praising specific
  // things to eat. Generic "nice place" reviews contribute nothing here.
  const dishPhrases = phrases.filter((p) => p.isDish)
  const dishEnthusiasm = dishPhrases.length
    ? dishPhrases.reduce((a, p) => a + p.sentiment * Math.min(1, p.support / 5), 0) /
      dishPhrases.length
    : 0.5

  const inconsistency = prevalenceOf(categories, 'inconsistent')
  const foodQuality = clamp01(
    ratingQuality * 0.6 + dishEnthusiasm * 0.4 - inconsistency * 0.25,
  )

  // -- local love ------------------------------------------------------------

  const organic = (reddit?.mentions ?? []).filter((m) => m.organic)
  const organicPositive = organic.filter((m) => m.sentiment > 0.5)
  const recencyBoost = recencyWeightedMean(
    organic.map((m) => ({ value: m.sentiment, date: m.createdAt })),
  )

  // Saturating on ~15 organic recommendations: the difference between 2 and 12
  // is enormous, between 40 and 60 almost nothing.
  const organicVolume = Math.min(1, Math.log1p(organicPositive.length) / Math.log1p(15))
  const distinctRatio = reddit?.distinctRecommenders
    ? Math.min(1, reddit.distinctRecommenders / Math.max(1, organic.length))
    : 0.5

  const localLanguage = prevalenceOf(categories, 'local')
  const repeatVisit = prevalenceOf(categories, 'repeat_visit')
  const visitorVoice = prevalenceOf(categories, 'visitor')

  /**
   * Local advocacy read from review text alone.
   *
   * This is the fallback when Reddit is unavailable, which for this project is
   * the permanent state: Reddit declined API access, and the previous formula
   * was 85% Reddit-derived, so the whole component was being dropped and 20 of
   * the 100 points of model weight went with it.
   *
   * Centred at 0.4 rather than 0, because five review texts not containing the
   * words "my local" is weak evidence of anything. Thin evidence should land
   * near neutral and let the other components decide; only actual language —
   * in either direction — moves it far.
   *
   * `repeat_visit` outweighs `local` deliberately. Calling a place your local
   * is an opinion; "we've been coming for fifteen years" is a report of
   * behaviour, and behaviour is what we are trying to measure.
   */
  const textLocalLove = clamp01(
    0.4 +
      Math.min(1, localLanguage * 3) * 0.3 +
      Math.min(1, repeatVisit * 4) * 0.35 -
      Math.min(1, visitorVoice * 2) * 0.35,
  )

  // With Reddit present its organic-mention evidence dominates, because
  // someone recommending a restaurant unprompted in a thread is a stronger
  // signal than the same person's phrasing in a review of it.
  const localLove = reddit
    ? clamp01(
        organicVolume * 0.5 +
          recencyBoost * 0.2 +
          distinctRatio * 0.15 +
          Math.min(1, localLanguage * 2) * 0.15,
      )
    : textLocalLove

  // -- reddit sentiment ------------------------------------------------------

  const redditSentiment = organic.length
    ? clamp01(
        organic.reduce((a, m) => a + m.sentiment * Math.log1p(Math.max(1, m.score)), 0) /
          organic.reduce((a, m) => a + Math.log1p(Math.max(1, m.score)), 0),
      )
    : 0.5

  // -- value -----------------------------------------------------------------

  const valueMentions = prevalenceOf(categories, 'value')
  const expensiveMentions = prevalenceOf(categories, 'expensive')
  // Quality per price band: a 4-star meal at £ is better value than the same
  // at ££££, and the review language corroborates or contradicts it.
  const priceExpectation = (restaurant.priceLevel - 1) / 3
  const value = clamp01(
    (foodQuality - priceExpectation * 0.55 + 0.25) * 0.6 +
      Math.min(1, valueMentions * 2.5) * 0.3 -
      Math.min(1, expensiveMentions * 2) * 0.2 +
      0.15,
  )

  // -- service ---------------------------------------------------------------

  const service = clamp01(
    0.6 +
      Math.min(1, prevalenceOf(categories, 'service_good') * 2) * 0.4 -
      Math.min(1, prevalenceOf(categories, 'service_bad') * 2) * 0.5,
  )

  // -- consistency -----------------------------------------------------------

  const allRatings = [
    ...(google?.recentReviews ?? []).map((r) => r.rating),
    ...(yelp?.recentReviews ?? []).map((r) => r.rating),
  ].filter((r) => r > 0)
  const spread = ratingSpread(allRatings)
  const consistency = clamp01(1 - spread / 1.6 - inconsistency * 0.3)

  // -- tourist trap risk -----------------------------------------------------

  const touristLanguage = prevalenceOf(categories, 'tourist')
  const localCounterweight = Math.min(1, localLanguage * 2)
  const touristTrapRisk = clamp01(
    touristIndex * 0.35 +
      Math.min(1, touristLanguage * 3) * 0.4 +
      Math.max(0, 0.5 - localLove) * 0.4 -
      localCounterweight * 0.25,
  )

  // -- hype vs quality -------------------------------------------------------

  const hypeLanguage = prevalenceOf(categories, 'hype')
  const editorialWeighted = editorialStrength(restaurant)
  const fame = relativeFame(input)

  // The gap that matters: lots of attention (reviews + press) but the people
  // who actually ate there are lukewarm.
  const attention = clamp01(fame * 0.6 + editorialWeighted * 0.4)
  const hypeGap = clamp01(attention - foodQuality)
  const hypeVsQuality = clamp01(1 - (hypeGap * 0.7 + Math.min(1, hypeLanguage * 3) * 0.5))

  // -- hidden gem ------------------------------------------------------------

  const underratedMentions = organic.filter((m) => m.callsUnderrated).length
  // Loved by the people who know it, but not widely known — measured against
  // the neighbourhood, so "quiet" means quiet for this street.
  const obscurity = 1 - fame
  const hiddenGem = clamp01(
    Math.min(localLove, obscurity) * 0.5 +
      obscurity * 0.15 +
      foodQuality * 0.15 +
      Math.min(1, underratedMentions / 4) * 0.25 -
      touristIndex * 0.1,
  )

  // -- authenticity ----------------------------------------------------------

  const authenticity = clamp01(
    0.5 +
      Math.min(1, prevalenceOf(categories, 'authentic') * 3) * 0.35 +
      (1 - chainProbability) * 0.2 -
      touristTrapRisk * 0.2,
  )

  // -- themes ----------------------------------------------------------------

  const { positiveThemes, negativeThemes } = buildThemes(phrases, categories)

  return {
    foodQualityScore: to100(foodQuality),
    authenticityScore: to100(authenticity),
    localLoveScore: to100(localLove),
    valueScore: to100(value),
    serviceScore: to100(service),
    consistencyScore: to100(consistency),
    touristTrapRisk: +touristTrapRisk.toFixed(3),
    chainProbability: +chainProbability.toFixed(3),
    hypeVsQualityScore: to100(hypeVsQuality),
    hiddenGemScore: to100(hiddenGem),
    redditSentimentScore: to100(redditSentiment),
    editorialScore: to100(editorialWeighted),
    positiveThemes,
    negativeThemes,
    summary: buildSummary(restaurant, {
      foodQuality,
      localLove,
      value,
      hiddenGem,
      touristTrapRisk,
      positiveThemes,
      negativeThemes,
    }),
    analyzer: 'heuristic',
  }
}

/** Editorial recognition weighted by each source's authority, with recency decay. */
export function editorialStrength(restaurant: Restaurant): number {
  const mentions = restaurant.signals.editorial?.mentions ?? []
  if (mentions.length === 0) return 0

  const currentYear = new Date().getFullYear()
  let total = 0
  for (const m of mentions) {
    const age = Math.max(0, currentYear - m.year)
    const recency = Math.pow(0.85, age) // a 2019 listicle is not 2026 evidence
    total += authorityOf(m.source) * m.sentiment * recency
  }
  // Saturating: three strong mentions is a signal, thirty is not ten times one.
  return clamp01(Math.log1p(total) / Math.log1p(2.6))
}

const CATEGORY_LABELS: Partial<Record<CategoryHit['category'], { label: string; positive: boolean }>> = {
  queue: { label: 'Expect a queue', positive: false },
  value: { label: 'Excellent value', positive: true },
  expensive: { label: 'Pricey for what it is', positive: false },
  service_good: { label: 'Warm service', positive: true },
  service_bad: { label: 'Service can be patchy', positive: false },
  tourist: { label: 'Draws a tourist crowd', positive: false },
  hype: { label: 'More hype than cooking', positive: false },
  decline: { label: 'Recent reviews slipping', positive: false },
  inconsistent: { label: 'Inconsistent between visits', positive: false },
  local: { label: 'Neighbourhood regulars', positive: true },
  repeat_visit: { label: 'People keep coming back', positive: true },
  visitor: { label: 'Mostly reviewed by visitors', positive: false },
  authentic: { label: 'Praised as authentic', positive: true },
  portion_small: { label: 'Small portions', positive: false },
  atmosphere: { label: 'Distinctive room', positive: true },
}

function buildThemes(
  phrases: ReturnType<typeof extractPhrases>,
  categories: CategoryHit[],
): { positiveThemes: Theme[]; negativeThemes: Theme[] } {
  const positiveThemes: Theme[] = []
  const negativeThemes: Theme[] = []

  // Dish themes first — "the al pastor is the move" is the most useful thing
  // this layer can produce.
  for (const p of phrases) {
    if (!p.isDish || p.support < 2) continue
    const theme: Theme = {
      label: `${titleCase(p.phrase)} repeatedly praised`,
      support: p.support,
      sentiment: p.sentiment,
      dish: p.phrase,
    }
    if (p.sentiment >= 0.55) positiveThemes.push(theme)
    else if (p.sentiment < 0.4) {
      negativeThemes.push({ ...theme, label: `${titleCase(p.phrase)} drew complaints` })
    }
  }

  for (const hit of categories) {
    const meta = CATEGORY_LABELS[hit.category]
    if (!meta || hit.prevalence < 0.12) continue
    const theme: Theme = {
      label: meta.label,
      support: hit.support,
      sentiment: hit.sentiment,
      dish: null,
    }
    if (meta.positive) positiveThemes.push(theme)
    else negativeThemes.push(theme)
  }

  return {
    positiveThemes: positiveThemes.sort((a, b) => b.support - a.support).slice(0, 6),
    negativeThemes: negativeThemes.sort((a, b) => b.support - a.support).slice(0, 4),
  }
}

function buildSummary(
  restaurant: Restaurant,
  ctx: {
    foodQuality: number
    localLove: number
    value: number
    hiddenGem: number
    touristTrapRisk: number
    positiveThemes: Theme[]
    negativeThemes: Theme[]
  },
): string {
  const parts: string[] = []

  const dish = ctx.positiveThemes.find((t) => t.dish)?.dish
  const scale =
    ctx.hiddenGem > 0.6 ? 'A little-known neighbourhood favourite' :
    ctx.localLove > 0.7 ? 'A local institution' :
    ctx.foodQuality > 0.8 ? 'A seriously good kitchen' :
    'A dependable local option'

  parts.push(`${scale}.`)

  if (dish) parts.push(`Reviewers keep coming back to the ${dish}.`)
  if (ctx.value > 0.72) parts.push('Consistently described as strong value.')
  else if (ctx.value < 0.35) parts.push('People rate the cooking but flag the prices.')

  if (ctx.localLove > 0.65) parts.push('Recommended organically by locals rather than by press.')
  if (ctx.touristTrapRisk > 0.6) parts.push('Reviews suggest it leans on passing trade.')

  const warning = ctx.negativeThemes[0]
  if (warning) parts.push(`${warning.label}.`)

  return parts.join(' ')
}
