-- Optional: PostGIS spatial acceleration.
--
-- The app works without this. Applying it adds a real geography column and a
-- GiST index, and services/db/postgres.ts detects the column at startup and
-- switches from the bounding-box + haversine query to ST_DWithin.
--
-- Worth applying on Supabase or Neon (both ship PostGIS) once the corpus grows
-- past a few thousand restaurants. Skip it on a plain Postgres host.

create extension if not exists postgis;

alter table restaurants
  add column if not exists geom geography(point, 4326)
  generated always as (st_setsrid(st_makepoint(lng, lat), 4326)::geography) stored;

create index if not exists restaurants_geom_idx on restaurants using gist (geom);

alter table neighbourhoods
  add column if not exists geom geography(point, 4326)
  generated always as (st_setsrid(st_makepoint(lng, lat), 4326)::geography) stored;

create index if not exists neighbourhoods_geom_idx on neighbourhoods using gist (geom);
