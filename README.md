# Flavr

One genuinely great restaurant, chosen the way a food-obsessed local would choose it.

```bash
npm install
npm run dev      # http://localhost:3000 — seeds itself on first spin
npm test         # 197 tests, real Postgres included
```

No database to install, no API keys required to run.

Shipping it to the App Store is a separate build of the same codebase — see
[IOS_RELEASE.md](IOS_RELEASE.md).

---

## What this is

Set a few preferences, hit **🎲 ROULETTE**, get one restaurant. Not a list. The
product only works if you trust the pick, so most of the engineering is in
resisting the thing that makes every other restaurant app converge on the same
answers: **popularity bias**.

Sorting by rating × review volume reliably surfaces chains, tourist traps and
marketing budgets. Everything below exists to fight that.

### Does it actually work?

Ingesting the full London corpus — **219 restaurants across 43 neighbourhoods**
— and ranking it, the top 12 are:

```
95  Rasa N16                Stoke Newington  independent
94  Sömine                  Dalston          independent
93  Peckham Bazaar          Peckham          independent
92  Le Coq                  Highbury         independent
92  Kaieteur Kitchen        New Cross        independent
91  Popolo                  Hoxton           independent
91  Andu Cafe               Dalston          independent
91  The Eagle               Clerkenwell      independent
90  Rochelle Canteen        Shoreditch       independent
90  Cornerstone             Hackney Wick     independent
89  Etta's Seafood Kitchen  Brixton          independent
89  Nandine                 Camberwell       independent
```

Stoke Newington, Dalston, Peckham, Highbury, New Cross, Hoxton, Clerkenwell,
Hackney Wick, Camberwell — no chains, no West End. Meanwhile every chain and
archetypal tourist trap lands at **0**:

```
0   Angus Steakhouse Leicester Square    national chain
0   Garfunkel's Covent Garden            national chain
0   McDonald's Leicester Square          global chain
0   Hard Rock Cafe London                global chain
```

Dishoom is the interesting case — genuinely good cooking (+8.1 on food quality,
base 68.6) but −27 chain, −25 "locals call it overrated", −6.8 tourist trap, so
it publishes at **6/100**. Good chain food is still not what a local sends you to.

Spinning 30 times in Covent Garden — the most chain-dense area in the corpus —
returned an independent **30 times out of 30**.

---

## How the scoring works

`services/scoring/restaurantScore.ts` produces a 0–100 score from seven weighted
components, then applies penalties.

| Component | Weight |
|---|---|
| Food quality | 30 |
| Local & Reddit love | 20 |
| Cross-platform consistency | 15 |
| Recency & momentum | 10 |
| Value for money | 10 |
| Independent / hidden gem | 10 |
| Editorial & awards | 5 |

Penalties: chain −30 · tourist trap −20 · hype-vs-quality −15 · sentiment
decline −10 · suspicious reviews −20 · Reddit "overrated" −25.

### The bias safeguards

Each lives in `services/scoring/safeguards.ts` as a separate tested function,
because each encodes a product decision that should be arguable on its own.

**Bayesian shrinkage** — the headline mechanism. A rating is shrunk toward its
platform's mean in proportion to how little evidence backs it:

```
adjusted = (v/(v+m))·R + (m/(v+m))·C        m = 60
```

So 4.6 from 8,000 reviews → **4.597**, and 4.8 from 180 reviews → **4.650**. The
smaller, better-loved restaurant wins. A test pins that exact case.

**Neighbourhood normalisation** — review counts are z-scored *within* their
neighbourhood. 400 reviews scores 0.11 in Covent Garden and 0.74 in Peckham. This
is what stops footfall from masquerading as quality, and it's used for the
hidden-gem and hype signals too.

Because so much rests on it, neighbourhood *assignment* is deliberate rather than
nearest-centre. Soho, Chinatown and Covent Garden centres sit within 500m of each
other, and nearest-centre misfiled 11% of the corpus — Soho restaurants landing in
Chinatown, Chinatown in Covent Garden — silently corrupting every volume baseline
downstream. Each neighbourhood now carries an extent, and a point is assigned to
the **smallest area containing it** (Chinatown at 220m beats Soho at 500m).
Somewhere outside every area reports no neighbourhood rather than being forced
into a wrong one.

**Popularity damping** — confidence saturates on `log1p(volume)`, so 8,000
reviews is under 1.6× as trustworthy as 180, not 44×.

**Platform balance** — no single source may contribute more than 50% of the
evidence. Breadth of corroboration beats depth on one site.

**New-restaurant protection** — a place open four months isn't worse than one
open ten years, we just know less. Volume-derived penalties ramp from 0 at
opening to full at 18 months rather than punishing a thin record.

**Calibration** (`calibrate()`) — the seven component formulas are conservative,
so raw scores compress into ~40–78 across a corpus spanning McDonald's and
two-Michelin-star kitchens. That ranks correctly but reads wrong. A strictly
monotonic curve restates the scale so 90+ means exceptional — it cannot reorder
any two restaurants, and a test enforces that.

### Weighted roulette, not argmax

`services/recommendation/roulette.ts`. Returning the highest scorer every time
would make this a ranking with an animation on top.

1. Hard-filter on distance, cuisine, budget, open-now, dietary, chain eligibility
2. Build a candidate pool at score ≥ 85, relaxing adaptively if filters are narrow
3. Sample by softmax on score difference: `exp((score − best) / T)`
4. Occasionally draw from a "sleeper" pool instead — quiet, excellent places
5. Apply a bounded taste-graph multiplier; exclude recent spins and blocks

A power law was tried first and is badly behaved: pools span a narrow band
(85–95), so shifting to a floor turns a 10-point spread into a ratio of tens of
thousands and the top scorer wins every spin. Softmax is scale-stable.

The **adventure slider** drives temperature, serendipity rate, novelty bonus
*and pool width*. Pool width is the one that matters — temperature alone only
redistributes probability within a fixed pool. Measured over 100 spins in Soho:

```
Safe  ▁▁▁▁▁▁▁▁   8 distinct restaurants
0.35  ▃▃▃▃▃▃▃▃  12
0.7   ▆▆▆▆▆▆▆▆  18
Wild  ████████  21
```

---

## Data sources

Four adapters, each with a live implementation against the real API contract and
an isolated mock behind the same interface:

```
services/restaurants/google.ts       Places API (New) — discovery, ratings, hours, photos
services/restaurants/yelp.ts         Fusion — cross-platform corroboration
services/restaurants/reddit.ts       OAuth search — the differentiator
services/restaurants/editorial.ts    Michelin / Time Out / Eater registry
```

**Reddit is the differentiator.** It can't be searched geographically, so it
enriches rather than discovers. The load-bearing logic is `classifyMention`: a
comment answering *"best tacos in London?"* is weighted far above a restaurant
posting *"come try our new menu"*. Collapsing those two would reproduce exactly
the marketing-budget bias the product exists to avoid.

Editorial is a **registry**, not one integration — each source has different
access terms, and each provider documents its legal route (licensed feed, public
API, permitted crawling). Providers with no legal route stay unimplemented rather
than scraped.

### Adding API keys

```bash
cp .env.example .env.local     # add whichever keys you have
npm run sources                # verifies each key by calling the real API
rm -rf .data && npm run dev    # re-ingest with the live sources
```

`npm run sources` is the important one: it doesn't just check whether a key is
*present*, it makes a real call and names the specific failure. The three that
actually bite are billing not enabled on the Google project, a Yelp account on a
tier that 403s, and a Reddit app created as the wrong type — each returns a
different status, so each gets a different fix.

| Source | What you need | Common trap |
|---|---|---|
| Google Places | Cloud project → enable **Places API (New)** → API key | Billing must be enabled even inside the free quota. "Places API (New)" is a different product from the legacy "Places API" |
| Yelp Fusion | yelp.com/developers/v3/manage_app → **API Key** | The API Key is 128 chars — it is not the Client ID or Client Secret |
| Reddit | reddit.com/prefs/apps → type **script** | The client id is the short string *under* the app name; a "web app" cannot use client_credentials |
| Anthropic | Optional — swaps the heuristic review analyzer for the LLM one | — |

Each source flips to live independently; the others keep using the demo corpus.
Scores are cached per restaurant, so **re-ingest after changing keys** — delete
`.data/` or use the re-ingest action in `/admin`.

---

## Review intelligence

`services/intelligence/` turns review *text* into structured attributes. Two
implementations behind one function:

- **Heuristic** (default) — deterministic text mining. No key, no cost, testable.
- **LLM** — Claude reads the same text, returns the same shape. Falls back
  silently to the heuristic on any failure.

Both operate on text, so it's the same code path for live Google/Yelp reviews as
for the demo corpus. A theme requires support from several *independent* reviews
— that's the whole difference between review intelligence and quoting a review.
Phrases can't begin or end on an opinion word or filler, so dish labels come out
as `lamb chops`, not `best lamb chops around`.

Output: `food_quality`, `authenticity`, `local_love`, `value`, `service`,
`consistency`, `tourist_trap_risk`, `chain_probability`, `hype_vs_quality`,
`hidden_gem`, `reddit_sentiment`, `editorial` — plus themes and a summary.

---

## Architecture

```
app/                      Next.js 16 App Router
  page.tsx                Filters → reel → result (one state machine)
  admin/page.tsx          Engine dashboard
  api/spin|feedback|admin Route handlers
components/               SpinReel, ResultView, WhySheet, RestaurantArt
services/
  restaurants/            Source adapters + normalized schema + aggregate pipeline
  resolution/             Entity resolution (Jaro-Winkler + geo blocking)
  classification/         5-tier chain classifier
  intelligence/           Review analysis (heuristic + LLM)
  scoring/                Score, weights, bias safeguards
  recommendation/         Weighted roulette + taste graph
  db/                     Repository interface, SQLite + Postgres
supabase/migrations/      Canonical Postgres + PostGIS schema
data/seed/                London corpus + signal generator
```

**Storage** defaults to SQLite via `node:sqlite` — built into Node 24, so
there's nothing to install locally. For deployment, set `STORE_DRIVER=postgres`
and `DATABASE_URL`:

```bash
psql "$DATABASE_URL" -f supabase/migrations/0001_init.sql   # required
psql "$DATABASE_URL" -f supabase/migrations/0002_postgis.sql # optional
```

**PostGIS is optional.** The radius query runs on any Postgres via an indexed
bounding-box prefilter plus an exact haversine in SQL; if `0002_postgis.sql` has
been applied, the store detects the `geom` column at startup and switches to
`ST_DWithin` with a real spatial index. Requiring PostGIS outright would rule out
plain Postgres hosts for no functional gain — apply it once the corpus outgrows
a few thousand restaurants.

The Postgres store is tested against a real Postgres 18 engine (PGlite, in
process) rather than mocked — same migration, same SQL, same row mappers. The
tests deliberately run *without* PostGIS, since that is the more demanding path.

**Entity resolution** blocks on a coarse geo grid, then scores name similarity,
proximity, phone and domain. Distance does the heavy lifting: near-identical
names 30 m apart are one restaurant; 2 km apart they're two branches, and must
stay separate so the chain classifier can count them.

**Adding a city** means adding rows to `data/seed/neighbourhoods.ts` and a
subreddit list. Nothing in the engine is London-specific.

---

## Deploying

See [DEPLOY.md](DEPLOY.md). Short version: provision Postgres, set
`STORE_DRIVER=postgres` and `ADMIN_TOKEN`, deploy, then seed from your machine
with `npm run seed` — ingestion is far too slow to run inside a serverless
request, so a fresh deployment says so rather than hanging.

---

## Honest limitations

- **The corpus is demo data.** Restaurant names, neighbourhoods, cuisines, price
  bands, chain status and signature dishes are real. Ratings, review counts,
  velocities and Reddit mention counts are **generated** from documented
  reputation dials — internally coherent and good for exercising the engine, but
  they are not measurements. Every adapter response is stamped
  `provenance: 'mock'` and the UI says so. Add a key and that source goes live.
- **Restaurants are positioned approximately** within ~700 m of their
  neighbourhood centre, so walking distances are estimates. Occasionally a
  restaurant lands in an adjacent neighbourhood (Morito Exmouth Market reads as
  King's Cross rather than Angel).
- **Closures aren't tracked** without a live source. Restaurants close constantly.
- **Photography** is deterministic generated artwork. Real photos arrive
  automatically once a Google Places key is configured.
- **Calibration anchors are fitted to this corpus.** Live API data would shift
  the raw distribution and they'd need re-fitting — which is why they sit in one
  documented table.

---

## Tests

```bash
npm test     # 197 tests, ~6s
```

The engine's claims are assertions, not prose: the 4.6@8000 vs 4.8@180 case, the
chain penalty, neighbourhood normalisation, selection distribution over 4,000
seeded draws, serendipity rate, entity resolution merging across sources without
merging two branches, and a full pipeline test that ingests the corpus into a
real SQLite database and spins against it.

Writing them found genuine engine bugs, not typos:

- absent evidence read as *positive* evidence in the sleeper pool
- `McDonald's` never matching the chain registry — apostrophes normalised to spaces
- street-named branches (`Barrafina Dean Street`) never counted as branches
- queue detection matching only digits, so "waited nearly an hour" slipped through
- power-law weighting making the top scorer win essentially every spin
- the adventure slider having no effect on variety (pool width, not temperature,
  was the binding constraint)
- `rawScore` clamped to zero before storage, so a restaurant 18 points below zero
  looked identical to one at zero — which let McDonald's outrank Flat Iron once
  the chain penalty was waived
- the "allow chains" toggle being a guaranteed no-op, because chain exclusion was
  enforced *twice* (a hard gate plus a −30 penalty) and opting in only lifted one

### Known behaviour worth stating plainly

Allowing chains admits them to the candidate pool and stops double-penalising
them, but every chain in this corpus still scores below the quality floor once
its *earned* penalties (tourist-trap, "locals call it overrated") are counted. So
in practice you still get an independent. That is the app's opinion holding
rather than the toggle being broken — and if everything in range is genuinely
poor, the engine returns nothing rather than recommending it.
