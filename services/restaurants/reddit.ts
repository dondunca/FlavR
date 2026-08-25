import { redditFor } from '@/data/seed/generate'
import { config } from '../config'
import { entriesNear, entryById, slugify } from './mockCorpus'
import type {
  GeoArea,
  RedditMention,
  RedditSignals,
  Restaurant,
  RestaurantSourceAdapter,
  SearchFilters,
  SourceRestaurant,
  SourceSignals,
} from './types'

/**
 * Reddit adapter — the differentiator.
 *
 * Reddit cannot be searched geographically, so it is an *enrichment* source
 * rather than a discovery source: `search()` returns nothing and `enrich()`
 * does the work. Google and Yelp find candidates; Reddit tells us which of
 * them locals actually push.
 *
 * The important logic is `classifyMention`. A restaurant posting "come try our
 * new menu" and a stranger answering "best tacos in London?" with your name
 * are not the same signal, and collapsing them would reproduce exactly the
 * marketing-budget bias the product exists to avoid.
 */

const OAUTH_BASE = 'https://oauth.reddit.com'
const TOKEN_URL = 'https://www.reddit.com/api/v1/access_token'

/**
 * Subreddits searched for London. Adding a city means adding an entry here —
 * nothing else in the pipeline is location-aware.
 */
export const CITY_SUBREDDITS: Record<string, string[]> = {
  London: ['london', 'LondonFood', 'AskLondon', 'unitedkingdom', 'CasualUK'],
}

/**
 * Thread titles that indicate someone asking for recommendations. A mention
 * inside one of these is worth far more than the same words in a press release.
 */
const ORGANIC_TITLE_PATTERNS = [
  /\bbest\b/i, /\brecommend/i, /\bwhere (should|can|do|to)\b/i, /\bany good\b/i,
  /\bsuggestions?\b/i, /\bunderrated\b/i, /\bhidden gem/i, /\bfavourite|favorite\b/i,
  /\bwhat.s your go.to\b/i, /\?$/,
]

const PROMO_PATTERNS = [
  /\bwe (are|have|just)\b/i, /\bour new\b/i, /\bnow open\b/i, /\bnow taking bookings\b/i,
  /\blaunch(ing|ed)?\b/i, /\bdiscount\b/i, /\boffer\b/i, /\bgiveaway\b/i,
]

const UNDERRATED_PATTERNS = [
  /\bunderrated\b/i, /\bhidden gem\b/i, /\bnobody (talks about|mentions|knows)\b/i,
  /\bdeserves more\b/i, /\bslept on\b/i, /\bwhy is(n't| not) this\b/i,
]

const OVERRATED_PATTERNS = [
  /\boverrated\b/i, /\btourist trap\b/i, /\boverpriced\b/i, /\bnot worth\b/i,
  /\bavoid\b/i, /\bgone downhill\b/i, /\bhype\b/i, /\bmeh\b/i,
]

const POSITIVE_WORDS = [
  'amazing', 'incredible', 'best', 'excellent', 'outstanding', 'unreal', 'perfect',
  'love', 'favourite', 'favorite', 'brilliant', 'superb', 'phenomenal', 'delicious',
]
const NEGATIVE_WORDS = [
  'terrible', 'awful', 'bad', 'disappointing', 'bland', 'rude', 'dirty',
  'overpriced', 'overrated', 'avoid', 'worst', 'mediocre', 'soggy',
]

/** Lightweight lexical sentiment, 0–1. Replaced by the LLM layer when a key exists. */
export function lexicalSentiment(text: string): number {
  const lower = text.toLowerCase()
  const pos = POSITIVE_WORDS.filter((w) => lower.includes(w)).length
  const neg = NEGATIVE_WORDS.filter((w) => lower.includes(w)).length
  if (pos === 0 && neg === 0) return 0.55 // neutral-ish; mentioning at all is mildly positive
  return Math.min(1, Math.max(0, (pos + 0.5) / (pos + neg + 1)))
}

const matchesAny = (text: string, patterns: RegExp[]) => patterns.some((p) => p.test(text))

/**
 * Decide what a single mention is worth.
 *
 * `organic` is the field the scorer leans on hardest: it is true only when the
 * mention answers a question someone else asked, and false for anything that
 * reads like the restaurant talking about itself.
 */
export function classifyMention(params: {
  subreddit: string
  threadTitle: string
  body: string
  score: number
  createdAt: string
  isSubmissionByRestaurant: boolean
  dishVocabulary: string[]
  /** Path on reddit.com, or null when the mention has no real thread (mock). */
  permalink: string | null
}): RedditMention {
  const { threadTitle, body } = params

  const promotional =
    params.isSubmissionByRestaurant ||
    matchesAny(threadTitle, PROMO_PATTERNS) ||
    matchesAny(body, PROMO_PATTERNS)

  const organic = !promotional && matchesAny(threadTitle, ORGANIC_TITLE_PATTERNS)

  return {
    subreddit: params.subreddit,
    threadTitle,
    excerpt: body.slice(0, 400),
    score: params.score,
    createdAt: params.createdAt,
    organic,
    sentiment: lexicalSentiment(body),
    callsUnderrated: matchesAny(body, UNDERRATED_PATTERNS),
    callsOverrated: matchesAny(body, OVERRATED_PATTERNS),
    dishes: params.dishVocabulary.filter((d) => body.toLowerCase().includes(d.toLowerCase())),
    permalink: params.permalink,
  }
}

// ---------------------------------------------------------------------------
// Live
// ---------------------------------------------------------------------------

let tokenCache: { token: string; expiresAt: number } | null = null

async function accessToken(): Promise<string | null> {
  if (tokenCache && Date.now() < tokenCache.expiresAt) return tokenCache.token
  if (!config.reddit.isLive()) return null

  const basic = Buffer.from(
    `${config.reddit.clientId()}:${config.reddit.clientSecret()}`,
  ).toString('base64')

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': config.reddit.userAgent(),
    },
    body: 'grant_type=client_credentials',
  })
  if (!res.ok) return null

  const data = (await res.json()) as { access_token: string; expires_in: number }
  tokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in - 60) * 1000,
  }
  return tokenCache.token
}

async function redditGet<T>(path: string): Promise<T | null> {
  const token = await accessToken()
  if (!token) return null
  const res = await fetch(`${OAUTH_BASE}${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'User-Agent': config.reddit.userAgent(),
    },
  })
  if (!res.ok) return null
  return (await res.json()) as T
}

interface Listing<T> {
  data: { children: { data: T }[] }
}
interface RedditPost {
  id: string
  title: string
  selftext: string
  subreddit: string
  score: number
  created_utc: number
  author: string
  permalink: string
}
interface RedditComment {
  id: string
  body: string
  score: number
  created_utc: number
  author: string
}

/** How many threads to open per restaurant. Reddit allows ~100 requests/minute. */
const MAX_THREADS = 4

/** Reddit returns permalinks as site-relative paths; we display absolute ones. */
const permalinkUrl = (path: string) => `https://www.reddit.com${path}`

async function liveMentions(
  restaurant: Restaurant,
  dishVocabulary: string[],
): Promise<RedditSignals | null> {
  const subs = CITY_SUBREDDITS.London.join('+')
  const query = encodeURIComponent(`"${restaurant.name}"`)

  const search = await redditGet<Listing<RedditPost>>(
    `/r/${subs}/search?q=${query}&restrict_sr=1&sort=relevance&limit=25&t=all`,
  )
  if (!search) return null

  const posts = search.data.children.map((c) => c.data)
  const mentions: RedditMention[] = []
  const authors = new Set<string>()

  for (const post of posts) {
    const nameInPost = `${post.title} ${post.selftext}`
      .toLowerCase()
      .includes(restaurant.name.toLowerCase())

    // The submission itself, when it names the restaurant.
    if (nameInPost) {
      mentions.push(
        classifyMention({
          subreddit: post.subreddit,
          threadTitle: post.title,
          body: post.selftext || post.title,
          score: post.score,
          createdAt: new Date(post.created_utc * 1000).toISOString(),
          // Treat a submission whose title is the restaurant name as
          // self-promotional unless it reads like a review request.
          isSubmissionByRestaurant: post.title
            .toLowerCase()
            .startsWith(restaurant.name.toLowerCase()),
          dishVocabulary,
          permalink: permalinkUrl(post.permalink),
        }),
      )
      authors.add(post.author)
    }
  }

  // Then open the most promising recommendation threads and read the comments.
  const threads = posts
    .filter((p) => matchesAny(p.title, ORGANIC_TITLE_PATTERNS))
    .slice(0, MAX_THREADS)

  for (const thread of threads) {
    const detail = await redditGet<[unknown, Listing<RedditComment>]>(
      `${thread.permalink}.json?limit=100&depth=2`,
    )
    if (!detail?.[1]) continue

    for (const child of detail[1].data.children) {
      const c = child.data
      if (!c.body?.toLowerCase().includes(restaurant.name.toLowerCase())) continue
      mentions.push(
        classifyMention({
          subreddit: thread.subreddit,
          threadTitle: thread.title,
          body: c.body,
          score: c.score,
          createdAt: new Date(c.created_utc * 1000).toISOString(),
          isSubmissionByRestaurant: false,
          dishVocabulary,
          // A comment's own anchor inside the thread, not just the thread.
          permalink: permalinkUrl(`${thread.permalink}${c.id}/`),
        }),
      )
      authors.add(c.author)
    }
  }

  return { mentions, distinctRecommenders: authors.size }
}

export const redditSource: RestaurantSourceAdapter = {
  name: 'reddit',

  isLive: () => config.reddit.isLive(),

  /**
   * Reddit has no geography. Discovery is Google's and Yelp's job; Reddit only
   * ever enriches candidates they surfaced.
   */
  async search(_area: GeoArea, _filters: SearchFilters): Promise<SourceRestaurant[]> {
    return []
  },

  async enrich(restaurant: Restaurant): Promise<SourceSignals | null> {
    const seeded = entryById(slugify(restaurant.name))
    const dishVocabulary = seeded?.entry.dishes ?? []

    if (config.reddit.isLive()) {
      const live = await liveMentions(restaurant, dishVocabulary)
      if (live) return { reddit: live }
      return null
    }

    if (!seeded) return null
    return { reddit: redditFor(seeded.entry) }
  },
}

/** Exposed for the aggregator's mock path, which enriches in bulk. */
export function mockRedditFor(area: GeoArea): Map<string, RedditSignals> {
  const out = new Map<string, RedditSignals>()
  for (const { entry, id } of entriesNear(area)) {
    out.set(id, redditFor(entry))
  }
  return out
}
