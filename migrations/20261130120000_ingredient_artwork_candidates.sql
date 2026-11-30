-- migrate:up
-- Automatic ingredient icon candidates (docs/ingredient-icon-pipeline.md, "Automatic generation").
-- A scheduled job generates icons for labels that have none, stores each as a private candidate,
-- and the restaurant owner approves it through the existing review command. A candidate approves
-- nothing, is never served publicly and never changes a recipe, allergen or menu.

-- Owner-typed dishes record placeholders too; they have a draft, not an OCR job.
ALTER TABLE app_private.ingredient_artwork_placeholder ALTER COLUMN first_job_id DROP NOT NULL;
ALTER TABLE app_private.ingredient_artwork_placeholder ADD COLUMN first_draft_id uuid;
ALTER TABLE app_private.ingredient_artwork_placeholder
  ADD CONSTRAINT ingredient_artwork_placeholder_source
  CHECK (first_job_id IS NOT NULL OR first_draft_id IS NOT NULL);

-- Extend #305's durable reservations; do not introduce a second candidate ledger.
ALTER TABLE app_private.ingredient_artwork_generation ALTER COLUMN job_id DROP NOT NULL;

-- Venues with new labels to look at. It holds venue ids only: no labels, images or people.
CREATE TABLE app_private.ingredient_artwork_queue (
  tenant_id uuid PRIMARY KEY REFERENCES app_private.venues(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app_private.ingredient_artwork_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.ingredient_artwork_queue FORCE ROW LEVEL SECURITY;
CREATE POLICY ingredient_artwork_queue_tenant_scope ON app_private.ingredient_artwork_queue
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON app_private.ingredient_artwork_queue TO peekaplate_runtime;
GRANT UPDATE (requested_at) ON app_private.ingredient_artwork_queue TO peekaplate_runtime;

-- Existing extracted placeholders also enter the background queue at rollout.
INSERT INTO app_private.ingredient_artwork_queue (tenant_id)
SELECT DISTINCT tenant_id FROM app_private.ingredient_artwork_placeholder;

-- The scheduled job has no signed-in actor. It may list queued venue ids and count today's
-- reservations (for the spend cap) through these two functions only, owned by a role that cannot
-- bypass RLS and sees nothing else. Every other read and write runs per tenant as usual.
CREATE ROLE peekaplate_artwork_scheduler NOLOGIN NOINHERIT
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT peekaplate_artwork_scheduler TO CURRENT_USER;
GRANT USAGE ON SCHEMA app_private TO peekaplate_artwork_scheduler;
GRANT SELECT (tenant_id, requested_at) ON app_private.ingredient_artwork_queue TO peekaplate_artwork_scheduler;
GRANT SELECT (created_at) ON app_private.ingredient_artwork_generation TO peekaplate_artwork_scheduler;
CREATE POLICY ingredient_artwork_queue_scheduler ON app_private.ingredient_artwork_queue
  FOR SELECT TO peekaplate_artwork_scheduler USING (true);
CREATE POLICY ingredient_artwork_generation_scheduler ON app_private.ingredient_artwork_generation
  FOR SELECT TO peekaplate_artwork_scheduler USING (true);

CREATE FUNCTION app_private.ingredient_artwork_queued_venues(p_limit integer)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT tenant_id FROM app_private.ingredient_artwork_queue
   ORDER BY requested_at, tenant_id
   LIMIT least(greatest(coalesce(p_limit, 0), 0), 50)
$$;
CREATE FUNCTION app_private.ingredient_artwork_attempts_today()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT count(*)::integer FROM app_private.ingredient_artwork_generation
   WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
$$;
REVOKE ALL ON FUNCTION app_private.ingredient_artwork_queued_venues(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.ingredient_artwork_attempts_today() FROM PUBLIC;
GRANT CREATE ON SCHEMA app_private TO peekaplate_artwork_scheduler;
ALTER FUNCTION app_private.ingredient_artwork_queued_venues(integer) OWNER TO peekaplate_artwork_scheduler;
ALTER FUNCTION app_private.ingredient_artwork_attempts_today() OWNER TO peekaplate_artwork_scheduler;
REVOKE CREATE ON SCHEMA app_private FROM peekaplate_artwork_scheduler;
GRANT EXECUTE ON FUNCTION app_private.ingredient_artwork_queued_venues(integer) TO peekaplate_runtime;
GRANT EXECUTE ON FUNCTION app_private.ingredient_artwork_attempts_today() TO peekaplate_runtime;

-- migrate:down
-- Scheduled reservations may have no OCR job; rollback must not discard paid-call evidence.
DO $$ BEGIN RAISE EXCEPTION 'Forward-only migration: retain durable generation reservations'; END $$;
