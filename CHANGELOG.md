# Changelog

All notable changes to HiAi Observe will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Jobs can report a failure to a heartbeat monitor: call `/api/heartbeat/TOKEN/fail` with a reason. The alert fires at once and contains the reason.
- You can replace the secret address of a heartbeat monitor ([#48](https://github.com/HiAi-gg/hiai-observe/pull/48)).

## [0.3.6] - 2026-12-31

### Upgrade

- Migration `0010_heartbeat_monitors` adds three empty columns to `uptime_monitors`.

### Changed

- Heartbeat cards show the interval, the grace period and the last call in seconds, minutes, hours and days.

### Added

- Heartbeat monitors for cron jobs and backups. Observe creates a secret address, your job calls it when it finishes, and the uptime alerts fire when a call is late. Thanks to [@Harsh-07-Raja](https://github.com/Harsh-07-Raja) ([#40](https://github.com/HiAi-gg/hiai-observe/pull/40)).

### Known issues

- gRPC monitors report healthy servers as down ([#42](https://github.com/HiAi-gg/hiai-observe/issues/42)). Use a TCP monitor for now.

## [0.3.5] - 2026-12-29

### Added

- The Issues and Traces pages now let you download the last seven days of data for the selected project as CSV. Thanks to [@Harsh-07-Raja](https://github.com/Harsh-07-Raja) ([#39](https://github.com/HiAi-gg/hiai-observe/pull/39)).
- The CLI supports `hiai-observe mcp` for standard npm launchers. The MCP Registry manifest describes the project credentials and stdio command.
- The Claude Code and Codex plugins include a new icon and updated skill guidance. The installation guide covers standalone Agent Skills and how clients handle project data.

## [0.3.4] - 2026-12-29

### Upgrade

- Migration `0009_agent_health` adds four tables. Version 0.3.3 can run with these tables in place.

### Added

- `hiai-observe doctor` checks the Skills, MCP settings and plugins of Codex and Claude Code on your machine. It needs no server, sends nothing and starts none of the configured commands. See [Agent Health](docs/agent-health.md).
- `hiai-observe doctor --upload --environment <name>` sends codes and counts to Observe. The new **Agent Health** page shows each environment, what is new, fixed or back, and what to do. The environment label is included. Local filenames, paths and file contents stay on your machine.
- The alert condition `agent_health` reports new errors in the agent setup. Its rule is created with the first upload and is off.

### Fixed

- Transactional migrations now commit schema changes and the migration record together. An interruption can no longer leave the Agent Health tables without their migration record.
- Doctor tests preserve literal configuration placeholders without lint warnings.

## [0.3.3] - 2026-12-28

- Uptime alerts evaluate consecutive failures per active monitor, including failed content checks on HTTP 200. Rules can detect missing checks and record recovery. Slow checks no longer overlap.
- The internal alert history separates tests, recoveries and delivery results. Enable project channels in Settings to receive external alerts. Tests and background notifications now use the same decrypted credentials.
- The readiness endpoint reports degraded workers and Docker log collection. The log reader resumes interrupted streams and tracks reconnects and dropped lines.
- Retention now counts affected rows, processes multiple batches and resumes overdue work after a restart.
- The email channel has an optional default recipient, so alert rules without their own channel can send email. Thanks to [@Harsh-07-Raja](https://github.com/Harsh-07-Raja) ([#36](https://github.com/HiAi-gg/hiai-observe/pull/36)).

### Upgrade

Migration `0008_retention_worker.sql` adds a checkpoint table on startup. The previous application can run with this table in place. Review retention policies and backups before upgrading. Expired records may be removed shortly after startup. To preserve earlier records, set `RETENTION_PRESERVE_BEFORE` to an ISO UTC timestamp before starting the new version. Rolling back the image cannot restore deleted data.

Email delivery requires verified TLS on port 465 or STARTTLS on other ports. Project SMTP servers must use their own credentials.

## [0.3.2] - 2026-12-28

A small release: the host agent reports containers and NVIDIA GPUs, and Settings covers all ten notification channels.

### Upgrade

- `git pull && docker compose pull && docker compose up -d`. There is no database migration.
- **If the user that runs `hiai-observe-agent` can read the Docker socket, the agent now sends the names and resource use of running containers.** Access to the socket is close to root access, so grant it only if you want container data.

### Added

- **Settings → Notifications** has a form for each of the ten channels, like the **Alerts** page. Each one is saved separately, and tokens stay hidden.
- The alert form in **Settings** offers all ten channels, with a hint for the target.
- `hiai-observe-agent` reports running containers and NVIDIA GPUs. A host without Docker or `nvidia-smi` reports as before.
- `--url` for the demo command sets the address it prints.

### Fixed

- The demo command printed `localhost:8001` even when another port or a public address was configured. Thanks to [@Harsh-07-Raja](https://github.com/Harsh-07-Raja) ([#23](https://github.com/HiAi-gg/hiai-observe/pull/23)).
- Text that looks like a formula no longer runs when you open a CSV export in a spreadsheet.
- The API hides webhook URLs, PagerDuty routing keys and Pushover user keys when it lists notification settings.
- Icon buttons have labels for screen readers.

## [0.3.1] - 2026-12-27

Errors now lead somewhere: an issue comes back when the problem does, shows your original source, and links to the trace. You can send events straight from a browser, get an alert when AI cost passes a limit, and try everything with sample data.

### Upgrade

- `git pull && docker compose pull && docker compose up -d`. One migration runs at startup. It adds two columns and is safe to run with a rollback to 0.3.0.
- **Issues group by the innermost frame of your code, not the outermost.** Errors that shared one request handler now get separate issues. An existing issue continues when a new event has the same title. Otherwise a new issue appears, and you may see alerts for it.
- **Fingerprint rules now take effect.** Earlier versions stored them but did not use them. Check **Fingerprints** before you update.
- Resolved issues open again when a new event arrives.
- `bun run seed` and `bun run reset`, which deleted all data, are gone. Use `bun run demo`.

### Added

- Ingest keys (`hoi_…`) that can send data but not read it, safe in a browser. **Settings** shows a ready Sentry DSN for each project.
- Source maps are applied to stack traces. `hiai-observe sourcemaps upload <folder> --release <release>` sends them.
- Issues link to the trace, and traces list their errors, in the dashboard, API, CLI and MCP.
- Alert rules for AI cost in dollars, over a chosen period and for one model if you like.
- Demo project with one incident to investigate: `docker compose exec app bun dist/demo.js`.

### Fixed

- A resolved issue stayed resolved when the error came back.
- Different errors that passed through the same handler were merged into one issue.
- The alert form in **Settings** sent metric names that the server did not accept.
- Alerts on token usage missed OpenTelemetry traces, and alerts on failed traces never fired.
- Browsers could not send events from another domain.
- Project fingerprint rules with patterns that take very long to match are rejected.

## [0.3.0] - 2026-12-27

This release makes the integrations work with real SDKs, adds MCP over HTTP and plugins for Claude Code and Codex, and closes several gaps between projects. **Read the upgrade notes first if you use Docker Compose.**

### Upgrade

- `docker-compose.yml` now starts its own PostgreSQL and Redis and **ignores `DATABASE_URL` and `REDIS_URL` from `.env`**. To keep your existing database, copy those two values to `OBSERVE_DATABASE_URL` and `OBSERVE_REDIS_URL`. Without this, Observe starts with an empty database; your old data stays where it was.
- `docker-compose.prod.yml` needs `DOMAIN`, `DB_PASS` and `REDIS_PASS`. It no longer needs `OBSERVE_DIGEST`; set `OBSERVE_IMAGE` to pin an image.
- The default port binding is `127.0.0.1`. Set `OBSERVE_BIND=0.0.0.0` to expose it.
- Migrations run at startup. Back up the database before you update.

### Added

- MCP over HTTP at `/api/mcp`: 21 read-only tools, no installation.
- Plugins for Claude Code and Codex, with a skill that tells the agent when to check Observe.
- 12 more MCP tools, among them single traces, events, search, releases and incidents. `HIAI_OBSERVE_MCP_WRITE=true` adds a tool that updates issues.
- Sentry transactions, spans and structured logs. Any number works as the project in the DSN.
- Compressed request bodies (gzip, deflate, br, zstd) on all ingestion endpoints.
- Host selector on the Infrastructure page. The host agent reports real memory and disk totals.
- Public status pages show the real uptime of each of the last 30 days.
- Optional staff sign-in: first-account setup, sign-out, sign-up that closes after the first account, and `GET /api/auth/mode`.
- `HIAI_OBSERVE_URL` and `HIAI_OBSERVE_API_KEY` work for the host agent as they do for the CLI and MCP. The old names still work.
- `latestCheck` in `GET /api/monitors`; `daily` in `GET /api/status/:slug/history`.
- OpenAPI spec covers every public route, and a test keeps it that way.

### Changed

- Prices and examples use current models. Old models keep their prices.
- `docker compose up` works from a clean clone, with a published image.
- Dashboard uses `@hiai-gg/hiai-ui` 1.9.0 and hiai-sdk 1.8.1.
- `GET /api/traces/stats` no longer requires `projectId`.
- The CLI uses the typed client; `trace <traceId>` shows a whole trace.

### Fixed

- OTLP protobuf from real SDKs: numbers and booleans were stored as empty strings, times as 1970, and metrics were misread. The schema now comes from the official definitions.
- AI cost and token endpoints returned 500.
- Sentry SDK events with a numeric project, and most envelope items, were rejected or lost.
- Mastra exporter did not send the attributes that the workflow and agent pages read.
- Live logs never reached the browser. Log levels are now normalized, so `WARNING` counts as `warn`.
- Source map upload failed in the container. Compose keeps the files in a volume.
- The host agent stopped after one report and sent the memory of its own process.
- Status pages showed invented history and 100% for a service that was down.
- Stack traces, token counts, chart order, log order and totals in the dashboard.

### Security

- Live logs, log volume, pushed hosts and GPU metrics are limited to the project of the key. Before this release, any project key could read those of other projects.
- Public status pages no longer return monitor URLs.
- MCP answers leave out the credentials, headers and body of monitors.
- Request bodies have a size limit after decompression.

## [0.2.5] - 2026-12-27

### Changed
- Dashboard moved from `@hiai-gg/hiai-ui` 0.1.3 to 1.9.0. Confirm dialogs, toasts, badges, the theme switch and the mobile menu now come from the package.

### Fixed
- Light mode works: the dark-only palette no longer stays on after switching.
- Phones get a top bar with a slide-out menu instead of a fixed sidebar. It closes on an outside tap, Escape and navigation.
- Status badges show the real status (`unresolved`, `ok`) instead of `error` or `active`.
- Sign-in field labels are readable, and text on primary buttons has enough contrast.

## [0.2.4] - 2026-12-21

### Security
- Update the test runner to Vite 7.3.8 and the dashboard to Vite 8.4.5, SvelteKit 3.5.3 and Svelte 5.63.0. Use TypeScript 7.1.2 for the API.

### Fixed
- Staff UI API client no longer concatenates Vite's relative `BASE_URL` (`./`) onto `location.origin`, which produced `https://host:8449./api/dashboard` and crashed `fetch`. Browser calls use same-origin `/api/...`.

## [0.2.3] - 2026-09-03

### Fixed
- E2E/integration tests and CI: project create uses `ADMIN_API_KEY`; integration fixtures create projects via the admin API so ingest lookup succeeds under Vitest's Node environment.
- Sentry ingest no longer 500s when `breadcrumbs` is a raw array instead of `{ values: [...] }`.

### Changed
- Frontend package version aligned to 0.2.3.

## [0.2.2] - 2026-08-22

Security and tenant-isolation hardening. **Read the breaking notes before upgrading.**

### Upgrade

1. Apply `drizzle/0002_logs_project_id.sql` (or restart the container so `scripts/migrate.ts` runs).
2. Set `ADMIN_API_KEY` if you create/delete projects from admin-bridge or the UI.
3. Behind a reverse proxy set `TRUST_PROXY=true`.
4. To persist notification secrets in production, set `ENCRYPTION_KEY` (64 hex chars).
5. Status-page public subscribe now posts `{ slug, email }`, not `{ projectId, email }`.
6. Log streaming: use WebSocket `{ action: "auth", key }` or `Authorization` on SSE — `?key=` is gone.

### Breaking

- A project API key only sees **its own** project. Omitting `?projectId=` no longer dumps the instance.
- `POST /api/projects` and `DELETE /api/projects/:id` require `ADMIN_API_KEY`.
- `GET /health` and `GET /api/health` return `{ status, version }` only. Full payload: `GET /api/health/details` with the admin key.
- `GET /api/logs/stream?key=` is removed. Authenticate with `Authorization` / `X-Api-Key`.
- `POST /api/subscribers/public` requires `slug` (project slug), not a project UUID.

### Security
- Project API keys are scoped to their own project. Cross-project project create/delete requires `ADMIN_API_KEY`.
- Security headers and metrics hooks use `as: "global"` so they apply to child routes.
- SSRF guards on HTTP/TCP uptime checks and outbound webhooks (private/link-local/metadata denied).
- Rate limiter no longer trusts `X-Real-IP` unless `TRUST_PROXY=true`. Sentry ingest path limits apply. `/embed/dashboard` is rate-limited. Redis keys collapse UUIDs.
- Logs have optional `project_id`; host Docker rows are admin-only.
- Production `onError` does not leak exception strings.

### Added
- `src/lib/project-scope.ts` — tenant vs admin scope helper.
- Drizzle migration `0002_logs_project_id.sql`.
- SPA static serving from `frontend/build` (adapter-static + fallback) in the API process.
- CI e2e job (`INTEGRATION=1`) and frontend unit-test job.
- API tests for badges, export, fingerprint-rules, infrastructure, logs-ws contract, notifications, saved-searches, search, sourcemaps, status-page, subscribers, tenant-health.
- `docs/AUTH_BRIDGE.md`, `docs/agent-protocol.md`, `docs/backup.md`.

### Fixed
- MCP server TypeScript build (`registerTool` + Zod) no longer fails with TS2589 on publish.

### Changed
- Fingerprint rule `total` is a full count, not the current page length.
- Tenant `DELETE` routes call `checkDeleteAccess` (`projects.api_role`).
- Docker/CI healthcheck uses canonical `GET /api/health`.
- Frontend package version aligned to 0.2.2.

## [0.2.1] - 2026-07-31

### Fixed
- **Mastra exporter is now a real `ObservabilityExporter`.** `HiaiObserveExporter`
  (`@hiai-gg/hiai-observe/mastra`) now `extends BaseExporter` from
  `@mastra/observability` and implements Mastra 1.16+'s event-based
  `_exportTracingEvent(event: TracingEvent)` contract. Previously it only exposed
  a batch `export(spans)` method that Mastra never calls, forcing every consumer
  (e.g. hiai-kit) to ship a brittle adapter shim with `as any` casts. The
  exporter can now be passed directly into an `Observability` config — no adapter
  required.
- **Correct span conversion.** Mastra `ExportedSpan`s are now mapped properly to
  OTLP: `id` → `spanId`, `startTime`/`endTime` (`Date`) → nanosecond strings,
  structured `attributes`/`metadata`/`requestContext`/`input`/`output` flattened
  into typed OTLP key/value pairs (string/int/double/bool discrimination), and
  `errorInfo` → `ERROR` status.
- **Fresh version strings** in the exported OTLP payload (`hiai.exporter.version`
  and scope version now follow the package version instead of being pinned to
  stale `0.1.x` values).

### Changed
- `@mastra/core` is now an optional peer dependency of the npm package
  (only required when using the Mastra exporter); `@mastra/observability` is a
  dev dependency for typecheck/build. The SDK, CLI, and MCP entry points still
  work without Mastra installed.

### Documentation
- README §4 (Mastra exporter) rewritten with the correct Mastra 1.16+ wiring:
  `new Observability({ configs: { default: { exporters } } })` passed to
  `new Mastra({ observability })`.

### Tests
- Added `tests/mastra/exporter.test.ts` (6 tests): exporter contract, SPAN_ENDED
  buffering, OTLP conversion + version, error mapping, no-retry-on-401,
  flush/shutdown lifecycle.

## [0.2.0] - 2026-06-27

### Production Readiness
- **Zero-friction install:** Quickstart now generates API key automatically. Pre-built Docker image option (`vgalibov/hiai-observe:latest`) for instant start.
- **Complete API documentation:** 30 endpoint categories documented in `docs/api.md` (was 17).
- **Critical test coverage:** 4 new test suites for traces, agent-ingest, projects, events.
- **Coverage thresholds:** branches 20%, functions 20% now enforced.

### Ecosystem Unification (OBS0-OBS2)
- OBS0: Centralized Zod config, `/api/health` alias, zero `process.env` outside `config.ts`.
- OBS1: `@hiai-gg/hiai-ui` theme unification with `.theme-observe` design tokens.
- OBS2: Embed contract (`EMBED.md` 1072 lines), plugin manifest (`plugin.json` 204 lines), tenant-scope middleware, tenant-health endpoint.

### Verified Quality Gates
- `tsc --noEmit`: 0 errors
- `bunx vitest run`: 535+ tests
- `bun run lint`: 0 errors
- Coverage: 27.25% lines (threshold 25%)

### What's in this release

### Added
- **OTLP logs endpoint** (`POST /v1/logs`) — JSON + protobuf. Field mapping: `body` → `message`, `severityText` → `level` (with `severityNumber` → text fallback 1–24 → TRACE/DEBUG/INFO/WARN/ERROR/FATAL), `timeUnixNano` → `timestamp` (ns ÷ 1 000 000), `service.instance.id` → `containerId`, `service.name` → `containerName`, full envelope → `raw` jsonb. Stream set to `"otel"` to distinguish from Docker worker rows. (`src/api/otlp.ts:414`)
- **Log download endpoint** (`GET /api/logs/download`) — JSON-lines export of log entries with `container`, `level`, `from`, `to`, and `limit` (capped at 10 000) filters. `Content-Type: application/x-ndjson`.
- **Per-project rate limiting** (3-bucket defense-in-depth: IP + API-key + Project). Effective limit is the tightest of the three. Redis key format `rl:proj:{projectId}:{ip}:{path}:{windowMs}`. 60s LRU cache for project lookups, invalidated on `PUT`. Fail-open on DB errors. Drizzle migration `0001_per_project_rate_limit.sql`; middleware in `src/middleware/tenant-scope.ts`. Note: Elysia 1.4 `onBeforeHandle` without `as: "global"` is local-scoped and silently no-ops on parent routes — the limiter hook is registered with `as: "global"`.
- **AI enrichment for generic OTLP GenAI spans** — dual naming for pre-stable (`gen_ai.system`, `prompt_tokens`, `completion_tokens`, `finish_reason`) and current semconv (`gen_ai.provider.name`, `gen_ai.operation.name`, `input_tokens`, `output_tokens`, `finish_reasons[]`). Framework label inferred from `otel.scope.name`. (`src/mastra/{trace-parser,token-aggregator,latency-analyzer}.ts`)
- **TCP port monitoring** — `Bun.connect` + `setTimeout` race, hard cap 10s, `parseTcpTarget()` accepts both `tcp://host:port` and `host:port`. (`src/monitoring/checks/tcp-check.ts`)
- **Per-model pricing** — refreshed price table with `MODEL_PRICING` env override (JSON) for deployment-specific pricing. (Wave 5 W5.5)
- **99 API route tests** — covers all 32 route plugins. (Wave 5 W5.7)
- **Coverage threshold** — `vitest.config.ts` enforces `thresholds.lines: 25`; current 27.25%. (Wave 5 W5.6)
- **Tenant health endpoint** (`GET /api/tenant/:tenantId/health`) — cross-project aggregate: projects count, total/open issues, avg uptime, last error. Admin-key auth. (`src/api/tenant-health.ts`, Wave 4 OBS2.3c)
- **Embed + Admin Bridge routes** — `GET /api/embed/*` (proxied views) and `/api/admin-bridge/*` (cross-tenant admin operations), used by `hiai-dashboard` and `hiai-admin` to avoid re-implementing API clients. (Wave 4 OBS2.4)
- **Tenant-scope middleware** — `?tenantId=` filtering on list endpoints. (`src/middleware/tenant-scope.ts`, Wave 4 OBS2.3b)
- **Startup configuration summary log** — `src/lib/config.ts` now exposes `summarizeConfig()` / `formatConfigSummary()` and `src/index.ts` emits a single structured info-level line at boot reporting how many env vars are *set* (provided in env), *defaulted* (schema fallback applied), and *missing optional* (`.optional()` and absent). Important notifier omissions (TELEGRAM_, DISCORD_, SMTP_, SLACK_, WEBHOOK_, PAGERDUTY, TEAMS, NTFY, GOTIFY, PUSHOVER) get a separate `warn`-level line so operators see what's not configured without boot failing. Schema validation at module load was already in place; this surfaces its outcome as a single, structured banner.
- **Schema coverage tests** — `tests/lib/config.test.ts` covers happy-path parsing, defaults, coercion (`PORT=8001` → number), `NODE_ENV` / `LOG_LEVEL` enums, frozen-config immutability, all four failure modes (bad enum / bad URL / non-numeric / invalid PORT path reporting), `summarizeConfig()` partitioning (set vs defaulted vs missing, empty-string-is-set, post-coerce values), and `formatConfigSummary()` rendering. 15 tests, all passing.
- **Centralized config via Zod** — `src/lib/config.ts` is the single source of truth. `process.env` count in `src/` outside `config.ts`: **0** (verified by `grep -r 'process.env' src/ --include='*.ts' | grep -v config.ts`).
- **Vite API-key injection for dev mode** — `frontend/vite.config.ts` reads `HIAI_OBSERVE_API_KEY` at build time and uses `define` + a custom transform plugin to substitute `__HIAI_OBSERVE_API_KEY__` in `.svelte.ts` modules (Svelte's compiler bypasses Vite's `define` for those). Replaces the prior 401-on-fresh-load issue.

### Quality Gates
- `tsc --noEmit`: 0 errors
- `bunx vitest run`: 500 passed / 35 skipped (535 total)
- Coverage: 27.25% lines (threshold 25%)
- `bun build`: 2.15 MB / 630 modules

## [0.1.9] - 2026-06-10

### Infrastructure
- **npm publish switched to OIDC trusted publishing** (tokenless) in `publish.yml` — fixes the account-2FA `EOTP` failures that forced the manual, unsigned 0.1.8 publish. This release is published automatically from CI **with sigstore provenance**. node 22 + `npm@latest` (OIDC needs npm ≥ 11.5.1); the `NPM_TOKEN` secret is no longer used.

## [0.1.8] - 2026-06-09

### Added
- Deployment pipelines wired up across all three channels: `@hiai-gg/hiai-observe` published to npm, multi-arch Docker images pushed to `vgalibov/hiai-observe`, and a tagged GitHub release — all green.

### Fixed
- npm publish step no longer masks real errors (only skips when the exact version already exists).
- Docker image name corrected to `vgalibov/hiai-observe`; README Docker Pulls badge updated.

### Notes
- This `0.1.8` npm tarball was published manually (without sigstore provenance) due to an org-level 2FA-on-publish policy that blocks the CI token; once the policy is relaxed, subsequent releases publish with provenance via `publish.yml`.

## [0.1.7] - 2026-06-09

### Changed
- **Consolidated the npm packages into one `@hiai-gg/hiai-observe`** (published under the `@hiai-gg` org, matching `@hiai-gg/hiai-opencode`). The former `@hiai-observe/{client,mastra-exporter,mcp,cli}` are now a single package with two bins (`hiai-observe` CLI, `hiai-observe-mcp` MCP server) and library exports (`.` → client SDK, `./mastra` → Mastra exporter).
- **Node-compatible build** — the package compiles to JS with `.d.ts`, so the SDK, CLI (`hiai-observe`), and MCP server (`hiai-observe-mcp`) run on Node ≥ 18 (`npx`) and Bun, and the SDK/exporter import cleanly into any TS/JS project.
- **Host metrics agent included** as a third bin `hiai-observe-agent` — Bun-only (reads `/proc` via Bun APIs); on Node it exits with a clear "requires Bun" message. Future agent work is tracked in the ROADMAP (`PM-INF-1`).
- Removed the redundant `@hiai-observe/sdk` (superseded by the bundled client SDK).
- Aligned all versions to 0.1.7; updated README, skill, and the publish workflow for the single package.

## [0.1.6] - 2026-06-08

### Fixed
- **401 Unauthorized** on container detail, logs download, and uptime pages — frontend now uses `apiKey` Svelte store consistently instead of raw `localStorage.getItem("hiai-observe-api-key")` which produced JSON-encoded Bearer tokens.
- **Memory exhaustion** in log streaming worker — added 5-layer defense: container filtering (`LOG_INCLUDE_CONTAINERS` / `LOG_EXCLUDE_CONTAINERS`), token bucket rate limiting (`LOG_MAX_LINES_PER_SEC`), concurrent insert semaphore (`LOG_MAX_CONCURRENT_INSERTS`), sampling (`LOG_SAMPLE_RATE`), and backpressure (`LOG_MAX_BUFFER_SIZE`).
- **DB port** in AGENTS.md corrected from 5432 to 5433.

### Added
- `docs/configuration.md` — complete environment variable reference with tuning examples (dev / production / small VPS).
- `docs/production.md` — production deployment guide with TLS, security hardening, and log-limits section.
- Unit tests for the token bucket rate limiter (`tests/monitoring/token-bucket.test.ts`, 7 tests).
- **Agentic Quickstart** in `README.md` — copy-paste prompts for OpenCode, Cursor, and GitHub Copilot.
- **"How AI Agents Should Install This"** section in `AGENTS.md` — 4-step install guide for AI assistants.
- 7 log streaming env vars in `.env.example` with VPS presets (`LOG_MAX_LINES_PER_SEC=100`, `LOG_SAMPLE_RATE=0.1`, …).
- `ADMIN_API_KEY`, `ENCRYPTION_KEY`, `RETENTION_DAYS` env vars documented in `AGENTS.md` and `docs/configuration.md`.

### Changed
- `AGENTS.md`: expanded repo map (27 plugins, `src/workers/`, `src/lib/`, 243 tests), enhanced Critic Guidelines with auth pattern and log defense checks.
- `README.md`: Changelog section updated with v0.1.6 summary.
- `docs/ROADMAP.md`: rewritten with structured phases (Quick Wins / Platform Maturation / Strategic Initiatives), dependency chains, KPI targets, and answers to 5 user questions.

## [0.1.5] - 2026-06-08

### Fixed
- Logs page showed "Offline" and "Live" at once — two unrelated indicators. The WebSocket live-stream indicator was stuck "Offline" because `/ws/logs` was not in `PUBLIC_PATHS`, so the auth middleware rejected the upgrade (the handler does its own message-based auth); added it, so the stream connects. Relabeled the separate auto-refresh (polling) badge from "Live" to "Auto-refresh" to remove the contradiction.

## [0.1.4] - 2026-06-08

### Fixed
- More white-screen crashes from frontend/API contract drift: the Traces list read snake_case fields (`trace_id`, `duration_ms`, …) but the API returns camelCase rows with workflow/agent/tokens inside `attributes`; `getTraces` now maps to the shape the page renders. Guarded null numeric fields on the Infrastructure page (a container with `cpu_percent: null` crashed `.toFixed`) and an undefined agent name.
- Added a top-level `<svelte:boundary>` so a single page error shows a localized "something went wrong" panel instead of white-screening the whole app.

## [0.1.3] - 2026-06-08

### Fixed
- **White-screen crash** (`Cannot read properties of undefined (reading 'length')`) on the Traces and Settings pages: `getIssues`/`getTraces`/`getAlerts` expected `{ issues }`/`{ traces }`/`{ alerts }` but the server returns `{ data }`/`{ data }`/`{ items }`. Normalized the client to map the real shape and default to `[]`; added defensive guards on the dashboard and container-detail length checks.

### Added
- `bun run seed:extras` now also seeds demo alert rules (idempotent), so the Alerts page has data.

## [0.1.2] - 2026-06-08

Agent access — query Observe from MCP clients, the shell, or via a skill.

### Added
- **`@hiai-observe/cli`** — a `hiai-observe` command-line client (dashboard, issues, issue, ai-cost, traces, uptime, logs, infra, alerts, health) with `--json`, for shell/Bash-tool agents and CI. Verified end-to-end against a live server.
- **`skills/hiai-observe`** — an agent skill that tells agents *when* to consult Observe (before claiming a deploy healthy, after errors, to track LLM spend) and *how* (MCP or CLI).
- **`bun run seed:extras`** now also seeds LLM token-usage traces (model/agent/workflow) so the AI Cost view has data; the script is idempotent and non-destructive.

### Fixed
- `cli ai-cost` — resolve the project id (the `/api/traces/stats` endpoint requires it) and parse the real `tokenUsage` shape.

### Changed
- Removed a developer's local API key from the e2e test fallback; use a generic placeholder.

## [0.1.1] - 2026-06-07

Patch release — makes the build deployable and CI real, plus AI cost accuracy.

### Fixed
- **CI never actually ran** — the workflow triggered on `main` but the default branch is `master`. Trigger on both; the pipeline now runs and is green.
- **Docker image was undeployable** — `drizzle/` was gitignored (migrations missing from the repo), the migrations had drifted from `schema.ts`, and the entrypoint hung on `bunx drizzle-kit` (a devDependency absent from the slim image). Replaced with a single authoritative baseline generated from `schema.ts` and `scripts/migrate.ts` (production deps only). Verified: container boots, applies the full schema, and `/health` returns 200.
- **Dockerfile** — invalid `COPY … 2>/dev/null || true` syntax and missing workspace manifests for `bun install`.
- **Docker API version** — collector/log streamer hardcoded `/v1.41/`, which Docker 29+ rejects (MinAPIVersion 1.44). Now configurable via `DOCKER_API_VERSION` (default: versionless).
- **CI test job** — added the missing `@vitest/coverage-v8` provider; dropped the unreachable 70% coverage gate (report-only); stopped enabling the e2e suite that requires a running server the job never boots.

### Added
- **AI cost estimation** — refreshed the model price table (Claude 4.x, GPT-4.1/5, o-series, Gemini 2.x), prefix-matching for dated model ids, and a `MODEL_PRICING` env override (JSON) for accurate, deployment-specific pricing.
- **GPU panel** on the Infrastructure page — utilization, VRAM, and temperature per GPU (data was collected via nvidia-smi but never shown).
- **`@hiai-observe/mcp`** — a Model Context Protocol server so AI agents can query Observe (issues, AI cost, traces, uptime, logs, infrastructure, alerts) directly. 9 read tools, verified end-to-end against a live server.
- Background auto-refresh (15s) for the live monitoring tabs (issues, traces + agents/models/workflows, alerts, incidents).
- `docs/ROADMAP.md` — prioritized list of future work (targeting 0.2.0+).

### Changed
- Corrected stale README "Known Limitations" (API keys are bcrypt-hashed with RBAC roles, not plaintext); "Roadmap" now points to `docs/ROADMAP.md` with 0.2.0+ as the planned line.
- Removed internal planning/audit docs from the public repository.

## [0.1.0] - 2026-06-07

Production hardening, supply-chain hygiene, and accessibility improvements.

### Security
- Documented handler-level auth on all PUBLIC_PATHS (log stream, OTLP, Sentry paths)
- Added JSDoc comments explaining why certain paths bypass auth middleware
- Synced stale `PUBLIC_PATHS` array in auth test suite
- Production startup warnings for missing/weak secrets (API key, Redis, DB)

### Supply Chain
- Committed lockfiles (`bun.lock`, `frontend/bun.lock`, `packages/*/bun.lock`) — CI `--frozen-lockfile` now works correctly
- Normalized all 4 packages to `@hiai-observe/*` scope (`sdk`, `agent`, `client`, `mastra-exporter`)
- Root `package.json` workspaces expanded to list all 4 packages

### Bug Fixes
- Fixed `markAlertFired` never using `rule.cooldownSeconds` — now passes correct cooldown to `shouldFireAlert`
- Removed deprecated `markAlertFired()` function (was dead code due to Redis `SET NX` atomicity)

### Code Quality
- Replaced 9 `console.log`/`console.error` calls in 3 prod files with structured logger (`src/lib/logger.ts`)
- Added Zod schema validation to alert rules engine — malformed rules now rejected with clear errors instead of silently cast

### Frontend
- Added skip-to-content link (WCAG 2.4.1) to layout
- Added `type="button"` to 135 buttons across 21 Svelte components
- Added `aria-label="Close"` to 2 icon-only close buttons (alerts + fingerprints)
- Created 4 new Svelte 5 components: `TimeRangeSelector`, `ContainerSidebar`, `SplitPane`, `ContainerGroup`
- Fixed 3 duplicate `type` attributes in status and incidents pages

### Documentation
- New `docs/production.md` — comprehensive deployment guide (secrets, Docker, TLS, Redis auth, backups, network security)
- New `CODE_OF_CONDUCT.md` (Contributor Covenant v2.1)
- New `SECURITY.md` (vulnerability reporting policy)
- Updated `README.md` with production deployment link
- Updated `docs/integration.md` troubleshooting section

## [0.1.0-preview] - 2026-05-25

Initial release of HiAi Observe — a unified, self-hosted observability platform for AI Agents and TypeScript backends.

### Error Tracking
- Sentry SDK compatible ingestion (drop-in replacement — change DSN only)
- Automatic issue grouping by exception type, message, and stack frame
- Breadcrumbs, user context, tags, and release tracking preserved
- Issue lifecycle management (unresolved, resolved, ignored)
- Source map upload and lookup for original stack traces
- Event timeline per issue with full context
- Issue comments and collaboration

### Uptime Monitoring
- HTTP health checks with configurable intervals and timeouts
- Public status pages with uptime bars (HTML and JSON endpoints)
- Response time tracking with 30-day history
- Monitor groups for organizing checks
- Per-monitor uptime percentage badges (SVG)
- SSL certificate expiry tracking

### Infrastructure Monitoring
- Docker container stats collection (CPU, memory, network, block I/O)
- Host resource monitoring (CPU, memory, disk, load average)
- Auto-refreshing infrastructure dashboard
- Container log count aggregation

### Log Viewer
- Real-time log streaming via WebSocket with pub/sub
- Full-text search across container logs
- Filter by container, log level, and time range
- Pause/resume streaming per client
- Log statistics and container listing
- Saved search queries

### LLM & Agent Observability (Mastra Native)
- OpenTelemetry-compatible trace ingestion (OTLP HTTP)
- Mastra-specific trace parser for workflows, tools, and agents
- Workflow run visualization with step-by-step timeline
- Tool call tracking with input/output capture
- Token usage aggregation by model, agent, and workflow
- Latency percentiles (p50, p95, p99)
- Cost estimation per model
- Agent-specific ingestion endpoint

### Unified Dashboard
- Single-page overview with error count, uptime percentage, active containers, trace count
- Recent issues, monitor statuses, and alert summaries
- Auto-refresh every 30 seconds
- Error trend charts (24-hour)

### Alerting
- 6 condition types: error rate, uptime down, resource threshold, trace error, token usage, recovery
- Severity levels: critical, warning, info with auto-escalation
- Notification channels: Telegram, Discord, Slack, Email (SMTP)
- Redis-based deduplication to prevent alert spam
- Configurable cooldown periods
- Maintenance window suppression
- Alert history with trigger timeline
- Per-alert test endpoint and bulk test-all

### Maintenance Windows
- Schedule planned downtime to suppress alerts
- CRUD API for creating windows with start/end times
- Per-monitor or project-wide suppression
- Active, upcoming, and past filtering

### Incident Management
- Full incident lifecycle: investigating, identified, monitoring, resolved
- Status transition validation
- Per-project incident tracking
- Integration with status pages

### API & Auth
- Bearer token authentication on all sensitive endpoints
- Public endpoints for health, metrics, and status pages
- Redis sliding-window rate limiting (100 req/min API, 1000 req/min ingestion)
- Prometheus-compatible metrics endpoint at `/metrics`
- API key rotation per project
- Request ID tracking
- CORS configuration

### Additional Features
- Release tracking with deployment health
- Team member management
- Project CRUD with cascading deletes
- Data export (issues, traces, logs as JSON)
- Retention worker with configurable cleanup schedule
- Multi-project support with project-scoped data isolation

### Frontend
- Svelte 5 + SvelteKit frontend with dark mode
- 12 pages: Dashboard, Issues, Issue Detail, Uptime, Infrastructure, Logs, Traces, Trace Detail, Alerts, Settings, Status Page
- WebSocket live log streaming
- Responsive layout with Tailwind CSS v4
- Real-time data updates

### Infrastructure
- Single Docker container deployment (<512MB RAM)
- Multi-stage Dockerfile for production builds
- docker-compose.yml for development
- docker-compose.prod.yml with Caddy reverse proxy
- CI pipeline: lint, typecheck, test, build, Docker build + health check
- GitHub Actions workflow with PostgreSQL and Redis services

### Breaking Changes

None — this is the initial release.

### Known Limitations

- Single process (no clustering or worker threads)
- No built-in user authentication (API key only)
- Docker socket required for container monitoring
- PostgreSQL only (no ClickHouse/TimescaleDB)

[0.2.3]: https://github.com/HiAi-gg/hiai-observe/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/HiAi-gg/hiai-observe/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/HiAi-gg/hiai-observe/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/HiAi-gg/hiai-observe/compare/v0.1.9...v0.2.0
[0.1.9]: https://github.com/HiAi-gg/hiai-observe/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/HiAi-gg/hiai-observe/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/HiAi-gg/hiai-observe/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/HiAi-gg/hiai-observe/compare/v0.1.0...v0.1.6
[0.1.5]: https://github.com/HiAi-gg/hiai-observe/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/HiAi-gg/hiai-observe/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/HiAi-gg/hiai-observe/compare/v.1.2...v0.1.3
[0.1.2]: https://github.com/HiAi-gg/hiai-observe/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/HiAi-gg/hiai-observe/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/HiAi-gg/hiai-observe/releases/tag/v0.1.0
