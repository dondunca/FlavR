import { editorialFor } from '@/data/seed/generate'
import { entryById, slugify } from './mockCorpus'
import type {
  EditorialMention,
  EditorialSource,
  GeoArea,
  Restaurant,
  RestaurantSourceAdapter,
  SearchFilters,
  SourceRestaurant,
  SourceSignals,
} from './types'

/**
 * Editorial and awards adapter.
 *
 * This is a *registry* rather than a single integration, because each of these
 * sources has different access terms. Adding one means implementing a provider
 * and registering it — nothing else changes.
 *
 * On access: do not point a crawler at these sites. Each provider below
 * documents the legitimate route (public API, licensed feed, or a permitted
 * search index). A provider with no legal route stays unimplemented rather
 * than being scraped, which is why most of them are `available: false` here.
 */

export interface EditorialProvider {
  id: EditorialSource
  label: string
  /** Weight relative to other editorial sources when scoring. */
  authority: number
  /** How this source may legally be accessed. */
  access: string
  available(): boolean
  lookup(restaurant: Restaurant): Promise<EditorialMention[]>
}

const unavailable = (
  id: EditorialSource,
  label: string,
  authority: number,
  access: string,
): EditorialProvider => ({
  id,
  label,
  authority,
  access,
  available: () => false,
  lookup: async () => [],
})

/**
 * Provider registry. Authority weights encode a view: a Michelin star or a Bib
 * Gourmand is a stronger quality signal than a listicle placement, and a local
 * blog that has covered one neighbourhood for a decade is worth more than a
 * syndicated national round-up.
 */
export const EDITORIAL_PROVIDERS: EditorialProvider[] = [
  unavailable('michelin_star', 'Michelin Guide (star)', 1.0,
    'Michelin publishes a public guide; use the official partner/licensed data feed rather than crawling.'),
  unavailable('michelin_bib', 'Michelin Bib Gourmand', 0.9,
    'Same feed as above. Bib Gourmand is the strongest value-for-money signal available.'),
  unavailable('michelin_selected', 'Michelin Selected', 0.6,
    'Same feed as above.'),
  unavailable('timeout', 'Time Out', 0.55,
    'Time Out offers syndication/licensing for editorial content — licence it rather than crawling.'),
  unavailable('eater', 'Eater London', 0.6,
    'Vox Media syndication licence, or the public RSS feed within its stated terms.'),
  unavailable('infatuation', 'The Infatuation', 0.6,
    'Owned by JPMorgan/Zagat; commercial data licence required.'),
  unavailable('guardian', 'Guardian restaurant reviews', 0.65,
    'Guardian Open Platform API (registration required, non-commercial tiers available).'),
  unavailable('standard', 'Evening Standard', 0.45,
    'Licensing enquiry required.'),
  unavailable('local_blog', 'Local food blogs', 0.35,
    'Permitted crawling only where robots.txt and terms allow; prefer RSS.'),
  unavailable('award', 'Awards and guides', 0.5,
    'Most awards publish machine-readable winner lists; check each one\'s terms.'),
]

export function authorityOf(source: EditorialSource): number {
  return EDITORIAL_PROVIDERS.find((p) => p.id === source)?.authority ?? 0.3
}

export const editorialSource: RestaurantSourceAdapter = {
  name: 'editorial',

  /** Live only once at least one provider has a working credential. */
  isLive: () => EDITORIAL_PROVIDERS.some((p) => p.available()),

  /** Editorial sources describe restaurants; they do not enumerate them by geography. */
  async search(_area: GeoArea, _filters: SearchFilters): Promise<SourceRestaurant[]> {
    return []
  },

  async enrich(restaurant: Restaurant): Promise<SourceSignals | null> {
    const active = EDITORIAL_PROVIDERS.filter((p) => p.available())

    if (active.length > 0) {
      const results = await Promise.all(active.map((p) => p.lookup(restaurant)))
      return { editorial: { mentions: results.flat() } }
    }

    const seeded = entryById(slugify(restaurant.name))
    if (!seeded) return null
    return { editorial: editorialFor(seeded.entry) }
  },
}
