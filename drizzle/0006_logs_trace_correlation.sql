ALTER TABLE "logs" ADD COLUMN IF NOT EXISTS "trace_id" text;
ALTER TABLE "logs" ADD COLUMN IF NOT EXISTS "span_id" text;
-- A failed concurrent index build leaves an invalid index with this name.
-- Only this migration creates it, so an interrupted run can rebuild it.
DROP INDEX CONCURRENTLY IF EXISTS "logs_project_trace_timestamp_idx";
CREATE INDEX CONCURRENTLY IF NOT EXISTS "logs_project_trace_timestamp_idx"
  ON "logs" ("project_id", "trace_id", "timestamp" DESC) WHERE "trace_id" IS NOT NULL;
