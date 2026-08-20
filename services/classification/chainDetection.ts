import { normalizeName } from '../db/normalize'
import { domainOf } from '../resolution/entityResolution'
import type { ChainTier, SourceRestaurant } from '../restaurants/types'

/**
 * Chain classification.
 *
 * The single most important filter in the product. "Where would a local send
 * me?" almost never resolves to a national chain, so this runs before scoring
 * and its output drives both a hard eligibility filter and a -30 penalty.
 *
 * Three independent signals, because any one alone is wrong often enough to
 * matter:
 *   1. A curated list of known chains — precise, but never complete.
 *   2. Branch counting within the corpus — catches unknown chains, but blind
 *      to a chain with one London site.
 *   3. Name and domain heuristics — catches franchise markers like a branch
 *      suffix ("Wagamama Camden") or a numbered outlet.
 */

/**
 * Known chain operators, by the tier they belong to. Matching is on the
 * normalized name, so "Nando's Camden" matches "nandos".
 *
 * This list is deliberately conservative. A false positive here demotes a good
 * independent by 30 points, which is far worse than missing a chain that the
 * branch counter will probably catch anyway.
 */
const KNOWN_CHAINS: Record<string, ChainTier> = {
  // Global
  mcdonalds: 'global_chain', 'burger king': 'global_chain', kfc: 'global_chain',
  subway: 'global_chain', starbucks: 'global_chain', 'five guys': 'global_chain',
  'shake shack': 'global_chain', 'hard rock cafe': 'global_chain', 'pizza hut': 'global_chain',
  dominos: 'global_chain', 'tgi fridays': 'global_chain', nobu: 'global_chain',
  'papa johns': 'global_chain', chipotle: 'global_chain', 'taco bell': 'global_chain',
  // National (UK)
  nandos: 'national_chain', wagamama: 'national_chain', 'pizza express': 'national_chain',
  'franco manca': 'national_chain', 'honest burgers': 'national_chain', byron: 'national_chain',
  itsu: 'national_chain', pret: 'national_chain', 'pret a manger': 'national_chain',
  wahaca: 'national_chain', zizzi: 'national_chain', 'ask italian': 'national_chain',
  bills: 'national_chain', cote: 'national_chain', leon: 'national_chain',
  'gourmet burger kitchen': 'national_chain', 'angus steakhouse': 'national_chain',
  garfunkels: 'national_chain', 'bella italia': 'national_chain', dishoom: 'national_chain',
  'giraffe': 'national_chain', 'yo sushi': 'national_chain', 'las iguanas': 'national_chain',
  'turtle bay': 'national_chain', 'the ivy': 'national_chain', 'browns': 'national_chain',
  gails: 'national_chain', 'rosas thai': 'national_chain', 'pizza pilgrims': 'national_chain',
  'burger & lobster': 'national_chain', 'sushi samba': 'national_chain',
  'hard rock': 'global_chain',
  'the breakfast club': 'national_chain', 'comptoir libanais': 'national_chain',
  tortilla: 'national_chain', meatliquor: 'national_chain', 'meat liquor': 'national_chain',
  'the alchemist': 'national_chain', 'big easy': 'national_chain', 'banana tree': 'national_chain',
  'thai square': 'national_chain', 'sticks n sushi': 'national_chain',
  // Global operators with a London presence that the UK-centric list missed.
  // Every one of these was classified "independent" on the first live ingest.
  haidilao: 'global_chain', 'din tai fung': 'global_chain', wingstop: 'global_chain',
  popeyes: 'global_chain', jollibee: 'global_chain', eggslut: 'global_chain',
  "dave's hot chicken": 'global_chain', 'shake shack': 'global_chain',
  spudbros: 'national_chain',
  // South London fried-chicken and pizza operators, which a central-London
  // sweep never surfaces — found by ingesting Peckham and Dalston.
  morleys: 'regional_chain', chickenshop: 'regional_chain', 'perfect fried chicken': 'regional_chain',
  // Members' clubs are deliberately NOT listed here. Adding "the arts club"
  // demoted Sessions Arts Club — a genuine Clerkenwell independent — by 30
  // points, because the needle normalises to "arts club" and those two words
  // appear consecutively in its name. Whole-token matching does not help when
  // the tokens really are there.
  //
  // The deeper error was modelling: "you cannot walk in" is a question of
  // access, not of how many premises an operator runs. If members-only venues
  // should be excluded, that belongs in an eligibility filter with its own
  // evidence, not smuggled into the chain tier.
  // Regional (London-scale multi-site operators)
  'flat iron': 'regional_chain', homeslice: 'regional_chain', 'granger': 'regional_chain',
  'balthazar': 'regional_chain', 'german gymnasium': 'regional_chain',
  'busaba': 'regional_chain', 'ping pong': 'regional_chain', 'patty and bun': 'regional_chain',
  'yard sale pizza': 'regional_chain', crosstown: 'regional_chain', 'farmer j': 'regional_chain',
  'zia lucia': 'regional_chain',
}

/**
 * Multi-site operators whose restaurants each trade under a different name.
 *
 * Branch counting is structurally blind to these. "Circolo Popolare" and "Ave
 * Mario" share an owner, a supply chain, a design language and a marketing
 * playbook — but not one character of name, so no amount of corpus analysis
 * will ever link them. Only a curated mapping can.
 *
 * They matter more than ordinary chains, not less: the whole point of the
 * model is that the diner cannot tell. Someone who would never book a Pizza
 * Express walks into a 41,000-review Big Mamma room believing they have found
 * something one-off. That is exactly the confusion this product exists to
 * clear up, so the group is named in the evidence rather than silently scored.
 */
const RESTAURANT_GROUPS: Record<string, { group: string; tier: ChainTier }> = {
  'circolo popolare': { group: 'Big Mamma Group', tier: 'regional_chain' },
  'ave mario': { group: 'Big Mamma Group', tier: 'regional_chain' },
  jacuzzi: { group: 'Big Mamma Group', tier: 'regional_chain' },
  carlotta: { group: 'Big Mamma Group', tier: 'regional_chain' },
  'la bellezza': { group: 'Big Mamma Group', tier: 'regional_chain' },
}

/**
 * The registry, compiled once with its needles run through the same normaliser
 * the restaurant names get.
 *
 * This is load-bearing, and its absence was a silent bug. `normalizeName`
 * strips category words — "the", "cafe", "kitchen", "restaurant", "bar",
 * "london" — so "Hard Rock Cafe" arrives as "hard rock" and could never match
 * a raw needle of "hard rock cafe". Three entries were dead on arrival for
 * exactly this reason: "hard rock cafe", "the ivy", and "gourmet burger
 * kitchen". Normalising both sides means an entry can be written the way the
 * restaurant actually spells itself.
 */
const REGISTRY: {
  needle: string[]
  label: string
  group?: string
  tier: ChainTier
}[] = [
  ...Object.entries(RESTAURANT_GROUPS).map(([label, { group, tier }]) => ({
    needle: normalizeName(label).split(' ').filter(Boolean),
    label,
    group,
    tier,
  })),
  ...Object.entries(KNOWN_CHAINS).map(([label, tier]) => ({
    needle: normalizeName(label).split(' ').filter(Boolean),
    label,
    tier,
  })),
].filter((e) => e.needle.length > 0)

/**
 * Whole-token phrase match rather than substring.
 *
 * `includes` on raw strings would let "byron" fire on "Byronic Cafe" and
 * "leon" on "Leonardo's" — a false positive here costs a genuine independent
 * 30 points, which the registry comment rightly calls the expensive error.
 */
function matchesOperator(haystack: string, needle: string[]): boolean {
  const tokens = haystack.split(' ').filter(Boolean)
  for (let i = 0; i + needle.length <= tokens.length; i++) {
    if (needle.every((t, j) => tokens[i + j] === t)) return true
  }
  return false
}

/** Neighbourhood and district suffixes that mark a branch rather than a single site. */
const BRANCH_SUFFIX =
  /\b(soho|shoreditch|hackney|dalston|brixton|peckham|camden|angel|islington|borough|bermondsey|chinatown|covent garden|kings cross|notting hill|mayfair|marylebone|city|westfield|canary wharf|spitalfields|victoria|waterloo|paddington|leicester square|oxford (street|circus)|piccadilly|bank|holborn|clapham|fulham|chelsea|kensington|wimbledon|greenwich|stratford|branch|no\.? ?\d+)\b/i

/**
 * Street-address suffixes ("Dean Street", "Drury Lane", "Exmouth Market").
 *
 * Groups routinely name branches after the street rather than the district, so
 * without this "Barrafina Dean Street" and "Barrafina Drury Lane" read as two
 * unrelated restaurants and the branch count never rises above one.
 */
const STREET_SUFFIX =
  /\s\w+\s(street|st|road|rd|lane|ln|market|square|sq|hill|grove|park|place|row|walk|terrace|avenue|ave|gardens|yard|wharf|arches)$/i

const FRANCHISE_MARKERS = /\b(franchise|plc|group (ltd|limited)|international|worldwide)\b/i

export interface ChainAssessment {
  tier: ChainTier
  /** 0–1. Not a tier ordinal — a confidence that this is a chain of any kind. */
  probability: number
  /** Human-readable evidence, shown in the admin dashboard. */
  evidence: string[]
}

/**
 * Counts how many distinct premises in the corpus share a restaurant's base
 * name. Two branches is a small local group; six is a regional chain.
 */
export function countBranches(name: string, corpusNames: string[]): number {
  const base = baseName(name)
  if (base.length < 3) return 1
  return corpusNames.filter((other) => baseName(other) === base).length
}

/** Name with any branch suffix removed, so "Barrafina Dean Street" → "barrafina". */
export function baseName(name: string): string {
  const normalized = normalizeName(name)
  const stripped = normalized
    .replace(STREET_SUFFIX, '')
    .replace(BRANCH_SUFFIX, '')
    .replace(/\s+/g, ' ')
    .trim()

  // If stripping consumed the whole name, the "suffix" was the actual name —
  // "Silk Road" is a Xinjiang restaurant in Camberwell, not a branch on a road.
  // Falling back protects single-site restaurants whose names happen to end in
  // a street or district word.
  return stripped.length >= 3 ? stripped : normalized
}

/**
 * Branch count → tier. The thresholds encode the product's stance: up to three
 * sites is still someone's small business, and is treated as such.
 */
function tierForBranchCount(count: number): ChainTier {
  if (count <= 1) return 'independent'
  if (count <= 3) return 'small_local_group'
  if (count <= 12) return 'regional_chain'
  if (count <= 60) return 'national_chain'
  return 'global_chain'
}

const TIER_RANK: Record<ChainTier, number> = {
  independent: 0,
  small_local_group: 1,
  regional_chain: 2,
  national_chain: 3,
  global_chain: 4,
}

const TIER_PROBABILITY: Record<ChainTier, number> = {
  independent: 0.03,
  small_local_group: 0.25,
  regional_chain: 0.65,
  national_chain: 0.9,
  global_chain: 0.98,
}

/**
 * Classify one restaurant.
 *
 * `corpusNames` is every restaurant name currently known, used for branch
 * counting. `declaredTier` is a curated or admin-supplied value, which always
 * wins — manual correction has to be able to beat the heuristics.
 */
export function classifyChain(params: {
  name: string
  website?: string | null
  corpusNames?: string[]
  declaredTier?: ChainTier | null
}): ChainAssessment {
  const { name, website, corpusNames = [], declaredTier } = params
  const evidence: string[] = []

  if (declaredTier) {
    return {
      tier: declaredTier,
      probability: TIER_PROBABILITY[declaredTier],
      evidence: ['Manually classified'],
    }
  }

  const normalized = normalizeName(name)
  const base = baseName(name)

  // 1. Known operator, or a known multi-brand group.
  let knownTier: ChainTier | null = null

  for (const { needle, label, group, tier } of REGISTRY) {
    if (!matchesOperator(normalized, needle) && !matchesOperator(base, needle)) continue
    knownTier = tier
    evidence.push(
      group
        ? `Trades under a different name but belongs to the ${group}`
        : `Matches known chain operator "${label}"`,
    )
    break
  }

  // 2. Branch count in the corpus.
  const branches = countBranches(name, corpusNames)
  const branchTier = tierForBranchCount(branches)
  if (branches > 1) {
    evidence.push(`${branches} premises share the base name "${base}"`)
  }

  // 3. Name and domain heuristics.
  let heuristicTier: ChainTier = 'independent'
  if (BRANCH_SUFFIX.test(name) && branches > 1) {
    heuristicTier = 'small_local_group'
    evidence.push('Name carries a location suffix, indicating a branch')
  }
  if (FRANCHISE_MARKERS.test(name)) {
    heuristicTier = 'regional_chain'
    evidence.push('Name contains a franchise or group marker')
  }
  const domain = domainOf(website ?? null)
  if (domain && /^(order|book|www\d)\./.test(domain)) {
    evidence.push('Website uses a centralised ordering subdomain')
  }

  // Take the strongest signal; a known operator is authoritative.
  const tier =
    knownTier ??
    ([branchTier, heuristicTier].sort((a, b) => TIER_RANK[b] - TIER_RANK[a])[0] as ChainTier)

  if (evidence.length === 0) evidence.push('No chain indicators found')

  return { tier, probability: TIER_PROBABILITY[tier], evidence }
}

/** Convenience for the aggregator: classify a whole batch against itself. */
export function classifyBatch(
  records: { name: string; website?: string | null; declaredTier?: ChainTier | null }[],
): Map<string, ChainAssessment> {
  const names = records.map((r) => r.name)
  return new Map(
    records.map((r) => [
      r.name,
      classifyChain({
        name: r.name,
        website: r.website,
        corpusNames: names,
        declaredTier: r.declaredTier ?? null,
      }),
    ]),
  )
}

export function isEligible(
  tier: ChainTier,
  eligibility: Record<ChainTier, boolean>,
): boolean {
  return eligibility[tier] === true
}

export function sourceNames(records: SourceRestaurant[]): string[] {
  return records.map((r) => r.name)
}
