import raw from '@/data/snapshot.json'
import type { CorpusSnapshot } from './memory'

/**
 * The committed corpus snapshot, bundled into the deployment.
 *
 * Kept in its own module so the JSON is only pulled into a bundle that
 * actually selects the memory driver — `services/db/index.ts` imports this
 * dynamically. A SQLite or Postgres deployment never loads these bytes.
 *
 * Regenerate with `npm run snapshot` after changing the corpus, the scoring
 * weights, or anything else that feeds the pipeline.
 */
export function loadSnapshot(): CorpusSnapshot {
  return raw as unknown as CorpusSnapshot
}
