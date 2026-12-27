-- migrate:up
-- Explicit operator recovery adds attempts to the existing reservation, never resets it.
ALTER TABLE app_private.ingredient_artwork_generation
 ADD COLUMN recovery_attempted_at timestamptz[] NOT NULL DEFAULT '{}',
 ADD CONSTRAINT ingredient_artwork_recovery_dates CHECK (
   array_position(recovery_attempted_at,NULL) IS NULL AND
   (cardinality(recovery_attempted_at)=0 OR
    (array_ndims(recovery_attempted_at)=1 AND array_lower(recovery_attempted_at,1)=1)));
GRANT SELECT (recovery_attempted_at) ON app_private.ingredient_artwork_generation
 TO peekaplate_artwork_scheduler;

CREATE FUNCTION app_private.retain_ingredient_artwork_recovery_attempts()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF cardinality(NEW.recovery_attempted_at)<cardinality(OLD.recovery_attempted_at)
    OR (cardinality(OLD.recovery_attempted_at)>0 AND
        NEW.recovery_attempted_at[1:cardinality(OLD.recovery_attempted_at)] IS DISTINCT FROM OLD.recovery_attempted_at)
 THEN RAISE EXCEPTION 'Artwork recovery attempt history is append-only'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ingredient_artwork_recovery_append_only
 BEFORE UPDATE OF recovery_attempted_at ON app_private.ingredient_artwork_generation
 FOR EACH ROW EXECUTE FUNCTION app_private.retain_ingredient_artwork_recovery_attempts();

CREATE OR REPLACE FUNCTION app_private.ingredient_artwork_attempts_today()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT (count(*) FILTER (WHERE created_at >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
  + count(*) FILTER (WHERE fallback_claimed_at >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
  + COALESCE(sum((SELECT count(*) FROM unnest(recovery_attempted_at) AS attempted_at
     WHERE attempted_at >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')),0))::integer
 FROM app_private.ingredient_artwork_generation
$$;
-- migrate:down
DO $$ BEGIN RAISE EXCEPTION 'Forward-only migration: retain artwork attempt accounting'; END $$;
