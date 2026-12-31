# HiAi Observe — Embed & Integration Contract

Public contract for embedding **HiAi Observe** (`v0.3.6`) as a module inside external dashboards, admin panels, and platform hosts.

## Plugin Manifest

The machine-readable manifest lives at the repository root: [`plugin.json`](../plugin.json).

It declares:
- `id`, `name`, `version` (`0.3.6`), `description`, `icon` — module identity.
- `navGroups` — suggested sidebar items for host panels.
- `proxy` — `{ prefix: "/api/observe", target: "http://localhost:8001", auth: "api-key", rateLimit }`.
- `entrypoints` — API base URL, health (`/api/health`), OpenAPI (`/api/openapi.json`), and ingest routes (`/v1/traces`, `/v1/metrics`, `/v1/logs`, `/api/:projectId/store`, `/api/agent/ingest`).
- `ui` — `.theme-observe` variant, `@hiai-gg/hiai-ui/styles/tokens.css`, and `@hiai-gg/hiai-ui` components.

## Overview

HiAi Observe bundles error tracking (Sentry-compatible), uptime monitoring, public status pages, Docker/host/GPU infrastructure stats, real-time log streaming, AI/LLM tracing, and setup checks of coding agents on port **8001**.

**Base URL:** `http://localhost:8001`

## Authentication Modes

1. **Project API Key (default, always enabled)** — scoped to a single project:
   - `Authorization: Bearer ho_your_project_key`
   - `X-Api-Key: ho_your_project_key`
   - Sentry DSN: `http://ho_your_project_key@localhost:8001/<projectId>`
2. **Instance Admin Key (`ADMIN_API_KEY`)** — server-to-server only (never expose to browsers). Required for cross-tenant endpoints (`/api/admin/*`, `/api/admin-bridge/*`, `/api/tenant/:tenantId/health`, `/api/health/details`, `/api/embed/*`).
3. **Optional Better Auth Staff Session (`BETTER_AUTH_SECRET`)** — when enabled, browser navigations require a session cookie (`/login`). `GET /api/auth/mode` returns `{ mode, authEnabled, hasUsers, allowSignup, authenticated, user }`. Public sign-up automatically closes once the first admin account is created unless `BETTER_AUTH_ALLOW_SIGNUP=true`.
4. **Dedicated Scoped Grants** — optional SHA-256 hashed project-bound credentials:
   - `OBSERVE_TRACE_READ_GRANTS` — read-only trace metadata access
   - `OBSERVE_ISSUE_READ_GRANTS` — read-only issue list access
   - `OBSERVE_SENTRY_INGEST_GRANTS` — idempotent Sentry ingest access
5. **WebSocket Log Stream (`/ws/logs`)** — authenticate after connect by sending:
   ```json
   { "action": "auth", "key": "ho_your_project_key" }
   ```
   Query-string `?key=` authentication is removed for security.

## Tenant & Project Scoping

In embed scenarios, **one tenant maps to one Observe project**.

- Provision a project per tenant with `POST /api/projects` (using `ADMIN_API_KEY` or an authenticated Better Auth staff session) or `bun run gen-key "Tenant Name"`.
- A project API key is strictly scoped to its own project. Omitting `?projectId=` only returns that project's data, and requesting another project's UUID returns `403`.
- Instance-wide queries accept `?projectId=<uuid>` (or alias `?tenant_id=<uuid>`) when called with `ADMIN_API_KEY`.

## Key Integration Endpoints

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /api/health` | Public | Lightweight `{ status, version }` health check |
| `GET /api/health/details` | Admin Key | Full diagnostics (Postgres, Redis, disk, workers, memory) |
| `GET /api/openapi.json` | Public | OpenAPI specification |
| `POST /api/mcp` | API Key | Read-only MCP server for AI agents |
| `GET /api/auth/mode` | Public | Active UI authentication mode (`api-key` or `better-auth`) |
| `GET /api/embed/*` | Admin Key | Iframe-friendly views controlled by `EMBED_ALLOWED_ORIGINS` |
| `GET /api/tenant/:tenantId/health` | Admin Key | Cross-project health aggregate for a tenant |
| `/api/admin-bridge/*` | Admin Key | Server-to-server tenant/project management |
| `GET /status/:slug` | Public | Branded HTML status page |
| `GET /api/status/:slug` | Public | JSON status snapshot |
| `POST /api/subscribers/public` | Public | Email signup with `{ slug, email }` |
| `GET /api/badges/:slug/uptime` | Public | SVG badge with the 24-hour uptime |
| `GET /api/badges/:slug/status` | Public | SVG badge with the current status |
| `GET /api/logs?traceId=<hex32>` | API Key / Staff | Logs correlated with a project-scoped trace |

## Framing & CSP

Set `EMBED_ALLOWED_ORIGINS` to a comma-separated list of origins permitted to frame `/embed/*` and `/status/*` routes (e.g. `https://panel.example.com`). By default only `'self'` is allowed.

## UI Tokens & Theme

Host applications using `@hiai-gg/hiai-ui` can import the shared tokens:

```css
@import "tailwindcss";
@import "@hiai-gg/hiai-ui/styles/tokens.css";
```

Apply `class="theme-observe dark"` for dark mode or `class="theme-observe"` for light mode (when paired with the light-mode overrides in `frontend/src/app.css`).

## Related Documents

- [AUTH_BRIDGE.md](AUTH_BRIDGE.md) — server-to-server auth bridge details
- [api.md](api.md) — REST & WebSocket API reference
- [configuration.md](configuration.md) — environment variable reference
- [production.md](production.md) — TLS, security, and deployment guide
- [trace-read-credentials.md](trace-read-credentials.md) — scoped grant credential format
