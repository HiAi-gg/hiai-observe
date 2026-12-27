# HiAi Observe: notes for coding agents

Self-hosted monitoring server: errors (Sentry protocol), traces and AI cost (OpenTelemetry), logs, uptime, infrastructure. One Bun process serves the API, the workers and the built dashboard.

## Commands

```bash
bun install && (cd frontend && bun install)
bun run dev                 # API on :8001
cd frontend && bun run dev  # dashboard on :5174

bun run typecheck && bun run lint && bun run format:check && bun run hygiene
bunx vitest run             # unit tests
cd frontend && bun run check && bun run test && bun run build
cd packages/hiai-observe && bun run typecheck && bun run build
```

End-to-end tests need a running server: start one with `HIAI_OBSERVE_API_KEY` and `ADMIN_API_KEY`, then run `INTEGRATION=1 bunx vitest run tests/e2e tests/integration` with the same variables.

## Where things are

| Path | Content |
|---|---|
| `src/api/` | Routes, one Elysia plugin per file |
| `src/ingestion/` | Sentry and OTLP parsers, issue grouping |
| `src/mastra/` | AI analytics: tokens, prices, latency |
| `src/monitoring/`, `src/workers/` | Uptime checks, Docker and host collectors, log stream, retention |
| `src/alerts/` | Rules and notification channels |
| `src/store/` | Drizzle schema and queries |
| `src/lib/config.ts` | The only file in `src/` that reads `process.env` |
| `src/lib/openapi.ts` | API description |
| `frontend/` | SvelteKit dashboard on `@hiai-gg/hiai-ui` |
| `packages/hiai-observe/` | npm package: client, CLI, MCP server, Mastra exporter, host agent |
| `plugins/hiai-observe/` | Plugins for Claude Code and Codex |
| `drizzle/` | SQL migrations, applied at startup |

## Rules

- Code, comments and docs are in English.
- Every query that returns project data must be limited to the project of the key. Use `applyScope`. Add a test that a second project sees nothing.
- A route has one owner: add it to `src/lib/openapi.ts` too, or `tests/lib/openapi-routes.test.ts` fails.
- Elysia hooks that must affect other plugins need `as: "global"`.
- Escape `%` and `_` in user input for `LIKE`.
- Test OTLP and Sentry changes against bytes from a real SDK (`tests/fixtures/`), not hand-written payloads.
- `src/ingestion/otlp-proto-schema.json` is generated: `bun run scripts/update-otlp-schema.ts`.
- Tests use vitest and mock `src/store/db.js`.
- Imports end in `.js`. No `any`.
- The dashboard uses Svelte 5 runes. Check pages at 375 px and 1440 px, in light and dark.
- A version bump touches several files; `tests/lib/release-versions.test.ts` checks them. See [RELEASE_PROCESS.md](RELEASE_PROCESS.md).
