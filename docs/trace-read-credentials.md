# Project-scoped trace metadata credentials

Use a dedicated trace read credential when a consumer needs to check an exact trace without receiving span bodies or gaining ingestion rights. A trace read credential uses the `otr_` prefix followed by 64 lowercase hex characters generated from 32 random bytes. Store the credential itself in the consumer's secret store.

In Observe, set `OBSERVE_TRACE_READ_GRANTS` to a JSON array with one record per credential. Each record contains `projectId` (the project's UUID) and `sha256` (the 64 lowercase hex digest of the complete credential, including its prefix). Remove an entry to revoke it. An absent, invalid or ambiguous grant denies access.

The credential is accepted only as a Bearer credential for `GET /api/traces/` with one exact `projectId` and one exact lowercase OpenTelemetry `traceId`. The query is restricted to that project and returns only the existence and count of matching spans. Existing project and instance keys continue using their established endpoints and response formats.
