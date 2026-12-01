-- migrate:up
ALTER TABLE app_private.ingredient_artwork_generation
  ADD COLUMN fallback_eligible boolean NOT NULL DEFAULT false,
  ADD COLUMN fallback_claimed_at timestamptz;

GRANT SELECT (fallback_claimed_at) ON app_private.ingredient_artwork_generation
  TO peekaplate_artwork_scheduler;

CREATE OR REPLACE FUNCTION app_private.ingredient_artwork_attempts_today()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT (
    count(*) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') +
    count(*) FILTER (WHERE fallback_claimed_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
  )::integer FROM app_private.ingredient_artwork_generation
$$;

-- migrate:down
DO $$ BEGIN RAISE EXCEPTION 'Forward-only migration: retain durable fallback reservations'; END $$;
