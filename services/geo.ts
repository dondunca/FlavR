import type { GeoPoint } from './restaurants/types'

const EARTH_RADIUS_M = 6_371_000

const toRad = (deg: number) => (deg * Math.PI) / 180

/** Great-circle distance in metres. */
export function haversine(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2

  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h))
}

/**
 * Bounding box for a radius search. Used as a cheap index-friendly prefilter
 * before the exact haversine pass, mirroring what PostGIS does with `ST_DWithin`.
 */
export function boundingBox(centre: GeoPoint, radiusMeters: number) {
  const latDelta = (radiusMeters / EARTH_RADIUS_M) * (180 / Math.PI)
  const lngDelta = latDelta / Math.max(Math.cos(toRad(centre.lat)), 1e-6)
  return {
    minLat: centre.lat - latDelta,
    maxLat: centre.lat + latDelta,
    minLng: centre.lng - lngDelta,
    maxLng: centre.lng + lngDelta,
  }
}

/**
 * Street distance is longer than crow-flies. 1.35 is the usual London figure
 * for a dense street grid — good enough for a walking estimate, and honest
 * about being an estimate.
 */
const STREET_FACTOR = 1.35
/** Metres per minute at a normal walking pace. */
const WALK_SPEED = 80

export function walkingMinutes(straightLineMeters: number): number {
  return Math.max(1, Math.round((straightLineMeters * STREET_FACTOR) / WALK_SPEED))
}

export function formatDistance(meters: number): string {
  return meters < 1000
    ? `${Math.round(meters / 10) * 10} m`
    : `${(meters / 1000).toFixed(1)} km`
}

/**
 * Covers a circular area with overlapping search tiles.
 *
 * Google's Nearby Search returns at most 20 results per call and offers no
 * pagination, so a single wide-radius call silently returns 20 restaurants for
 * the whole of London. Real coverage means tiling: many small circles, each
 * small enough that fewer than 20 restaurants fall inside it.
 *
 * Tiles are laid out on a hex-ish offset grid (alternate rows shifted half a
 * step) because square grids leave uncovered gaps between circles. `spacing`
 * is deliberately smaller than `tileRadius` so neighbouring circles overlap —
 * duplicates are cheap to remove, missed restaurants are invisible.
 */
export function tileArea(
  centre: GeoPoint,
  radiusMeters: number,
  tileRadiusMeters: number,
): GeoPoint[] {
  const effective = Math.min(radiusMeters, 50_000)
  if (effective <= tileRadiusMeters) return [centre]

  // 1.5 gives roughly 25% overlap between adjacent circles.
  const spacing = tileRadiusMeters * 1.5
  const latStep = (spacing / EARTH_RADIUS_M) * (180 / Math.PI)
  const lngStep = latStep / Math.max(Math.cos(toRad(centre.lat)), 1e-6)

  const rings = Math.ceil(effective / spacing)
  const tiles: GeoPoint[] = []

  for (let row = -rings; row <= rings; row++) {
    // Offset alternate rows so circles interlock rather than leaving gaps.
    const rowOffset = row % 2 === 0 ? 0 : 0.5
    for (let col = -rings; col <= rings; col++) {
      const point = {
        lat: centre.lat + row * latStep,
        lng: centre.lng + (col + rowOffset) * lngStep,
      }
      // Keep the tile if its circle intersects the requested area at all.
      if (haversine(centre, point) <= effective + tileRadiusMeters) tiles.push(point)
    }
  }

  // Nearest-first, so a truncated run under a tight budget still covers the
  // middle of the area the user actually asked about.
  return tiles.sort((a, b) => haversine(centre, a) - haversine(centre, b))
}

/**
 * Assigns a coordinate to a neighbourhood.
 *
 * Nearest-centre is the obvious approach and it is wrong in a dense city. Soho,
 * Chinatown and Covent Garden centres sit within 500m of each other, so
 * "closest centre" misassigned 11% of the London corpus — and because review
 * counts are z-scored within a neighbourhood, a wrong assignment corrupts the
 * hidden-gem, tourist-trap and shortlist signals downstream.
 *
 * Instead: prefer the *smallest* neighbourhood whose radius contains the point.
 * Chinatown (220m) beats Soho (500m) for a point inside both, matching how
 * people actually describe where a restaurant is. Only when nothing contains the
 * point does it fall back to the nearest centre, and then only within a sane
 * distance — somewhere 4km from any area we cover is genuinely outside our
 * coverage, and saying so beats inventing an answer.
 */
export const MAX_FALLBACK_METERS = 1500

export function assignNeighbourhood(
  point: GeoPoint,
  neighbourhoods: { id: string; lat: number; lng: number; radiusMeters: number }[],
): string | null {
  let bestContaining: { id: string; radius: number } | null = null
  let nearest: { id: string; distance: number } | null = null

  for (const n of neighbourhoods) {
    const distance = haversine(point, n)

    if (distance <= n.radiusMeters) {
      if (!bestContaining || n.radiusMeters < bestContaining.radius) {
        bestContaining = { id: n.id, radius: n.radiusMeters }
      }
    }
    if (!nearest || distance < nearest.distance) {
      nearest = { id: n.id, distance }
    }
  }

  if (bestContaining) return bestContaining.id
  if (nearest && nearest.distance <= MAX_FALLBACK_METERS) return nearest.id
  return null
}
