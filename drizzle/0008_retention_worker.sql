-- A single durable checkpoint allows short-lived processes to share the daily schedule.
CREATE TABLE IF NOT EXISTS retention_worker (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_success_at timestamptz,
  needs_retry boolean NOT NULL DEFAULT true
);
