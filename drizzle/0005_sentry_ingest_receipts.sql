CREATE TABLE IF NOT EXISTS "sentry_ingest_receipts" (
  "project_id" uuid NOT NULL REFERENCES "projects" ("id") ON DELETE CASCADE,
  "event_id" varchar(32) NOT NULL,
  "payload_sha256" varchar(64) NOT NULL,
  PRIMARY KEY ("project_id", "event_id")
);
