# Deploying to Vercel

Live at **https://flavr-london.vercel.app** (Vercel project `flavr`).

Two things depend on this deployment beyond the website itself:

- **The iOS app** calls `/api/spin` and `/api/feedback` from
  `capacitor://localhost`, so those two routes send CORS headers — see
  `next.config.ts`. They are scoped to those routes on purpose: `/api/admin`
  has unauthenticated write paths behind it and stays same-origin only, and
  denies by default in a production build.
- **The privacy policy and support page** at `/privacy` and `/support` are the
  URLs given to App Store Connect, so they have to stay publicly reachable.

There are two ways to run this in production, and the right one depends on
whether you need writes to survive.

| | **Snapshot (no database)** | **Postgres** |
|---|---|---|
| Setup | none — it is the default on Vercel | provision a database, seed it |
| Corpus | `data/snapshot.json`, committed | live tables |
| Feedback / taste graph / spins | **lost when the instance recycles** | persisted |
| Live API ingestion | no — regenerate the snapshot locally | yes |
| Cold start | ~20 ms | connection + query |

Start on the snapshot to get a URL today. Move to Postgres when you wire up
real Google / Yelp / Reddit data, or the moment you care about feedback.

---

## Option A — snapshot, no database

Nothing to configure. With no `DATABASE_URL` set, a Vercel deployment selects
the in-memory store and hydrates it from the committed snapshot.

```bash
npx vercel deploy --temporary   # anonymous, claimable, expires in 60 min
npx vercel --prod               # once logged in
```

Regenerate the corpus after changing seed data, scoring weights, or adapters:

```bash
npm run snapshot   # writes data/snapshot.json — commit it, then redeploy
```

Preview that exact configuration locally with `npm run dev:memory`.

**The tradeoff, stated plainly:** writes live in one instance's memory. Two
visitors can land on two instances and not share state, and everything resets
when an instance recycles. Fine for a demo or a link you are showing people;
not fine for anything that needs to remember a user.

---

## Option B — Postgres

### 1. A database

Vercel's filesystem is read-only and ephemeral, so the SQLite default cannot be
used in production. Any Postgres works.

**Vercel Postgres / Neon** (simplest — Neon ships PostGIS):

Vercel dashboard → Storage → Create Database → Postgres. It sets `DATABASE_URL`
on the project automatically.

Then apply the schema from your machine:

```bash
psql "$DATABASE_URL" -f supabase/migrations/0001_init.sql   # required
psql "$DATABASE_URL" -f supabase/migrations/0002_postgis.sql # optional, see below
```

**PostGIS is optional.** Without it the radius query uses an indexed
bounding-box prefilter plus an exact haversine in SQL — correct, and fine to a
few thousand restaurants. Apply `0002_postgis.sql` if your host has PostGIS
(Neon and Supabase do) and the corpus grows beyond that; the store detects the
column at startup and switches to `ST_DWithin` on its own.

---

### 2. Environment variables

In Vercel → Settings → Environment Variables. The first two are required.

| Variable | Value | Notes |
|---|---|---|
| `STORE_DRIVER` | `postgres` | **Required.** Without it the app tries SQLite and fails on Vercel's read-only filesystem |
| `DATABASE_URL` | your connection string | Set automatically by Vercel Postgres |
| `ADMIN_TOKEN` | a long random string | **Set this.** `/admin` exposes every score and the manual-override controls, and is open when unset |
| `GOOGLE_PLACES_API_KEY` | your key | Omit to run on the demo corpus |
| `YELP_API_KEY` | your key | Optional |
| `REDDIT_CLIENT_ID` / `REDDIT_CLIENT_SECRET` / `REDDIT_USER_AGENT` | your app | Optional |
| `ANTHROPIC_API_KEY` | your key | Optional — swaps the heuristic analyzer for Haiku |
| `INGEST_REQUEST_BUDGET` | e.g. `350` | Hard ceiling on priced API calls per ingest |
| `INGEST_ENRICH_LIMIT` | e.g. `150` | How many restaurants get the expensive detail call |

Generate an admin token with:

```bash
openssl rand -hex 32
```

---

### 3. Deploy

```bash
npx vercel          # preview
npx vercel --prod   # production
```

Or connect the repo in the Vercel dashboard and push.

---

### 4. Seed the corpus

**This is the step people miss.** A fresh deployment has an empty database, and
the app will tell you so rather than trying to fill it mid-request — a full
ingest is minutes of work against a function timeout measured in seconds.

Run it from your machine, pointed at production:

```bash
STORE_DRIVER=postgres DATABASE_URL="postgres://..." npm run seed
```

Useful variants:

```bash
npm run seed -- --area soho                    # one neighbourhood
npm run seed -- --area dalston --radius 3000
npm run seed -- --budget 100 --enrich 40       # tight cost ceiling
```

The seed reports what it discovered, enriched, scored, and how many priced calls
it spent. If the budget runs out it says so — re-run to continue, since cached
calls are free for a week.

Verify:

```bash
curl -s https://your-app.vercel.app/api/spin \
  -H 'Content-Type: application/json' \
  -d '{"userId":"smoke","location":"Soho","radiusMeters":2000,"filters":{}}' \
  | head -c 300
```

---

## Gotchas

**Connection limits.** Serverless opens a connection per instance. The pool is
capped at 5 (`PGPOOL_MAX`) with a 10s idle timeout. On a small Postgres plan
under load, use the pooled connection string your provider offers — for Neon
that is the `-pooler` host.

**The HTTP cache is per-instance in production.** It falls back to `/tmp`, which
is ephemeral and not shared between functions. Re-ingests are only free locally.
That is fine because ingestion happens from your machine anyway.

**Re-ingesting after a key change.** Scores are cached per restaurant. Add a key,
then re-run `npm run seed` — nothing changes until you do.

**`/admin` is a real admin surface.** It exposes raw source payloads and lets you
rewrite chain classifications. Set `ADMIN_TOKEN` and pass it as `?token=…` or an
`x-admin-token` header.

**Region.** Put the functions in the same region as the database (Vercel →
Settings → Functions). A London app on a US-East database pays the round trip on
every spin.
