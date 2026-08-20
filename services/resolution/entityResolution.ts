import { normalizeName } from '../db/normalize'
import { haversine } from '../geo'
import type { SourceRestaurant } from '../restaurants/types'

/**
 * Entity resolution.
 *
 * Sources describe the same restaurant differently ("Barrafina", "Barrafina
 * Dean St.", "BARRAFINA - Soho") and describe *different* restaurants almost
 * identically (two branches of the same group, 400 m apart). Both errors are
 * costly: a missed merge splits one restaurant's signals across two weak
 * candidates, and a false merge blends two businesses into a fiction.
 *
 * The discriminator that does most of the work is distance. Two records with
 * near-identical names 30 m apart are the same restaurant; 2 km apart they are
 * two branches, and must stay separate so the chain classifier can count them.
 */

// ---------------------------------------------------------------------------
// String similarity
// ---------------------------------------------------------------------------

/** Jaro similarity, 0–1. */
function jaro(a: string, b: string): number {
  if (a === b) return 1
  if (!a.length || !b.length) return 0

  const matchWindow = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1)
  const aMatched = new Array<boolean>(a.length).fill(false)
  const bMatched = new Array<boolean>(b.length).fill(false)

  let matches = 0
  for (let i = 0; i < a.length; i++) {
    const start = Math.max(0, i - matchWindow)
    const end = Math.min(i + matchWindow + 1, b.length)
    for (let j = start; j < end; j++) {
      if (bMatched[j] || a[i] !== b[j]) continue
      aMatched[i] = true
      bMatched[j] = true
      matches++
      break
    }
  }
  if (matches === 0) return 0

  let transpositions = 0
  let k = 0
  for (let i = 0; i < a.length; i++) {
    if (!aMatched[i]) continue
    while (!bMatched[k]) k++
    if (a[i] !== b[k]) transpositions++
    k++
  }

  const m = matches
  return (m / a.length + m / b.length + (m - transpositions / 2) / m) / 3
}

/** Jaro-Winkler — boosts common prefixes, which restaurant names usually share. */
export function jaroWinkler(a: string, b: string): number {
  const j = jaro(a, b)
  if (j < 0.7) return j
  let prefix = 0
  for (let i = 0; i < Math.min(4, a.length, b.length); i++) {
    if (a[i] !== b[i]) break
    prefix++
  }
  return j + prefix * 0.1 * (1 - j)
}

// ---------------------------------------------------------------------------
// Blocking
// ---------------------------------------------------------------------------

/**
 * Geohash-style block key. Comparing every record against every other is
 * O(n²); bucketing by a coarse grid first makes it linear in practice.
 * ~0.01° is roughly 1.1 km of latitude, and neighbouring cells are also
 * checked so a restaurant near a cell edge is not missed.
 */
export function blockKey(lat: number, lng: number): string {
  return `${Math.round(lat * 100)}:${Math.round(lng * 100)}`
}

function neighbourKeys(lat: number, lng: number): string[] {
  const la = Math.round(lat * 100)
  const ln = Math.round(lng * 100)
  const keys: string[] = []
  for (let dLa = -1; dLa <= 1; dLa++) {
    for (let dLn = -1; dLn <= 1; dLn++) keys.push(`${la + dLa}:${ln + dLn}`)
  }
  return keys
}

// ---------------------------------------------------------------------------
// Scoring a candidate pair
// ---------------------------------------------------------------------------

export interface MatchEvidence {
  nameSimilarity: number
  distanceMeters: number
  sharedPlaceId: boolean
  sharedPhone: boolean
  sharedDomain: boolean
  confidence: number
}

/** Strips protocol/subdomain so "www.kilnsoho.com" and "kilnsoho.com" match. */
export function domainOf(url: string | null): string | null {
  if (!url) return null
  try {
    return new URL(url.startsWith('http') ? url : `https://${url}`).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}

const digitsOf = (phone: string | null) => (phone ? phone.replace(/\D/g, '').slice(-9) : null)

/**
 * Confidence that two source records describe the same restaurant.
 *
 * A shared Google Place ID is decisive on its own. Otherwise the score is a
 * weighted blend dominated by name similarity and proximity, with phone and
 * domain as strong corroborators.
 */
export function matchConfidence(a: SourceRestaurant, b: SourceRestaurant): MatchEvidence {
  const nameSimilarity = jaroWinkler(normalizeName(a.name), normalizeName(b.name))
  const distanceMeters = haversine({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng })

  const sharedPlaceId = Boolean(
    a.googlePlaceId && b.googlePlaceId && a.googlePlaceId === b.googlePlaceId,
  )
  const phoneA = digitsOf(a.phone)
  const phoneB = digitsOf(b.phone)
  const sharedPhone = Boolean(phoneA && phoneB && phoneA === phoneB)

  const domainA = domainOf(a.website)
  const domainB = domainOf(b.website)
  const sharedDomain = Boolean(domainA && domainB && domainA === domainB)

  if (sharedPlaceId) {
    return { nameSimilarity, distanceMeters, sharedPlaceId, sharedPhone, sharedDomain, confidence: 1 }
  }

  // Proximity decays over ~250 m: same building is near-certain, same street
  // plausible, and beyond a few hundred metres it stops supporting a merge.
  const proximity = Math.exp(-distanceMeters / 250)

  let confidence = nameSimilarity * 0.55 + proximity * 0.35
  if (sharedPhone) confidence += 0.25
  // A shared domain is weaker evidence than a shared phone: every branch of a
  // group shares the group's website, so on its own it must not force a merge.
  if (sharedDomain) confidence += 0.08

  // Hard veto. Two records more than 400 m apart are different premises even
  // when the names match exactly — that is a second branch, not a duplicate.
  if (distanceMeters > 400) confidence = Math.min(confidence, 0.45)

  return {
    nameSimilarity,
    distanceMeters,
    sharedPlaceId,
    sharedPhone,
    sharedDomain,
    confidence: Math.min(1, confidence),
  }
}

// ---------------------------------------------------------------------------
// Clustering
// ---------------------------------------------------------------------------

export const AUTO_MERGE_THRESHOLD = 0.82
/** Between this and the auto threshold, a human decides — see the admin dashboard. */
export const REVIEW_THRESHOLD = 0.68

export interface ResolvedCluster {
  /** Canonical id, taken from the highest-priority source in the cluster. */
  id: string
  records: SourceRestaurant[]
  /** Pairs that were close but not close enough — surfaced for manual review. */
  uncertain: { other: SourceRestaurant; evidence: MatchEvidence }[]
}

/** Google's record wins ties for canonical fields: broadest, most structured coverage. */
const SOURCE_PRIORITY = { google: 3, yelp: 2, editorial: 1, reddit: 0 } as const

/**
 * Groups source records into clusters, one per real restaurant.
 *
 * Union-find over blocked candidate pairs. Transitivity is intentional: if
 * Google matches Yelp and Yelp matches an editorial record, all three are one
 * restaurant even where the Google and editorial names diverge.
 */
export function resolveEntities(records: SourceRestaurant[]): ResolvedCluster[] {
  const parent = new Map<number, number>()
  const find = (x: number): number => {
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)!
    while (parent.get(x) !== root) {
      const next = parent.get(x)!
      parent.set(x, root)
      x = next
    }
    return root
  }
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(ra, rb)
  }

  records.forEach((_, i) => parent.set(i, i))

  // Bucket by coarse grid so we only compare plausible neighbours.
  const blocks = new Map<string, number[]>()
  records.forEach((r, i) => {
    const key = blockKey(r.lat, r.lng)
    const list = blocks.get(key)
    if (list) list.push(i)
    else blocks.set(key, [i])
  })

  const uncertainByIndex = new Map<number, { other: SourceRestaurant; evidence: MatchEvidence }[]>()
  const compared = new Set<string>()

  records.forEach((record, i) => {
    for (const key of neighbourKeys(record.lat, record.lng)) {
      for (const j of blocks.get(key) ?? []) {
        if (i >= j) continue
        const pairKey = `${i}:${j}`
        if (compared.has(pairKey)) continue
        compared.add(pairKey)

        // Records from the same source are distinct businesses by construction.
        if (records[i].source === records[j].source) continue

        const evidence = matchConfidence(records[i], records[j])
        if (evidence.confidence >= AUTO_MERGE_THRESHOLD) {
          union(i, j)
        } else if (evidence.confidence >= REVIEW_THRESHOLD) {
          const list = uncertainByIndex.get(i) ?? []
          list.push({ other: records[j], evidence })
          uncertainByIndex.set(i, list)
        }
      }
    }
  })

  const clusters = new Map<number, number[]>()
  records.forEach((_, i) => {
    const root = find(i)
    const list = clusters.get(root)
    if (list) list.push(i)
    else clusters.set(root, [i])
  })

  return [...clusters.values()].map((indices) => {
    const members = indices.map((i) => records[i])
    const canonical = [...members].sort(
      (a, b) => SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source],
    )[0]

    return {
      id: canonicalId(canonical),
      records: members,
      uncertain: indices.flatMap((i) => uncertainByIndex.get(i) ?? []),
    }
  })
}

function canonicalId(record: SourceRestaurant): string {
  return normalizeName(record.name).replace(/\s+/g, '-') || record.sourceId
}
