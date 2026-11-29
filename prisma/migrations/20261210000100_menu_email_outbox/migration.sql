-- Existing registration/complaint rows keep their source and delivery identity.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE "foodprint"."email_outbox"
  ADD COLUMN "menu_event_key" VARCHAR(255),
  DROP CONSTRAINT "email_outbox_source_check",
  ADD CONSTRAINT "email_outbox_source_check"
    CHECK (num_nonnulls("registration_id", "complaint_id", "menu_event_key") = 1);

CREATE UNIQUE INDEX "uq_email_outbox_menu_event"
  ON "foodprint"."email_outbox" ("menu_event_key");

COMMIT;
