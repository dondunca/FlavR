/**
 * Credential checker: `npm run sources`
 *
 * Reports which sources are live and, for the ones with a key, actually calls
 * the API to prove the key works. A key that is merely *present* tells you
 * nothing — the common failures are billing not enabled on the Google project,
 * a Yelp account on a tier that 403s, and a Reddit app created as the wrong
 * type. Each of those produces a distinct HTTP response, so the fix can be
 * specific rather than "check your key".
 *
 * Run with Node's native TypeScript support; no build step, no imports from the
 * app so it works before anything is installed beyond node_modules.
 */

const GREEN = '\x1b[32m'
const RED = '\x1b[31m'
const YELLOW = '\x1b[33m'
const DIM = '\x1b[2m'
const BOLD = '\x1b[1m'
const RESET = '\x1b[0m'

interface CheckResult {
  name: string
  configured: boolean
  ok: boolean
  detail: string
  fix?: string
}

const env = (key: string): string | null => {
  const value = process.env[key]
  return value && value.trim().length > 0 ? value.trim() : null
}

// --- Google Places (New) ----------------------------------------------------

async function checkGoogle(): Promise<CheckResult> {
  const name = 'Google Places'
  const key = env('GOOGLE_PLACES_API_KEY')
  if (!key) {
    return {
      name, configured: false, ok: false,
      detail: 'GOOGLE_PLACES_API_KEY not set — using the demo corpus.',
      fix: 'console.cloud.google.com → new project → enable "Places API (New)" → Credentials → API key. Billing must be on.',
    }
  }

  try {
    // Cheapest possible real call: one field, one result, tiny radius.
    const res = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'places.id',
      },
      body: JSON.stringify({
        includedTypes: ['restaurant'],
        maxResultCount: 1,
        locationRestriction: {
          circle: { center: { latitude: 51.5136, longitude: -0.1365 }, radius: 500 },
        },
      }),
    })

    const body = await res.text()

    if (res.ok) {
      const count = (JSON.parse(body).places ?? []).length
      return {
        name, configured: true, ok: true,
        detail: `Live. Soho probe returned ${count} place${count === 1 ? '' : 's'}.`,
      }
    }

    // Google's failure modes are distinguishable and each has a different fix.
    if (/BILLING|billing/.test(body)) {
      return {
        name, configured: true, ok: false,
        detail: `HTTP ${res.status} — billing is not enabled on the project.`,
        fix: 'Google will not serve Places results without a billing account, even inside the free quota. Enable billing on the Cloud project.',
      }
    }
    if (res.status === 403 && /SERVICE_DISABLED|has not been used/.test(body)) {
      return {
        name, configured: true, ok: false,
        detail: `HTTP 403 — "Places API (New)" is not enabled on this project.`,
        fix: 'APIs & Services → Library → enable "Places API (New)". Note it is a different product from the legacy "Places API".',
      }
    }
    if (res.status === 403) {
      return {
        name, configured: true, ok: false,
        detail: 'HTTP 403 — the key is restricted and this request was refused.',
        fix: 'Check the key\'s API restrictions (must allow Places API New) and any IP/referrer restriction. This runs server-side, so a browser-referrer restriction will block it.',
      }
    }
    if (res.status === 400 && /API key not valid/.test(body)) {
      return {
        name, configured: true, ok: false,
        detail: 'The key is not valid.',
        fix: 'Copy the key again from Credentials — a trailing space or newline is the usual culprit.',
      }
    }

    return {
      name, configured: true, ok: false,
      detail: `HTTP ${res.status}: ${body.slice(0, 160)}`,
    }
  } catch (error) {
    return {
      name, configured: true, ok: false,
      detail: `Network error: ${(error as Error).message}`,
    }
  }
}

// --- Yelp Fusion ------------------------------------------------------------

async function checkYelp(): Promise<CheckResult> {
  const name = 'Yelp Fusion'
  const key = env('YELP_API_KEY')
  if (!key) {
    return {
      name, configured: false, ok: false,
      detail: 'YELP_API_KEY not set — using the demo corpus.',
      fix: 'yelp.com/developers/v3/manage_app → create an app → copy the API Key.',
    }
  }

  try {
    const res = await fetch(
      'https://api.yelp.com/v3/businesses/search?latitude=51.5136&longitude=-0.1365&radius=1000&categories=restaurants&limit=1',
      { headers: { Authorization: `Bearer ${key}` } },
    )
    const body = await res.text()

    if (res.ok) {
      const total = JSON.parse(body).total ?? 0
      return {
        name, configured: true, ok: true,
        detail: `Live. Soho probe found ${total} businesses.`,
      }
    }
    if (res.status === 401) {
      return {
        name, configured: true, ok: false,
        detail: 'HTTP 401 — the key was rejected.',
        fix: 'Regenerate the API Key at yelp.com/developers/v3/manage_app. Note it is the "API Key", not the Client ID or Client Secret.',
      }
    }
    if (res.status === 403) {
      return {
        name, configured: true, ok: false,
        detail: 'HTTP 403 — valid key, but your account tier is not permitted this endpoint.',
        fix: 'This is an access-tier problem, not an integration bug. Yelp has tightened Fusion access; check your plan on the developer dashboard. The app will keep using the demo corpus meanwhile.',
      }
    }
    if (res.status === 429) {
      return {
        name, configured: true, ok: false,
        detail: 'HTTP 429 — daily quota exhausted.',
        fix: 'Wait for the quota to reset, or request a higher limit.',
      }
    }
    // Yelp validates the key's shape before authenticating it, so a
    // wrong-length value fails as a 400 rather than a 401.
    if (res.status === 400 && /does not match/.test(body)) {
      return {
        name, configured: true, ok: false,
        detail: `That does not look like a Yelp API key (got ${key.length} characters, expected 128).`,
        fix: 'You have probably copied the Client ID or Client Secret. The API Key is the long one, under "API Key" on the manage-app page.',
      }
    }
    return {
      name, configured: true, ok: false,
      detail: `HTTP ${res.status}: ${body.slice(0, 160)}`,
    }
  } catch (error) {
    return {
      name, configured: true, ok: false,
      detail: `Network error: ${(error as Error).message}`,
    }
  }
}

// --- Reddit -----------------------------------------------------------------

async function checkReddit(): Promise<CheckResult> {
  const name = 'Reddit'
  const id = env('REDDIT_CLIENT_ID')
  const secret = env('REDDIT_CLIENT_SECRET')
  const agent = env('REDDIT_USER_AGENT') ?? 'restaurant-roulette/0.1'

  if (!id || !secret) {
    return {
      name, configured: false, ok: false,
      detail: 'REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET not set — using the demo corpus.',
      fix: 'reddit.com/prefs/apps → "create another app..." → type: script. The client id is the string under the app name, not the app name itself.',
    }
  }

  try {
    const basic = Buffer.from(`${id}:${secret}`).toString('base64')
    const tokenRes = await fetch('https://www.reddit.com/api/v1/access_token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': agent,
      },
      body: 'grant_type=client_credentials',
    })

    if (tokenRes.status === 401) {
      return {
        name, configured: true, ok: false,
        detail: 'HTTP 401 — credentials rejected.',
        fix: 'Check the app type is "script" (web apps cannot use client_credentials), and that the client id is the short string under the app name.',
      }
    }
    if (!tokenRes.ok) {
      return {
        name, configured: true, ok: false,
        detail: `Token request failed: HTTP ${tokenRes.status}`,
      }
    }

    const { access_token } = (await tokenRes.json()) as { access_token: string }

    // Prove the token can actually search, not just that it minted.
    const search = await fetch(
      '/r/london+LondonFood/search?q=%22best%20tacos%22&restrict_sr=1&limit=1'.replace(
        /^/,
        'https://oauth.reddit.com',
      ),
      { headers: { Authorization: `Bearer ${access_token}`, 'User-Agent': agent } },
    )

    if (!search.ok) {
      return {
        name, configured: true, ok: false,
        detail: `Token works, but search returned HTTP ${search.status}.`,
        fix: search.status === 429
          ? 'Rate-limited. Reddit throttles hard on a generic User-Agent — set REDDIT_USER_AGENT to something identifying with a contact.'
          : undefined,
      }
    }

    const results = (await search.json()) as { data?: { children?: unknown[] } }
    const hits = results.data?.children?.length ?? 0

    const genericAgent = !/by \/u\/\w+/.test(agent)
    return {
      name, configured: true, ok: true,
      detail: `Live. Search probe returned ${hits} thread${hits === 1 ? '' : 's'}.`,
      fix: genericAgent
        ? 'Working, but REDDIT_USER_AGENT is generic. Reddit rate-limits anonymous-looking agents aggressively — add "by /u/your-username".'
        : undefined,
    }
  } catch (error) {
    return {
      name, configured: true, ok: false,
      detail: `Network error: ${(error as Error).message}`,
    }
  }
}

// --- Anthropic --------------------------------------------------------------

async function checkAnthropic(): Promise<CheckResult> {
  const name = 'Anthropic (review intelligence)'
  const key = env('ANTHROPIC_API_KEY')
  if (!key) {
    return {
      name, configured: false, ok: false,
      detail: 'Not set — using the deterministic heuristic analyzer. Optional.',
      fix: 'console.anthropic.com → API keys. Only worth adding if you want LLM-written review themes.',
    }
  }

  try {
    const res = await fetch('https://api.anthropic.com/v1/models', {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    })
    if (res.ok) {
      return { name, configured: true, ok: true, detail: 'Live. LLM review analyzer active.' }
    }
    return {
      name, configured: true, ok: false,
      detail: `HTTP ${res.status} — key rejected.`,
      fix: 'Regenerate at console.anthropic.com → API keys.',
    }
  } catch (error) {
    return {
      name, configured: true, ok: false,
      detail: `Network error: ${(error as Error).message}`,
    }
  }
}

// --- Report -----------------------------------------------------------------

async function main() {
  console.log(`\n${BOLD}Restaurant Roulette — data source check${RESET}\n`)

  const results = await Promise.all([
    checkGoogle(),
    checkYelp(),
    checkReddit(),
    checkAnthropic(),
  ])

  for (const r of results) {
    const badge = r.ok
      ? `${GREEN}● live${RESET}`
      : r.configured
        ? `${RED}✗ error${RESET}`
        : `${DIM}○ mock${RESET}`

    console.log(`${badge}  ${BOLD}${r.name}${RESET}`)
    console.log(`        ${r.detail}`)
    if (r.fix) console.log(`        ${YELLOW}→ ${r.fix}${RESET}`)
    console.log()
  }

  const live = results.filter((r) => r.ok).length
  const broken = results.filter((r) => r.configured && !r.ok)

  if (broken.length > 0) {
    console.log(
      `${RED}${broken.length} configured source${broken.length === 1 ? '' : 's'} failing.${RESET} ` +
        `Those keep using the demo corpus until fixed.\n`,
    )
  } else if (live === 0) {
    console.log(
      `${DIM}No live sources. The app runs entirely on the demo corpus — ` +
        `copy .env.example to .env.local and add a key to change that.${RESET}\n`,
    )
  } else {
    console.log(`${GREEN}${live} source${live === 1 ? '' : 's'} live.${RESET}\n`)
  }

  if (results.some((r) => r.ok)) {
    console.log(
      `${DIM}Scores are cached per source. After changing keys, re-ingest:\n` +
        `  rm -rf .data   (or hit "Re-ingest" in /admin)${RESET}\n`,
    )
  }
}

void main()
