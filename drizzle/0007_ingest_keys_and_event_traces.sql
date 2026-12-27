ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "ingest_key" text;
CREATE UNIQUE INDEX IF NOT EXISTS "projects_ingest_key_idx" ON "projects" ("ingest_key");
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "trace_id" text;
UPDATE "events" SET "trace_id" = lower("context"->'contexts'->'trace'->>'trace_id')
  WHERE "trace_id" IS NULL AND "context"->'contexts'->'trace'->>'trace_id' ~* '^[0-9a-f]{32}$';
CREATE INDEX IF NOT EXISTS "events_project_trace_idx" ON "events" ("project_id", "trace_id") WHERE "trace_id" IS NOT NULL;
