/**
 * Restaurant name normalization.
 *
 * Deliberately its own module rather than living beside the SQLite driver:
 * entity resolution and chain detection both need it, and importing it must
 * never pull in `node:sqlite`, which is absent on some Node runtimes (and on
 * a Postgres deployment there is no reason to load a SQLite driver at all).
 *
 * Used both as a dedupe blocking key and as the trigram index column in
 * Postgres. Strips punctuation, accents, and the legal and category suffixes
 * that differ between platforms ("Ltd", "Restaurant").
 */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    // Apostrophes are deleted rather than turned into a space, so "McDonald's"
    // normalises to "mcdonalds" and matches the chain registry. Replacing them
    // with a space yields "mcdonald s", which matches nothing.
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|ltd|limited|llp|restaurant|cafe|kitchen|bar|london)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
