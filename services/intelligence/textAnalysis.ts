/**
 * Text mining used by the heuristic review analyzer.
 *
 * This operates on raw review sentences, not on the corpus dials, which is
 * what makes it the same code path for live Google/Yelp reviews as for the
 * demo data. Nothing in here knows where the text came from.
 */

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'is', 'was', 'were', 'are', 'be', 'been',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'it', 'its', 'this', 'that', 'these',
  'those', 'i', 'we', 'you', 'they', 'he', 'she', 'my', 'our', 'their', 'us', 'me',
  'had', 'have', 'has', 'got', 'get', 'very', 'really', 'so', 'just', 'not', 'no',
  'as', 'if', 'then', 'than', 'too', 'also', 'here', 'there', 'when', 'what', 'all',
  'from', 'by', 'about', 'up', 'out', 'down', 'over', 'again', 'more', 'most', 'some',
  'place', 'food', 'restaurant', 'meal', 'went', 'came', 'come', 'go', 'back', 'time',
  'would', 'could', 'will', 'can', 'do', 'did', 'does', 'am', 'were', 'one', 'two',
  // Filler and hedging words. These carry no meaning but readily attach to the
  // end of a phrase ("lamb chops around", "the tacos honestly"), and a phrase
  // ending in one beats the clean phrase under the longest-match rule — which
  // is how "lamb chops" loses to "lamb chops around".
  'around', 'overall', 'anyway', 'though', 'however', 'definitely', 'probably',
  'certainly', 'quite', 'pretty', 'rather', 'somewhat', 'actually', 'literally',
  'honestly', 'seriously', 'basically', 'simply', 'else', 'everything', 'anything',
  'something', 'nothing', 'much', 'many', 'lot', 'bit', 'well', 'now', 'even',
])

/**
 * Words that indicate a phrase is describing something you eat.
 *
 * A phrase is treated as a dish when it contains one of these or recurs
 * frequently right after an ordering verb — good enough to surface "al pastor"
 * or "beef shin pappardelle" without a menu database.
 */
const FOOD_TERMS = new Set([
  'chicken', 'beef', 'pork', 'lamb', 'duck', 'fish', 'prawn', 'prawns', 'crab',
  'lobster', 'octopus', 'squid', 'oysters', 'scallop', 'scallops', 'seabass', 'turbot',
  'sole', 'salmon', 'tuna', 'mackerel', 'venison', 'goat', 'quail', 'ribs', 'steak',
  'burger', 'pizza', 'pasta', 'noodles', 'noodle', 'ramen', 'udon', 'dumpling',
  'dumplings', 'bao', 'taco', 'tacos', 'burrito', 'curry', 'dal', 'daal', 'biryani',
  'tikka', 'kebab', 'shawarma', 'falafel', 'hummus', 'mezze', 'tapas', 'paella',
  'tortilla', 'croquetas', 'jamon', 'risotto', 'gnocchi', 'pappardelle', 'ragu',
  'cacio', 'pepe', 'carbonara', 'sourdough', 'bread', 'naan', 'roti', 'dosa',
  'hopper', 'hoppers', 'injera', 'shiro', 'pastor', 'jerk', 'plantain', 'sushi',
  'sashimi', 'nigiri', 'tempura', 'katsu', 'kimchi', 'bibimbap', 'pho', 'banh',
  'marrow', 'sweetbreads', 'liver', 'kidney', 'pie', 'chips', 'fries', 'salad',
  'soup', 'stew', 'cheese', 'butter', 'tofu', 'aubergine', 'cauliflower', 'mushroom',
  'potatoes', 'potato', 'rice', 'wings', 'chops', 'chop', 'brisket', 'belly',
  'cheesecake', 'tiramisu', 'gelato', 'ice', 'cream', 'pastry', 'croissant',
  'beigel', 'bagel', 'sandwich', 'toastie', 'doughnut', 'doughnuts', 'lahmacun',
  'adana', 'kunefe', 'shish', 'pide', 'ceviche', 'mole', 'quesadillas', 'churros',
])

export interface ExtractedPhrase {
  phrase: string
  /** Number of distinct reviews containing it. */
  support: number
  /** Mean sentiment of the sentences it appeared in, 0–1. */
  sentiment: number
  isDish: boolean
}

const POSITIVE = new Set([
  'amazing', 'incredible', 'excellent', 'outstanding', 'unreal', 'perfect', 'best',
  'brilliant', 'superb', 'phenomenal', 'delicious', 'lovely', 'great', 'good',
  'fantastic', 'wonderful', 'stunning', 'exceptional', 'sublime', 'worth', 'love',
  'loved', 'favourite', 'favorite', 'recommend', 'generous', 'fresh', 'authentic',
])
const NEGATIVE = new Set([
  'terrible', 'awful', 'bad', 'poor', 'disappointing', 'disappointed', 'bland',
  'rude', 'dirty', 'cold', 'soggy', 'greasy', 'overpriced', 'overrated', 'avoid',
  'worst', 'mediocre', 'rushed', 'slow', 'chaotic', 'inconsistent', 'downhill',
  'forgettable', 'stale', 'tasteless', 'dry', 'tough', 'indifferent',
])
const INTENSIFIERS = new Set(['very', 'really', 'absolutely', 'genuinely', 'incredibly', 'completely'])

/** True for opinion words, which must not begin or end an extracted phrase. */
export function isSentimentWord(token: string): boolean {
  return POSITIVE.has(token) || NEGATIVE.has(token) || INTENSIFIERS.has(token)
}
const NEGATORS = new Set(['not', 'never', "n't", 'no', 'without', 'hardly', 'barely'])

/**
 * Sentence sentiment, 0–1.
 *
 * Handles negation by flipping the polarity of a sentiment word within three
 * tokens of a negator — "not amazing" must not read as praise.
 */
export function sentenceSentiment(sentence: string): number {
  const tokens = tokenize(sentence)
  let score = 0
  let hits = 0

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    let polarity = 0
    if (POSITIVE.has(t)) polarity = 1
    else if (NEGATIVE.has(t)) polarity = -1
    if (polarity === 0) continue

    const window = tokens.slice(Math.max(0, i - 3), i)
    if (window.some((w) => NEGATORS.has(w))) polarity *= -1
    if (window.some((w) => INTENSIFIERS.has(w))) polarity *= 1.4

    score += polarity
    hits++
  }

  if (hits === 0) return 0.55 // no explicit signal; mildly positive by default
  return Math.min(1, Math.max(0, 0.5 + score / (hits * 2.2)))
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3)
}

/**
 * Finds phrases that recur across independent reviews.
 *
 * The `minSupport` gate is what separates a theme from one person's opinion:
 * a phrase must appear in several distinct reviews before it counts. That is
 * the whole difference between "review intelligence" and "quoting a review".
 */
export function extractPhrases(
  reviews: string[],
  opts: { minSupport?: number; maxPhrases?: number } = {},
): ExtractedPhrase[] {
  const minSupport = opts.minSupport ?? 3
  const maxPhrases = opts.maxPhrases ?? 12

  const support = new Map<string, Set<number>>()
  const sentiments = new Map<string, number[]>()

  reviews.forEach((review, reviewIndex) => {
    const seenInThisReview = new Set<string>()

    for (const sentence of splitSentences(review)) {
      const tokens = tokenize(sentence)
      const sentiment = sentenceSentiment(sentence)

      // Unigrams through trigrams, skipping anything anchored on a stopword.
      for (let n = 1; n <= 3; n++) {
        for (let i = 0; i + n <= tokens.length; i++) {
          const gram = tokens.slice(i, i + n)
          const first = gram[0]
          const last = gram[gram.length - 1]
          if (STOPWORDS.has(first) || STOPWORDS.has(last)) continue
          // A phrase must not start or end on a sentiment word either, or the
          // dish labels come out as "best lamb chops" and "incredible al
          // pastor" — the adjective is the reviewer's opinion, not the name of
          // the thing to order.
          if (isSentimentWord(first) || isSentimentWord(last)) continue
          if (gram.some((t) => t.length < 3)) continue

          const phrase = gram.join(' ')
          const isFood = gram.some((t) => FOOD_TERMS.has(t))
          // Single words are only interesting when they name food; otherwise
          // the list fills with adjectives.
          if (n === 1 && !isFood) continue

          if (!seenInThisReview.has(phrase)) {
            seenInThisReview.add(phrase)
            const set = support.get(phrase) ?? new Set<number>()
            set.add(reviewIndex)
            support.set(phrase, set)
          }
          const list = sentiments.get(phrase) ?? []
          list.push(sentiment)
          sentiments.set(phrase, list)
        }
      }
    }
  })

  const phrases: ExtractedPhrase[] = []
  for (const [phrase, reviewSet] of support) {
    if (reviewSet.size < minSupport) continue
    const list = sentiments.get(phrase) ?? []
    const tokens = phrase.split(' ')
    phrases.push({
      phrase,
      support: reviewSet.size,
      sentiment: list.reduce((a, b) => a + b, 0) / list.length,
      isDish: tokens.some((t) => FOOD_TERMS.has(t)),
    })
  }

  // Drop phrases fully contained in a better-supported longer phrase, so
  // "beef shin" does not sit next to "beef shin pappardelle".
  const kept = phrases
    .sort((a, b) => b.support * b.phrase.length - a.support * a.phrase.length)
    .filter((p, _, all) =>
      !all.some(
        (other) =>
          other !== p &&
          other.phrase.includes(p.phrase) &&
          other.phrase.length > p.phrase.length &&
          other.support >= p.support * 0.7,
      ),
    )

  return kept.sort((a, b) => b.support - a.support).slice(0, maxPhrases)
}

// ---------------------------------------------------------------------------
// Categorical themes
// ---------------------------------------------------------------------------

export type ThemeCategory =
  | 'queue' | 'value' | 'expensive' | 'service_good' | 'service_bad'
  | 'tourist' | 'hype' | 'decline' | 'inconsistent' | 'local' | 'authentic'
  | 'portion_small' | 'atmosphere' | 'repeat_visit' | 'visitor'

const CATEGORY_PATTERNS: Record<ThemeCategory, RegExp[]> = {
  queue: [
    /\bqueue/i,
    // Durations are written both numerically ("waited 40 minutes") and in
    // words ("waited nearly an hour", "waited ages"); matching only digits
    // misses roughly half of how people actually describe a wait.
    /\bwait(ed|ing)?\b[^.!?]{0,24}?\b(\d+|an?\s+hour|hours|ages|forever)\b/i,
    /\bno bookings?\b/i,
    /\bline was\b/i,
    /\bturn up early\b/i,
  ],
  value: [/\bvalue\b/i, /\bcheap\b/i, /\bbargain\b/i, /\breasonabl[ey]\b/i, /\baffordab/i, /\bnot much\b/i],
  expensive: [/\bexpensive\b/i, /\boverpriced\b/i, /\bpricey\b/i, /\beye-?watering\b/i, /\bpay heavily\b/i, /\bbill was\b/i],
  service_good: [/\bstaff were (lovely|great|friendly|helpful|warm)/i, /\bservice was (excellent|great|warm|attentive)/i, /\bcould not have been more helpful/i],
  service_bad: [/\bservice was (slow|poor|bad|chaotic|terrible|indifferent)/i, /\brude\b/i, /\brushed\b/i, /\bignored\b/i, /\bwaited ages\b/i],
  tourist: [/\btourist trap\b/i, /\baimed at tourists\b/i, /\bfull of tourists\b/i, /\blocals would not\b/i, /\bonly full because\b/i],
  hype: [/\boverhyped\b/i, /\ball (style|hype)\b/i, /\bstyle over substance\b/i, /\bpaying for the (scene|room|name)\b/i, /\binstagram\b/i],
  decline: [/\bgone downhill\b/i, /\bnot what it used to be\b/i, /\bused to be\b.*\bbetter\b/i, /\bsomething has slipped\b/i, /\bdeclined\b/i],
  inconsistent: [/\bhit and miss\b/i, /\binconsistent\b/i, /\bdepend(s|ing) on who\b/i, /\bvaries\b/i],
  /**
   * Local advocacy, rebuilt to carry real weight.
   *
   * This used to be five patterns, one of which was a bare `/\blocals?\b/` —
   * which fires on "locals would not eat here", the tourist-trap phrase two
   * lines above. Local love was counting its own counter-evidence.
   *
   * The signal that matters is not the word "local" but evidence of *return*:
   * someone who has been coming for years, whose kids grew up on the place,
   * who walks there. Tourists write in the past tense about one visit.
   */
  local: [
    /\b(my|our) local\b/i,
    /\bwe live (near|round the corner|down the road|locally)\b/i,
    /\b(round|around) the corner from (me|us|my|our)\b/i,
    /\blocals? (know|love|swear by|rate|flock)\b/i,
    /\bneighbourhood (gem|favourite|institution|staple)\b/i,
    /\bin the neighbourhood\b/i,
  ],

  /**
   * Repeat visitation, kept separate from `local` because it is the stronger
   * claim: anyone can call somewhere their local, but "we've been coming for
   * fifteen years" is a fact about behaviour rather than an opinion.
   */
  repeat_visit: [
    /\b(been )?coming (back )?(here )?for (years|decades|ages|over \w+ years)\b/i,
    /\b(been|go(ing)?) (here|there) (for )?(years|decades)\b/i,
    /\b(we|i) (come|go|eat|visit)( here| there)? (every|most) (week|month|friday|saturday|sunday|weekend)\b/i,
    /\b(regular|regulars) (here|there)\b/i,
    /\bwe'?re regulars\b/i,
    /\b(my|our) go[- ]to\b/i,
    /\b(always|keep) com(e|ing) back\b/i,
    /\bnever had a bad (meal|experience)\b/i,
    /\b(\d+|second|third|fourth|fifth|tenth|umpteenth) time (here|weve been|i'?ve been)\b/i,
  ],

  /**
   * The counterweight: reviews written from a visitor's perspective. Distinct
   * from `tourist`, which is a judgement about the venue. This is about who is
   * doing the reviewing — a restaurant reviewed largely by people passing
   * through is being described by people who cannot compare it to anywhere
   * else nearby.
   */
  visitor: [
    /\b(while|whilst) (visiting|in london|on holiday|on a trip|sightseeing)\b/i,
    /\bon (our|my) (trip|holiday|visit|vacation)\b/i,
    /\bwe were staying (at|near|in)\b/i,
    /\b(first|last) (night|day) (in|of) london\b/i,
    /\bfrom out of town\b/i,
    /\bbefore (our|my|the) (flight|train|show|theatre)\b/i,
  ],
  authentic: [/\bauthentic\b/i, /\blike (in|back home)\b/i, /\btastes like home\b/i, /\bproper \w+ (food|cooking)\b/i, /\bthe real thing\b/i],
  portion_small: [/\bportions? (were |are )?(small|tiny|mean)\b/i, /\bstill hungry\b/i, /\bleft hungry\b/i],
  atmosphere: [/\batmosphere\b/i, /\bbuzz(ing|y)?\b/i, /\bcosy\b/i, /\bromantic\b/i, /\bloud\b/i, /\bcramped\b/i],
}

export interface CategoryHit {
  category: ThemeCategory
  /** Distinct reviews mentioning it. */
  support: number
  /** Share of all reviews, 0–1 — the comparable figure across restaurants. */
  prevalence: number
  sentiment: number
}

export function detectCategories(reviews: string[]): CategoryHit[] {
  const out: CategoryHit[] = []
  if (reviews.length === 0) return out

  for (const [category, patterns] of Object.entries(CATEGORY_PATTERNS) as [
    ThemeCategory,
    RegExp[],
  ][]) {
    let support = 0
    const sentiments: number[] = []

    for (const review of reviews) {
      const matching = splitSentences(review).filter((s) => patterns.some((p) => p.test(s)))
      if (matching.length === 0) continue
      support++
      for (const s of matching) sentiments.push(sentenceSentiment(s))
    }

    if (support === 0) continue
    out.push({
      category,
      support,
      prevalence: support / reviews.length,
      sentiment: sentiments.reduce((a, b) => a + b, 0) / sentiments.length,
    })
  }

  return out.sort((a, b) => b.prevalence - a.prevalence)
}

export function prevalenceOf(hits: CategoryHit[], category: ThemeCategory): number {
  return hits.find((h) => h.category === category)?.prevalence ?? 0
}

/** Turns "beef shin pappardelle" into something printable on a chip. */
export function titleCase(phrase: string): string {
  return phrase.charAt(0).toUpperCase() + phrase.slice(1)
}
