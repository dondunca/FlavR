/**
 * Checks the App Store Connect copy in APPSTORE.md against Apple's field
 * limits, so an over-long subtitle is caught here rather than by a rejected
 * submission or — worse — by silent truncation in the listing.
 *
 * Apple counts characters, not bytes, and counts a newline as a character.
 *
 *   npm run check:appstore
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const LIMITS = {
  name: 30,
  subtitle: 30,
  promotionalText: 170,
  description: 4000,
  keywords: 100,
} as const

const doc = readFileSync(join(process.cwd(), 'APPSTORE.md'), 'utf8')

/** The fenced block immediately after a heading. */
function blockAfter(heading: string): string {
  const at = doc.indexOf(`## ${heading}`)
  if (at === -1) throw new Error(`APPSTORE.md has no "## ${heading}" section`)
  const open = doc.indexOf('```', at)
  const close = doc.indexOf('```', open + 3)
  if (open === -1 || close === -1) throw new Error(`No code block under "${heading}"`)
  return doc.slice(open + 3, close).replace(/^[a-z]*\n/, '').trim()
}

/** A value from the first table, written as `| Field | \`value\` |`. */
function tableValue(field: string): string {
  const row = new RegExp(`^\\| ${field} \\| \`([^\`]+)\``, 'm').exec(doc)
  if (!row) throw new Error(`APPSTORE.md has no table row for "${field}"`)
  return row[1]
}

const fields: { label: string; value: string; limit: number }[] = [
  { label: 'Name', value: tableValue('Name'), limit: LIMITS.name },
  { label: 'Subtitle', value: tableValue('Subtitle'), limit: LIMITS.subtitle },
  { label: 'Promotional text', value: blockAfter('Promotional text'), limit: LIMITS.promotionalText },
  { label: 'Description', value: blockAfter('Description'), limit: LIMITS.description },
  { label: 'Keywords', value: blockAfter('Keywords'), limit: LIMITS.keywords },
]

let failed = false
for (const { label, value, limit } of fields) {
  const n = [...value].length
  const ok = n <= limit
  if (!ok) failed = true
  console.log(`${ok ? '✓' : '✗'} ${label.padEnd(18)} ${String(n).padStart(4)} / ${limit}`)
}

// Keywords have their own rules: Apple splits on commas, and a space after a
// comma is itself a counted character, so it buys nothing and costs one.
const keywords = blockAfter('Keywords')
if (/,\s/.test(keywords)) {
  console.log('✗ Keywords        contain a space after a comma — wasted characters')
  failed = true
}
const dupes = [...new Set(keywords.split(',').filter((k, i, a) => a.indexOf(k) !== i))]
if (dupes.length) {
  console.log(`✗ Keywords        repeated: ${dupes.join(', ')}`)
  failed = true
}

process.exit(failed ? 1 : 0)
