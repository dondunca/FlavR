import { LONDON_SEED } from '@/data/seed/london'
import { positionFor } from '@/data/seed/generate'
import type { SeedEntry } from '@/data/seed/types'
import { haversine } from '../geo'
import type { GeoArea } from './types'

/** Stable id derived from the name, so ids survive corpus edits and restarts. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
}

export interface PlacedEntry {
  entry: SeedEntry
  id: string
  lat: number
  lng: number
}

let placed: PlacedEntry[] | null = null

/** The corpus with positions resolved, computed once per process. */
export function placedEntries(): PlacedEntry[] {
  if (!placed) {
    placed = LONDON_SEED.map((entry) => {
      const { lat, lng } = positionFor(entry)
      return { entry, id: slugify(entry.name), lat, lng }
    })
  }
  return placed
}

/**
 * Mock geographic search. Each adapter calls this and then decides its own
 * coverage on top — real platforms do not all know about the same restaurants,
 * and modelling that is what makes cross-platform consistency scoring mean
 * something.
 */
export function entriesNear(area: GeoArea): PlacedEntry[] {
  return placedEntries().filter((p) => {
    if (!Number.isFinite(area.radiusMeters)) return true
    return haversine(area, { lat: p.lat, lng: p.lng }) <= area.radiusMeters
  })
}

export function entryById(id: string): PlacedEntry | undefined {
  return placedEntries().find((p) => p.id === id)
}
