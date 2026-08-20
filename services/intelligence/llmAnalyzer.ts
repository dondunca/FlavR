import Anthropic from '@anthropic-ai/sdk'
import { config } from '../config'
import type { RestaurantIntelligence } from '../restaurants/types'
import type { IntelligenceInput } from './reviewIntelligence'

/**
 * LLM review-analysis layer.
 *
 * Reads the same review text the heuristic analyzer reads and returns the same
 * structured shape, so the scoring engine cannot tell which one produced it.
 * Off unless ANTHROPIC_API_KEY is set; `analyzeRestaurant` falls back to the
 * heuristic analyzer whenever this returns null or throws.
 *
 * Why an LLM helps here: counting stars is easy, but "locals say order the
 * tacos, not the burritos" and "the queue after 19:30 is the real cost" are
 * judgements about recurring meaning across dozens of reviews. That is the
 * part worth spending a model call on.
 */

/**
 * Haiku 4.5 by default.
 *
 * This job is structured extraction over a fixed evidence block with a strict
 * output schema — the reasoning is shallow and the shape is enforced by the
 * schema rather than by model judgement. That is squarely Haiku's job, and it
 * runs once per shortlisted restaurant, so model choice is the difference
 * between a trivial bill and a serious one at corpus scale.
 *
 * Override with ANTHROPIC_ANALYZER_MODEL if you want to compare quality.
 */
const MODEL = process.env.ANTHROPIC_ANALYZER_MODEL ?? 'claude-haiku-4-5'

/**
 * Haiku 4.5 predates the adaptive-thinking and effort parameters — sending
 * `output_config.effort` or `thinking: {type:"adaptive"}` is a 400 on this
 * model. Structured extraction does not need thinking anyway, so both are
 * simply omitted, and the newer parameters are only attached when the caller
 * has explicitly opted into a model that supports them.
 */
const SUPPORTS_EFFORT = /claude-(opus-[45]|sonnet-[45]|fable-5|mythos-5)/.test(MODEL)

/**
 * Structured output schema. `strict`-style constraints (additionalProperties:
 * false, exhaustive required lists) are what make the response safe to consume
 * without defensive parsing downstream.
 */
const THEME_SCHEMA = {
  type: 'object',
  properties: {
    label: { type: 'string', description: 'Short phrase shown to the user, e.g. "Al pastor is the move"' },
    support: { type: 'integer', description: 'How many distinct reviews support this theme' },
    sentiment: { type: 'number', description: '0 to 1' },
    dish: { type: ['string', 'null'], description: 'Named dish if this theme is about something to order' },
  },
  required: ['label', 'support', 'sentiment', 'dish'],
  additionalProperties: false,
} as const

const SCHEMA = {
  type: 'object',
  properties: {
    foodQualityScore: { type: 'integer', description: '0-100. Cooking quality as evidenced by the reviews.' },
    authenticityScore: { type: 'integer', description: '0-100.' },
    localLoveScore: { type: 'integer', description: '0-100. How hard locals push it unprompted.' },
    valueScore: { type: 'integer', description: '0-100. Quality relative to price paid.' },
    serviceScore: { type: 'integer', description: '0-100.' },
    consistencyScore: { type: 'integer', description: '0-100. How reliable it is visit to visit.' },
    touristTrapRisk: { type: 'number', description: '0 to 1. Coasting on location and passing trade.' },
    hypeVsQualityScore: { type: 'integer', description: '0-100. HIGH means the cooking justifies the attention; LOW means hype exceeds substance.' },
    hiddenGemScore: { type: 'integer', description: '0-100. Loved by those who know it, but not widely known.' },
    redditSentimentScore: { type: 'integer', description: '0-100.' },
    positiveThemes: { type: 'array', items: THEME_SCHEMA },
    negativeThemes: { type: 'array', items: THEME_SCHEMA },
    summary: { type: 'string', description: 'One or two sentences on what people consistently say.' },
  },
  required: [
    'foodQualityScore', 'authenticityScore', 'localLoveScore', 'valueScore',
    'serviceScore', 'consistencyScore', 'touristTrapRisk', 'hypeVsQualityScore',
    'hiddenGemScore', 'redditSentimentScore', 'positiveThemes', 'negativeThemes',
    'summary',
  ],
  additionalProperties: false,
} as const

const SYSTEM = `You analyse restaurant reviews for a recommendation engine whose job is to find where a food-obsessed local would actually send someone.

Read the evidence and report what reviewers *consistently* say. Some rules that matter:

- A theme needs support from several independent reviews. One person's strong opinion is not a theme.
- Weight organic Reddit recommendations — someone answering "best tacos in London?" with this restaurant — far above anything that reads like the restaurant promoting itself.
- Separate attention from quality. A place with enormous review volume and lukewarm text has a hype problem; say so via a low hypeVsQualityScore.
- Treat "underrated", "nobody knows about it", "my local" as hidden-gem and local-love evidence. Treat "tourist trap", "only busy because of where it is" as the opposite.
- Name specific dishes when reviewers repeatedly name them. "Order the al pastor, not the burrito" is the single most useful thing you can extract.
- Be honest about weaknesses. Queues, inconsistency, and slipping standards belong in negativeThemes.

Base every score on the evidence provided. Do not use outside knowledge about the restaurant.`

let client: Anthropic | null = null

function getClient(): Anthropic {
  if (!client) client = new Anthropic({ apiKey: config.anthropic.apiKey()! })
  return client
}

function buildEvidence(input: IntelligenceInput): string {
  const { restaurant } = input
  const { google, yelp, reddit, editorial } = restaurant.signals
  const parts: string[] = []

  parts.push(`Restaurant: ${restaurant.name}`)
  parts.push(`Neighbourhood: ${restaurant.neighbourhood} (tourist density ${input.touristIndex.toFixed(2)} of 1)`)
  parts.push(`Cuisines: ${restaurant.cuisines.join(', ') || 'unknown'}`)
  parts.push(`Price level: ${'£'.repeat(restaurant.priceLevel)}`)
  parts.push(`Classified as: ${restaurant.chainTier.replace(/_/g, ' ')}`)

  if (google) {
    parts.push(
      `\n## Google\nRating ${google.rating} from ${google.reviewCount} reviews. ` +
        `Review velocity ${google.reviewVelocity}/month. Recent rating trend ${google.ratingTrend >= 0 ? '+' : ''}${google.ratingTrend}.`,
    )
    parts.push(
      google.recentReviews
        .map((r) => `- [${r.createdAt}] ${r.rating}/5: ${r.text}`)
        .join('\n'),
    )
  }

  if (yelp) {
    parts.push(
      `\n## Yelp\nRating ${yelp.rating} from ${yelp.reviewCount} reviews. Trailing 6-month rating ${yelp.recentRating}.`,
    )
    parts.push(yelp.recentReviews.map((r) => `- [${r.createdAt}] ${r.rating}/5: ${r.text}`).join('\n'))
  }

  if (reddit) {
    const organic = reddit.mentions.filter((m) => m.organic)
    parts.push(
      `\n## Reddit\n${organic.length} organic mentions from ${reddit.distinctRecommenders} distinct users; ` +
        `${reddit.mentions.length - organic.length} promotional or non-organic.`,
    )
    parts.push(
      reddit.mentions
        .slice(0, 40)
        .map(
          (m) =>
            `- r/${m.subreddit} [${m.createdAt}] ${m.organic ? 'ORGANIC' : 'PROMOTIONAL'} (${m.score} upvotes) ` +
            `in thread "${m.threadTitle}": ${m.excerpt}`,
        )
        .join('\n'),
    )
  }

  if (editorial?.mentions.length) {
    parts.push('\n## Editorial and guides')
    parts.push(editorial.mentions.map((m) => `- ${m.source} (${m.year}): ${m.title}`).join('\n'))
  }

  return parts.join('\n')
}

export async function analyzeWithLLM(
  input: IntelligenceInput,
): Promise<RestaurantIntelligence | null> {
  if (!config.anthropic.isLive()) return null

  const response = await getClient().messages.create({
    model: MODEL,
    max_tokens: 4000,
    system: [
      {
        type: 'text',
        text: SYSTEM,
        // The system prompt and schema are identical across every restaurant,
        // so caching them turns a per-restaurant cost into a one-off one.
        cache_control: { type: 'ephemeral' },
      },
    ],
    output_config: {
      ...(SUPPORTS_EFFORT ? { effort: 'medium' as const } : {}),
      format: { type: 'json_schema' as const, schema: SCHEMA },
    },
    ...(SUPPORTS_EFFORT ? { thinking: { type: 'adaptive' as const } } : {}),
    messages: [{ role: 'user', content: buildEvidence(input) }],
  })

  if (response.stop_reason === 'refusal') return null

  const text = response.content.find((b) => b.type === 'text')
  if (!text || text.type !== 'text') return null

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(text.text)
  } catch {
    return null
  }

  const num = (key: string, fallback: number) =>
    typeof parsed[key] === 'number' ? (parsed[key] as number) : fallback

  return {
    foodQualityScore: num('foodQualityScore', 50),
    authenticityScore: num('authenticityScore', 50),
    localLoveScore: num('localLoveScore', 50),
    valueScore: num('valueScore', 50),
    serviceScore: num('serviceScore', 50),
    consistencyScore: num('consistencyScore', 50),
    touristTrapRisk: num('touristTrapRisk', 0.2),
    // Chain probability is a classification result, not a review judgement —
    // the classifier owns it and the LLM is not asked to second-guess it.
    chainProbability: input.chainProbability,
    hypeVsQualityScore: num('hypeVsQualityScore', 60),
    hiddenGemScore: num('hiddenGemScore', 40),
    redditSentimentScore: num('redditSentimentScore', 55),
    // Editorial strength is arithmetic over known awards, not interpretation.
    editorialScore: 0,
    positiveThemes: Array.isArray(parsed.positiveThemes) ? (parsed.positiveThemes as never) : [],
    negativeThemes: Array.isArray(parsed.negativeThemes) ? (parsed.negativeThemes as never) : [],
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    analyzer: 'llm',
  }
}
