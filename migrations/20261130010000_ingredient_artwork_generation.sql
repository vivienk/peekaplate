-- migrate:up
-- Durable at-most-once provider reservations. A lost response is never an automatic paid retry.
CREATE TABLE app_private.ingredient_artwork_generation (
 tenant_id uuid NOT NULL REFERENCES app_private.venues(id),
 label text NOT NULL,
 id uuid NOT NULL UNIQUE,
 job_id uuid NOT NULL,
 status text NOT NULL CHECK (status IN ('generating','needs_review','failed','rejected')),
 expected_version integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (tenant_id, job_id) REFERENCES app_private.menu_ingestion_jobs(tenant_id, id),
 PRIMARY KEY (tenant_id, label)
);
ALTER TABLE app_private.ingredient_artwork_generation ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.ingredient_artwork_generation FORCE ROW LEVEL SECURITY;
CREATE POLICY ingredient_artwork_generation_tenant ON app_private.ingredient_artwork_generation
 USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
 WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON app_private.ingredient_artwork_generation TO peekaplate_runtime;
-- migrate:down
DROP TABLE app_private.ingredient_artwork_generation;
