import { between, clamp, pick, rngFor, shuffle } from '@/services/rng'
import type {
  EditorialMention,
  EditorialSignals,
  GoogleSignals,
  OpeningHours,
  RedditMention,
  RedditSignals,
  ReviewSnippet,
  YelpSignals,
} from '@/services/restaurants/types'
import { NEIGHBOURHOOD_BY_ID } from './neighbourhoods'
import type { Reputation, SeedEntry } from './types'

/**
 * Turns the qualitative reputation dials in london.ts into the per-platform
 * signals the engine consumes.
 *
 * This exists so the demo data is *coherent* rather than arbitrary: a place
 * with high `love` and low `volume` produces a small review count with a high
 * rating and a lot of organic Reddit mentions, which is exactly the pattern
 * the hidden-gem detector is supposed to find. Arbitrary random numbers would
 * test nothing.
 *
 * Everything produced here is stamped `provenance: 'mock'` by the adapters.
 * It is illustrative, not measured.
 */

/** Reference date for the corpus. Reviews are generated relative to this. */
const NOW = new Date('2026-08-12T12:00:00Z')

const daysAgo = (n: number) =>
  new Date(NOW.getTime() - n * 86_400_000).toISOString().slice(0, 10)

// ---------------------------------------------------------------------------
// Geography
// ---------------------------------------------------------------------------

/**
 * Restaurants are placed deterministically within roughly 700 m of their
 * neighbourhood centre. Real street addresses are not encoded, so distances
 * are approximate — the UI presents walking time as an estimate for that reason.
 */
export function positionFor(entry: SeedEntry): { lat: number; lng: number } {
  const nb = NEIGHBOURHOOD_BY_ID.get(entry.nb)
  if (!nb) throw new Error(`Unknown neighbourhood: ${entry.nb}`)
  const rng = rngFor(`pos:${entry.name}`)
  const angle = rng() * Math.PI * 2
  const radius = Math.sqrt(rng()) * 700 // sqrt keeps the distribution even over area
  const dLat = (radius * Math.cos(angle)) / 111_320
  const dLng = (radius * Math.sin(angle)) / (111_320 * Math.cos((nb.lat * Math.PI) / 180))
  return { lat: +(nb.lat + dLat).toFixed(6), lng: +(nb.lng + dLng).toFixed(6) }
}

// ---------------------------------------------------------------------------
// Review text
//
// Reviews are generated as sentences rather than as scores, because the review
// intelligence layer must extract themes from *text* — that is the code path
// that runs unchanged against live Google and Yelp reviews.
// ---------------------------------------------------------------------------

const PRAISE = [
  'The {dish} was outstanding, easily the best I have had in London.',
  'Came for the {dish} and it completely lived up to it.',
  'Everything was good but the {dish} is the reason to come back.',
  'We ordered the {dish} twice. No regrets.',
  'Genuinely excellent cooking — the {dish} in particular.',
]
const VALUE = [
  'Ridiculous value for the quality of the cooking.',
  'Cannot believe how cheap the bill was for what we ate.',
  'Prices have stayed sane, which is rare around here.',
  'Great value — we ate very well for not much.',
]
const EXPENSIVE = [
  'Lovely, but you pay heavily for it.',
  'The bill was eye-watering for what arrived.',
  'Good food, hard to justify the price.',
]
const QUEUE = [
  'Be prepared to queue — after 19:30 it gets long.',
  'No bookings, so go early or expect to wait 40 minutes.',
  'We waited nearly an hour. Worth it, but plan for it.',
]
const SERVICE_GOOD = [
  'Staff clearly know the menu and were happy to steer us.',
  'Service was warm and completely unpretentious.',
  'The team could not have been more helpful.',
]
const SERVICE_BAD = [
  'Service was chaotic and we were rushed out.',
  'Waited ages to be acknowledged, then rushed through the meal.',
  'Front of house felt stretched and a bit indifferent.',
]
const LOCAL = [
  'This is my local and I am here most weeks.',
  'We live nearby and end up here constantly.',
  'Been coming for years and it has never dropped off.',
]
const UNDERRATED = [
  'Criminally underrated — nobody outside the area seems to know it.',
  'A proper hidden gem, and long may it stay that way.',
  'Still cannot work out why this place is not busier.',
]
const TOURIST = [
  'Clearly aimed at tourists — overpriced and forgettable.',
  'Standard tourist-trap pricing for very ordinary food.',
  'Only full because of where it is. Locals would not bother.',
]
const HYPE = [
  'All style and no substance. The room is the product, not the food.',
  'Massively overhyped. Pretty space, dull plates.',
  'You are paying for the scene rather than the cooking.',
]
const DECLINE = [
  'Not what it used to be — noticeably worse than a year ago.',
  'Has gone downhill since our last visit.',
  'Used to be a favourite. Something has slipped.',
]
const INCONSISTENT = [
  'Hit and miss — one dish was excellent, another arrived cold.',
  'Wildly inconsistent depending on who is cooking.',
]

interface GeneratedReview extends ReviewSnippet {}

function reviewsFor(
  entry: SeedEntry,
  key: string,
  count: number,
  baseRating: number,
): GeneratedReview[] {
  const rng = rngFor(`rev:${key}:${entry.name}`)
  const { rep } = entry
  const out: GeneratedReview[] = []

  for (let i = 0; i < count; i++) {
    const parts: string[] = []
    // Ratings scatter around the base; declining places skew their recent ones down.
    const recencyDays = Math.floor(between(rng, 1, 540))
    const declinePull = rep.decline > 0.1 && recencyDays < 180 ? -rep.decline * 1.4 : 0
    const rating = clamp(
      Math.round((baseRating + between(rng, -0.9, 0.7) + declinePull) * 2) / 2,
      1,
      5,
    )

    if (rating >= 4 && entry.dishes.length > 0) {
      parts.push(pick(rng, PRAISE).replace('{dish}', pick(rng, entry.dishes)))
    }
    if (rng() < rep.value * 0.55) parts.push(pick(rng, VALUE))
    if (rng() < (1 - rep.value) * 0.45) parts.push(pick(rng, EXPENSIVE))
    if (rng() < rep.volume * 0.5 && rep.love > 0.5) parts.push(pick(rng, QUEUE))
    if (rng() < 0.3) parts.push(pick(rng, rating >= 4 ? SERVICE_GOOD : SERVICE_BAD))
    if (rng() < rep.love * 0.4) parts.push(pick(rng, LOCAL))
    if (rng() < rep.tourist * 0.8 && rating <= 3.5) parts.push(pick(rng, TOURIST))
    if (rng() < rep.hype * 0.7 && rating <= 3.5) parts.push(pick(rng, HYPE))
    if (rng() < rep.decline * 0.9 && recencyDays < 200) parts.push(pick(rng, DECLINE))
    if (rng() < (1 - rep.food) * 0.3) parts.push(pick(rng, INCONSISTENT))

    if (parts.length === 0) parts.push(pick(rng, rating >= 4 ? SERVICE_GOOD : SERVICE_BAD))

    out.push({ text: parts.join(' '), rating, createdAt: daysAgo(recencyDays) })
  }

  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

// ---------------------------------------------------------------------------
// Google
// ---------------------------------------------------------------------------

/**
 * Google ratings compress upward and are pulled toward the crowd: tourist
 * volume and hype both inflate the raw star average relative to actual
 * cooking quality. Encoding that here is what gives the Bayesian and
 * tourist-trap machinery something real to correct for.
 */
export function googleFor(entry: SeedEntry): GoogleSignals {
  const rng = rngFor(`google:${entry.name}`)
  const { rep } = entry

  const quality = rep.food * 0.7 + rep.love * 0.3
  const inflation = rep.hype * 0.25 + rep.tourist * 0.15
  const rating = clamp(
    +(3.5 + quality * 1.35 + inflation * 0.5 + between(rng, -0.08, 0.08)).toFixed(1),
    2.6,
    4.9,
  )

  const nb = NEIGHBOURHOOD_BY_ID.get(entry.nb)!
  // Footfall multiplier: the same restaurant collects far more reviews in
  // Covent Garden than in Peckham purely because of who walks past.
  const footfall = 0.6 + nb.touristIndex * 1.6
  const reviewCount = Math.round(
    (40 + rep.volume ** 1.6 * 9000) * footfall * between(rng, 0.75, 1.3),
  )

  const ageYears = entry.opened ? Math.max(0.5, 2026 - entry.opened) : 8
  const reviewVelocity = +((reviewCount / (ageYears * 12)) * between(rng, 0.8, 1.4)).toFixed(1)

  const ratingTrend = +(
    -rep.decline * 0.55 +
    (entry.opened && entry.opened >= 2024 ? 0.18 : 0) +
    between(rng, -0.05, 0.05)
  ).toFixed(2)

  return {
    placeId: `mock_place_${entry.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    rating,
    reviewCount,
    priceLevel: entry.price,
    reviewVelocity,
    ratingTrend,
    recentReviews: reviewsFor(entry, 'google', 14, rating),
    openingHours: hoursFor(entry),
    photoUrl: null,
  }
}

/**
 * Opening hours. Late-night places get late closes; the point is that the
 * "open now" filter has something real to evaluate.
 */
function hoursFor(entry: SeedEntry): OpeningHours {
  const rng = rngFor(`hours:${entry.name}`)
  const lateNight = /24|late|night/i.test(entry.note) || entry.vibes.includes('quick_bite')
  const open = 11 * 60 + Math.floor(between(rng, 0, 2)) * 30
  const close = (lateNight ? 24 + Math.floor(between(rng, 0, 3)) : 22 + Math.floor(between(rng, 0, 2))) * 60
  const closedDay = rng() < 0.35 ? Math.floor(between(rng, 0, 2)) : -1 // Sun or Mon

  const periods: OpeningHours['periods'] = []
  for (let day = 0; day < 7; day++) {
    if (day === closedDay) continue
    periods.push({ day, open, close: close % (24 * 60) === 0 ? 23 * 60 + 59 : close % (24 * 60) })
  }
  return { periods }
}

// ---------------------------------------------------------------------------
// Yelp
//
// Yelp has far thinner UK coverage than Google, and its ratings run lower.
// Modelling that is what makes the cross-platform consistency component
// meaningful instead of a tautology.
// ---------------------------------------------------------------------------

export function yelpFor(entry: SeedEntry, google: GoogleSignals): YelpSignals | null {
  const rng = rngFor(`yelp:${entry.name}`)
  // Thin UK coverage: plenty of good independents simply are not on Yelp.
  if (rng() < 0.3 && entry.rep.volume < 0.4) return null

  const rating = clamp(
    +(google.rating - between(rng, 0.05, 0.55) + entry.rep.value * 0.2).toFixed(1),
    1.5,
    5,
  )
  const reviewCount = Math.max(3, Math.round(google.reviewCount * between(rng, 0.02, 0.09)))

  return {
    businessId: `mock_yelp_${entry.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    rating,
    reviewCount,
    priceLevel: entry.price,
    categories: entry.cuisines,
    recentRating: clamp(+(rating - entry.rep.decline * 0.8).toFixed(1), 1, 5),
    recentReviews: reviewsFor(entry, 'yelp', 6, rating),
  }
}

// ---------------------------------------------------------------------------
// Reddit
// ---------------------------------------------------------------------------

const SUBREDDITS = ['london', 'LondonFood', 'AskLondon', 'unitedkingdom', 'CasualUK']
const NB_SUBS: Record<string, string> = {
  hackney: 'Hackney', peckham: 'peckham', brixton: 'Brixton', camden: 'CamdenTown',
  dalston: 'Hackney', shoreditch: 'london', soho: 'london', angel: 'Islington',
}

const ORGANIC_THREADS = [
  'Best {cuisine} in London?',
  'Where would you send a visiting friend for {cuisine}?',
  'Underrated restaurants in {nb}?',
  'Genuinely good food near {nb} that is not a chain?',
  'What is your go-to cheap eat in London?',
  'Best meal you have had in London this year?',
]
const PROMO_THREADS = [
  'We have just launched our new menu at {name}',
  'New opening: {name} now taking bookings',
]

const REDDIT_POSITIVE = [
  '{name} without question. The {dish} is unreal.',
  'Everyone says the obvious places but {name} is where I actually take people. Get the {dish}.',
  '{name}. Been going for years, never had a bad meal. {dish} every time.',
  'Nobody ever mentions {name} and I do not understand why. The {dish} alone is worth it.',
  'Seconding {name}. Order the {dish} and thank me later.',
]
const REDDIT_NEGATIVE = [
  '{name} is massively overrated, you are paying for the room.',
  'Avoid {name} — pure tourist trap these days.',
  '{name} has really dropped off, would not recommend any more.',
]

export function redditFor(entry: SeedEntry): RedditSignals {
  const rng = rngFor(`reddit:${entry.name}`)
  const { rep } = entry
  const cuisine = entry.cuisines[0] ?? 'food'
  const nb = NEIGHBOURHOOD_BY_ID.get(entry.nb)!

  // Advocacy, not fame, drives mention count — a chain with 90k Google reviews
  // gets talked about far less warmly than a 30-seat Turkish grill.
  const organicCount = Math.round(rep.love ** 2.1 * 34 * between(rng, 0.6, 1.4))
  const negativeCount = Math.round((rep.tourist * 0.7 + rep.hype * 0.6) * 12 * between(rng, 0.5, 1.4))
  const promoCount = Math.round(rep.hype * 4 * rng())

  const mentions: RedditMention[] = []
  const subs = shuffle(rng, [...SUBREDDITS, NB_SUBS[entry.nb] ?? 'london'])

  for (let i = 0; i < organicCount; i++) {
    const days = Math.floor(between(rng, 5, 900))
    mentions.push({
      subreddit: subs[i % subs.length],
      threadTitle: pick(rng, ORGANIC_THREADS)
        .replace('{cuisine}', cuisine)
        .replace('{nb}', nb.name),
      excerpt: pick(rng, REDDIT_POSITIVE)
        .replace(/\{name\}/g, entry.name)
        .replace('{dish}', pick(rng, entry.dishes.length ? entry.dishes : ['house special'])),
      score: Math.round(between(rng, 2, 8 + rep.love * 180)),
      createdAt: daysAgo(days),
      organic: true,
      sentiment: clamp(between(rng, 0.55, 1.0)),
      // Low fame plus high love is exactly what "underrated" means.
      callsUnderrated: rng() < clamp(rep.love - rep.volume, 0, 1) * 0.8,
      callsOverrated: false,
      dishes: rng() < 0.65 && entry.dishes.length ? [pick(rng, entry.dishes)] : [],
      // Demo corpus: no real thread exists, so never fabricate a URL.
      permalink: null,
    })
  }

  for (let i = 0; i < negativeCount; i++) {
    mentions.push({
      subreddit: subs[i % subs.length],
      threadTitle: pick(rng, ORGANIC_THREADS).replace('{cuisine}', cuisine).replace('{nb}', nb.name),
      excerpt: pick(rng, REDDIT_NEGATIVE).replace(/\{name\}/g, entry.name),
      score: Math.round(between(rng, 1, 60)),
      createdAt: daysAgo(Math.floor(between(rng, 5, 700))),
      organic: true,
      sentiment: clamp(between(rng, 0.0, 0.35)),
      callsUnderrated: false,
      callsOverrated: true,
      dishes: [],
      // Demo corpus: no real thread exists, so never fabricate a URL.
      permalink: null,
    })
  }

  for (let i = 0; i < promoCount; i++) {
    mentions.push({
      subreddit: 'london',
      threadTitle: pick(rng, PROMO_THREADS).replace('{name}', entry.name),
      excerpt: `Come and try our new menu at ${entry.name}.`,
      score: Math.round(between(rng, 0, 4)),
      createdAt: daysAgo(Math.floor(between(rng, 10, 400))),
      organic: false, // weighted near-zero by the scorer
      sentiment: 0.8,
      callsUnderrated: false,
      callsOverrated: false,
      dishes: [],
      // Demo corpus: no real thread exists, so never fabricate a URL.
      permalink: null,
    })
  }

  // Distinct recommenders saturates below mention count — a few enthusiasts
  // post repeatedly, and the scorer should not mistake that for consensus.
  const distinctRecommenders = Math.max(
    0,
    Math.round(organicCount * between(rng, 0.55, 0.85)),
  )

  return { mentions, distinctRecommenders }
}

// ---------------------------------------------------------------------------
// Editorial
// ---------------------------------------------------------------------------

export function editorialFor(entry: SeedEntry): EditorialSignals {
  const rng = rngFor(`editorial:${entry.name}`)
  const e = entry.rep.editorial
  const mentions: EditorialMention[] = []

  const add = (source: EditorialMention['source'], title: string) =>
    mentions.push({
      source,
      title,
      url: null,
      year: 2020 + Math.floor(between(rng, 0, 7)),
      sentiment: clamp(between(rng, 0.7, 1)),
    })

  if (e >= 0.9) add('michelin_star', `${entry.name} — Michelin Guide`)
  else if (e >= 0.72 && rng() < 0.7) add('michelin_bib', `${entry.name} — Bib Gourmand`)
  else if (e >= 0.5 && rng() < 0.6) add('michelin_selected', `${entry.name} — Michelin Selected`)

  if (e >= 0.4 && rng() < e) add('timeout', `Time Out review: ${entry.name}`)
  if (e >= 0.5 && rng() < e * 0.8) add('infatuation', `The Infatuation: ${entry.name}`)
  if (e >= 0.55 && rng() < e * 0.7) add('eater', `Eater London: ${entry.name}`)
  if (e >= 0.6 && rng() < e * 0.6) add('guardian', `Restaurant review: ${entry.name}`)
  if (e >= 0.3 && rng() < 0.5) add('local_blog', `${entry.name} — neighbourhood guide`)

  return { mentions }
}

export function reputationOf(entry: SeedEntry): Reputation {
  return entry.rep
}
