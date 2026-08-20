-- Restaurant Roulette — canonical schema (Postgres + PostGIS)
--
-- This is the source-of-truth schema. The bundled SQLite store mirrors it
-- (see services/db/sqlite.ts) so the app runs with zero setup; switch to this
-- one by running the migration and setting STORE_DRIVER=postgres.

-- PostGIS is deliberately NOT required here.
--
-- Distance filtering works on any Postgres via a bounding-box prefilter plus a
-- SQL haversine (see services/db/postgres.ts). PostGIS makes that faster with a
-- real spatial index, but requiring it would rule out plain Postgres hosts for
-- no functional gain. Apply 0002_postgis.sql to opt in.
create extension if not exists pg_trgm;      -- fuzzy name matching for entity resolution

-- ---------------------------------------------------------------------------
-- Geography
-- ---------------------------------------------------------------------------

create table neighbourhoods (
  id            text primary key,
  name          text not null,
  city          text not null default 'London',
  lat           double precision not null,
  lng           double precision not null,
  -- Rough extent. Assignment picks the smallest area containing a point, which
  -- is what makes dense central London work (Chinatown sits inside Soho).
  radius_meters double precision not null default 700,
  -- Tourist-density weight 0-1. Feeds the tourist-trap safeguard: high review
  -- volume in Covent Garden means much less than the same volume in Peckham.
  tourist_index double precision not null default 0,
  aliases       text[] not null default '{}'
);

-- ---------------------------------------------------------------------------
-- Canonical restaurant entity
-- ---------------------------------------------------------------------------

create table restaurants (
  id                text primary key,
  name              text not null,
  -- Lowercased, punctuation- and suffix-stripped. Blocking key for dedupe.
  normalized_name   text not null,
  lat               double precision not null,
  lng               double precision not null,
  address           text,
  phone             text,
  website           text,
  google_place_id   text unique,
  neighbourhood_id  text references neighbourhoods(id),
  cuisines          text[] not null default '{}',
  price_level       smallint not null check (price_level between 1 and 4),
  vibes             text[] not null default '{}',
  chain_tier        text not null default 'independent'
                      check (chain_tier in ('independent','small_local_group',
                             'regional_chain','national_chain','global_chain')),
  chain_probability double precision not null default 0,
  opened_at         date,
  photo_url         text,
  menu_url          text,
  opening_hours     jsonb,
  provenance        text not null default 'mock' check (provenance in ('live','mock')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- Bounding-box prefilter index; the exact distance is computed in SQL.
create index restaurants_bbox_idx on restaurants (lat, lng);
create index restaurants_name_trgm_idx on restaurants using gin (normalized_name gin_trgm_ops);
create index restaurants_cuisines_idx on restaurants using gin (cuisines);
create index restaurants_chain_tier_idx on restaurants (chain_tier);

-- ---------------------------------------------------------------------------
-- Raw per-source payloads
--
-- Kept verbatim so every derived number is traceable back to its origin, and
-- so the admin dashboard can show what each platform actually returned.
-- ---------------------------------------------------------------------------

create table restaurant_sources (
  id             bigserial primary key,
  restaurant_id  text not null references restaurants(id) on delete cascade,
  source         text not null check (source in ('google','yelp','reddit','editorial')),
  source_id      text not null,
  provenance     text not null check (provenance in ('live','mock')),
  signals        jsonb not null,
  raw            jsonb,
  fetched_at     timestamptz not null default now(),
  unique (restaurant_id, source)
);

create index restaurant_sources_lookup_idx on restaurant_sources (source, source_id);

-- ---------------------------------------------------------------------------
-- Review intelligence (LLM or heuristic analyzer output)
-- ---------------------------------------------------------------------------

create table restaurant_intelligence (
  restaurant_id          text primary key references restaurants(id) on delete cascade,
  food_quality_score     double precision not null,
  authenticity_score     double precision not null,
  local_love_score       double precision not null,
  value_score            double precision not null,
  service_score          double precision not null,
  consistency_score      double precision not null,
  tourist_trap_risk      double precision not null,
  chain_probability      double precision not null,
  hype_vs_quality_score  double precision not null,
  hidden_gem_score       double precision not null,
  reddit_sentiment_score double precision not null,
  editorial_score        double precision not null,
  positive_themes        jsonb not null default '[]',
  negative_themes        jsonb not null default '[]',
  summary                text not null default '',
  analyzer               text not null check (analyzer in ('llm','heuristic')),
  computed_at            timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Scores
--
-- `components` and `penalties` are stored rather than just the total, so the
-- admin dashboard can decompose "most influential signals" from real numbers
-- instead of guessing, and so a weights change is auditable after the fact.
-- ---------------------------------------------------------------------------

create table restaurant_scores (
  restaurant_id    text not null references restaurants(id) on delete cascade,
  weights_version  text not null,
  roulette_score   double precision not null,
  base_score       double precision not null,
  -- Unclamped: legitimately negative for heavily-penalised restaurants.
  raw_score        double precision not null default 0,
  -- Share of the weight model that had evidence behind it. 1 = every component
  -- scoreable; lower means components were dropped for want of a configured
  -- source and the remaining weights renormalised.
  evidence_coverage double precision not null default 1,
  components       jsonb not null,
  penalties        jsonb not null,
  computed_at      timestamptz not null default now(),
  primary key (restaurant_id, weights_version)
);

create index restaurant_scores_rank_idx on restaurant_scores (weights_version, roulette_score desc);

-- ---------------------------------------------------------------------------
-- Users, feedback, taste graph
-- ---------------------------------------------------------------------------

create table users (
  id          text primary key,          -- anonymous device id
  created_at  timestamptz not null default now()
);

create table feedback (
  id             bigserial primary key,
  user_id        text not null references users(id) on delete cascade,
  restaurant_id  text not null references restaurants(id) on delete cascade,
  -- Pre-visit reactions and post-visit verdicts share one table; `phase` splits
  -- them because a post-visit verdict is far stronger evidence.
  phase          text not null check (phase in ('reaction','visit')),
  action         text not null check (action in
                   ('love','like','dislike','never','amazing','good','average','terrible')),
  created_at     timestamptz not null default now()
);

create index feedback_user_idx on feedback (user_id, created_at desc);

create table taste_graph (
  user_id     text primary key references users(id) on delete cascade,
  graph       jsonb not null,
  updated_at  timestamptz not null default now()
);

-- Every spin is logged: the filters, the pool it drew from, and what won.
-- This is the training set for learned weights later.
create table spins (
  id                  bigserial primary key,
  user_id             text not null references users(id) on delete cascade,
  mode                text not null check (mode in ('roulette','surprise')),
  filters             jsonb not null,
  origin_lat          double precision not null,
  origin_lng          double precision not null,
  candidate_count     integer not null,
  pool_threshold      double precision not null,
  selected_restaurant text references restaurants(id) on delete set null,
  selection_reason    text not null,
  created_at          timestamptz not null default now()
);

create index spins_user_idx on spins (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Manual corrections
--
-- Entity resolution and chain classification will both get things wrong.
-- An override here always beats the computed value.
-- ---------------------------------------------------------------------------

create table admin_overrides (
  id             bigserial primary key,
  restaurant_id  text not null references restaurants(id) on delete cascade,
  field          text not null,
  value          jsonb not null,
  note           text,
  created_at     timestamptz not null default now(),
  unique (restaurant_id, field)
);
