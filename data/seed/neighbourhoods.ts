import type { Neighbourhood } from '@/services/restaurants/types'

/**
 * London neighbourhoods.
 *
 * Two fields do real work in the engine:
 *
 * `radiusMeters` is the neighbourhood's rough extent, and it exists because
 * nearest-centre assignment is badly wrong in central London. Soho, Chinatown
 * and Covent Garden centres sit within 500m of each other, so "closest centre"
 * assigned 11% of the corpus to the wrong area — and since review counts are
 * z-scored *within* a neighbourhood, a wrong assignment corrupts the hidden-gem,
 * tourist-trap and shortlist signals. Radii let a point be assigned to the
 * smallest area that actually contains it.
 *
 * `touristIndex` (0–1) is what stops footfall reading as quality: high review
 * volume in Covent Garden means far less than the same volume in Peckham.
 *
 * Adding a city means adding rows here and a subreddit list in reddit.ts.
 * Nothing in the engine is London-specific.
 */
export const NEIGHBOURHOODS: Neighbourhood[] = [
  // --- West End & central (tight, heavily overlapping — small radii matter) --
  { id: 'soho', name: 'Soho', city: 'London', lat: 51.5136, lng: -0.1339, radiusMeters: 500, touristIndex: 0.70, aliases: ['w1d', 'w1f'] },
  { id: 'chinatown', name: 'Chinatown', city: 'London', lat: 51.5115, lng: -0.1310, radiusMeters: 220, touristIndex: 0.85, aliases: ['gerrard street'] },
  { id: 'covent-garden', name: 'Covent Garden', city: 'London', lat: 51.5129, lng: -0.1220, radiusMeters: 450, touristIndex: 0.95, aliases: ['wc2', 'seven dials'] },
  { id: 'fitzrovia', name: 'Fitzrovia', city: 'London', lat: 51.5190, lng: -0.1380, radiusMeters: 500, touristIndex: 0.40, aliases: ['w1t', 'charlotte street'] },
  { id: 'bloomsbury', name: 'Bloomsbury', city: 'London', lat: 51.5220, lng: -0.1270, radiusMeters: 550, touristIndex: 0.45, aliases: ['wc1', 'russell square'] },
  { id: 'mayfair', name: 'Mayfair', city: 'London', lat: 51.5100, lng: -0.1470, radiusMeters: 600, touristIndex: 0.60, aliases: ['w1j', 'w1k', 'green park'] },
  { id: 'marylebone', name: 'Marylebone', city: 'London', lat: 51.5200, lng: -0.1520, radiusMeters: 650, touristIndex: 0.35, aliases: ['w1u', 'w1g', 'baker street'] },
  { id: 'kings-cross', name: "King's Cross", city: 'London', lat: 51.5340, lng: -0.1250, radiusMeters: 650, touristIndex: 0.50, aliases: ['n1c', 'kings cross', 'coal drops yard', 'st pancras'] },

  // --- North -----------------------------------------------------------------
  { id: 'camden', name: 'Camden', city: 'London', lat: 51.5390, lng: -0.1426, radiusMeters: 800, touristIndex: 0.75, aliases: ['nw1', 'camden town'] },
  { id: 'kentish-town', name: 'Kentish Town', city: 'London', lat: 51.5500, lng: -0.1400, radiusMeters: 700, touristIndex: 0.15, aliases: ['nw5'] },
  { id: 'angel', name: 'Angel', city: 'London', lat: 51.5330, lng: -0.1058, radiusMeters: 650, touristIndex: 0.25, aliases: ['n1', 'islington', 'upper street'] },
  { id: 'clerkenwell', name: 'Clerkenwell', city: 'London', lat: 51.5225, lng: -0.1050, radiusMeters: 600, touristIndex: 0.25, aliases: ['ec1', 'exmouth market', 'farringdon', 'smithfield'] },
  { id: 'highbury', name: 'Highbury', city: 'London', lat: 51.5520, lng: -0.1030, radiusMeters: 700, touristIndex: 0.10, aliases: ['n5', 'holloway'] },
  { id: 'stoke-newington', name: 'Stoke Newington', city: 'London', lat: 51.5620, lng: -0.0750, radiusMeters: 700, touristIndex: 0.10, aliases: ['n16', 'stokey'] },

  // --- East ------------------------------------------------------------------
  { id: 'shoreditch', name: 'Shoreditch', city: 'London', lat: 51.5265, lng: -0.0785, radiusMeters: 650, touristIndex: 0.50, aliases: ['ec2a', 'old street'] },
  { id: 'hoxton', name: 'Hoxton', city: 'London', lat: 51.5330, lng: -0.0800, radiusMeters: 500, touristIndex: 0.35, aliases: ['n1 6'] },
  { id: 'spitalfields', name: 'Spitalfields', city: 'London', lat: 51.5195, lng: -0.0750, radiusMeters: 450, touristIndex: 0.60, aliases: ['e1 6', 'brick lane'] },
  { id: 'whitechapel', name: 'Whitechapel', city: 'London', lat: 51.5175, lng: -0.0600, radiusMeters: 700, touristIndex: 0.20, aliases: ['e1'] },
  { id: 'bethnal-green', name: 'Bethnal Green', city: 'London', lat: 51.5270, lng: -0.0550, radiusMeters: 700, touristIndex: 0.15, aliases: ['e2'] },
  { id: 'dalston', name: 'Dalston', city: 'London', lat: 51.5461, lng: -0.0750, radiusMeters: 600, touristIndex: 0.15, aliases: ['e8 2', 'kingsland'] },
  { id: 'london-fields', name: 'London Fields', city: 'London', lat: 51.5400, lng: -0.0620, radiusMeters: 500, touristIndex: 0.15, aliases: ['e8 3', 'broadway market'] },
  { id: 'hackney', name: 'Hackney Central', city: 'London', lat: 51.5470, lng: -0.0553, radiusMeters: 650, touristIndex: 0.15, aliases: ['e8', 'e9'] },
  { id: 'hackney-wick', name: 'Hackney Wick', city: 'London', lat: 51.5440, lng: -0.0230, radiusMeters: 600, touristIndex: 0.15, aliases: ['e9 5'] },
  { id: 'bow', name: 'Bow', city: 'London', lat: 51.5270, lng: -0.0200, radiusMeters: 750, touristIndex: 0.10, aliases: ['e3', 'mile end'] },
  { id: 'walthamstow', name: 'Walthamstow', city: 'London', lat: 51.5860, lng: -0.0200, radiusMeters: 900, touristIndex: 0.08, aliases: ['e17'] },

  // --- South -----------------------------------------------------------------
  { id: 'borough', name: 'Borough', city: 'London', lat: 51.5045, lng: -0.0905, radiusMeters: 550, touristIndex: 0.70, aliases: ['se1', 'london bridge'] },
  { id: 'bermondsey', name: 'Bermondsey', city: 'London', lat: 51.4980, lng: -0.0760, radiusMeters: 700, touristIndex: 0.30, aliases: ['se1 3', 'maltby street'] },
  { id: 'elephant-castle', name: 'Elephant & Castle', city: 'London', lat: 51.4950, lng: -0.1000, radiusMeters: 600, touristIndex: 0.15, aliases: ['se1 6', 'walworth'] },
  { id: 'camberwell', name: 'Camberwell', city: 'London', lat: 51.4740, lng: -0.0930, radiusMeters: 700, touristIndex: 0.08, aliases: ['se5'] },
  { id: 'peckham', name: 'Peckham', city: 'London', lat: 51.4739, lng: -0.0690, radiusMeters: 750, touristIndex: 0.15, aliases: ['se15', 'nunhead', 'peckham rye'] },
  { id: 'new-cross', name: 'New Cross', city: 'London', lat: 51.4760, lng: -0.0330, radiusMeters: 650, touristIndex: 0.08, aliases: ['se14'] },
  { id: 'deptford', name: 'Deptford', city: 'London', lat: 51.4790, lng: -0.0260, radiusMeters: 600, touristIndex: 0.10, aliases: ['se8'] },
  { id: 'greenwich', name: 'Greenwich', city: 'London', lat: 51.4820, lng: -0.0090, radiusMeters: 800, touristIndex: 0.65, aliases: ['se10'] },
  { id: 'brixton', name: 'Brixton', city: 'London', lat: 51.4613, lng: -0.1156, radiusMeters: 750, touristIndex: 0.20, aliases: ['sw2', 'sw9'] },
  { id: 'clapham', name: 'Clapham', city: 'London', lat: 51.4620, lng: -0.1380, radiusMeters: 800, touristIndex: 0.15, aliases: ['sw4'] },
  { id: 'battersea', name: 'Battersea', city: 'London', lat: 51.4700, lng: -0.1650, radiusMeters: 900, touristIndex: 0.20, aliases: ['sw11', 'nine elms'] },

  // --- West ------------------------------------------------------------------
  { id: 'notting-hill', name: 'Notting Hill', city: 'London', lat: 51.5090, lng: -0.1960, radiusMeters: 700, touristIndex: 0.60, aliases: ['w11', 'portobello'] },
  { id: 'ladbroke-grove', name: 'Ladbroke Grove', city: 'London', lat: 51.5170, lng: -0.2100, radiusMeters: 700, touristIndex: 0.25, aliases: ['w10', 'golborne road', 'north kensington'] },
  { id: 'paddington', name: 'Paddington', city: 'London', lat: 51.5170, lng: -0.1760, radiusMeters: 650, touristIndex: 0.45, aliases: ['w2', 'bayswater'] },
  { id: 'shepherds-bush', name: "Shepherd's Bush", city: 'London', lat: 51.5050, lng: -0.2260, radiusMeters: 750, touristIndex: 0.25, aliases: ['w12'] },
  { id: 'hammersmith', name: 'Hammersmith', city: 'London', lat: 51.4920, lng: -0.2230, radiusMeters: 750, touristIndex: 0.20, aliases: ['w6'] },
  { id: 'chelsea', name: 'Chelsea', city: 'London', lat: 51.4870, lng: -0.1690, radiusMeters: 750, touristIndex: 0.45, aliases: ['sw3', 'sw10', 'kings road'] },
  { id: 'fulham', name: 'Fulham', city: 'London', lat: 51.4790, lng: -0.1950, radiusMeters: 850, touristIndex: 0.15, aliases: ['sw6', 'parsons green'] },
]

export const NEIGHBOURHOOD_BY_ID = new Map(NEIGHBOURHOODS.map((n) => [n.id, n]))

/** Geographic centre of the seeded area — the default "London" origin. */
export const LONDON_CENTRE = { lat: 51.5136, lng: -0.1200 }

/**
 * Compass groupings, purely for the location picker. 43 chips in one rail is
 * unusable on a phone; "I'm in south London" is how people actually narrow it.
 */
export const NEIGHBOURHOOD_GROUPS: { label: string; ids: string[] }[] = [
  { label: 'Central', ids: ['soho', 'chinatown', 'covent-garden', 'fitzrovia', 'bloomsbury', 'mayfair', 'marylebone', 'kings-cross'] },
  { label: 'North', ids: ['camden', 'kentish-town', 'angel', 'clerkenwell', 'highbury', 'stoke-newington'] },
  { label: 'East', ids: ['shoreditch', 'hoxton', 'spitalfields', 'whitechapel', 'bethnal-green', 'dalston', 'london-fields', 'hackney', 'hackney-wick', 'bow', 'walthamstow'] },
  { label: 'South', ids: ['borough', 'bermondsey', 'elephant-castle', 'camberwell', 'peckham', 'new-cross', 'deptford', 'greenwich', 'brixton', 'clapham', 'battersea'] },
  { label: 'West', ids: ['notting-hill', 'ladbroke-grove', 'paddington', 'shepherds-bush', 'hammersmith', 'chelsea', 'fulham'] },
]
