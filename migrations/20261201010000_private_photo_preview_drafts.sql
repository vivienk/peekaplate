-- migrate:up
ALTER TABLE app_private.dish_drafts ADD COLUMN preview_only boolean NOT NULL DEFAULT false;
ALTER TABLE app_private.dish_drafts DROP CONSTRAINT dish_drafts_draft_version_check;
ALTER TABLE app_private.dish_drafts ADD CONSTRAINT dish_drafts_draft_version_check
  CHECK ((preview_only AND origin='manual' AND draft_version=0 AND review_status='pending'
    AND published_dish_id IS NULL) OR (NOT preview_only AND draft_version>0));

-- migrate:down
-- Preserve staged data on rollback, but keep unfinished staging identities out of the menu.
UPDATE app_private.dish_drafts SET draft_version=1, removed_at=now(), preview_only=false WHERE preview_only;
ALTER TABLE app_private.dish_drafts DROP CONSTRAINT dish_drafts_draft_version_check;
ALTER TABLE app_private.dish_drafts DROP COLUMN preview_only;
ALTER TABLE app_private.dish_drafts ADD CONSTRAINT dish_drafts_draft_version_check CHECK (draft_version>0);
