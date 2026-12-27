# HiAi Observe

[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/HiAi-gg/hiai-observe?sort=semver)](https://github.com/HiAi-gg/hiai-observe/releases)
[![CI](https://github.com/HiAi-gg/hiai-observe/actions/workflows/ci.yml/badge.svg)](https://github.com/HiAi-gg/hiai-observe/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@hiai-gg/hiai-observe?logo=npm)](https://www.npmjs.com/package/@hiai-gg/hiai-observe)
[![Docker](https://img.shields.io/docker/v/vgalibov/hiai-observe?logo=docker&logoColor=white&label=docker&sort=semver)](https://hub.docker.com/r/vgalibov/hiai-observe)

**HiAi Observe is a self-hosted monitoring server for small teams and AI agents.** One container collects errors, traces, LLM cost, logs, uptime and server metrics. It accepts data from Sentry SDKs and OpenTelemetry, and coding agents can query it over MCP.

![Dashboard](docs/images/dashboard.png)

It answers three questions:

1. Is everything working?
2. What broke, and why?
3. What are my agents doing, and what does it cost?

## Quick start

You need Docker with Compose 2.24 or newer.

```bash
git clone https://github.com/HiAi-gg/hiai-observe.git
cd hiai-observe
echo "HIAI_OBSERVE_API_KEY=ho_$(openssl rand -hex 24)" > .env
docker compose up -d --wait
curl -fsS http://localhost:8001/api/health
```

Open <http://localhost:8001>, go to **Settings** and paste the key from `.env`. The same key sends data and reads it.

Compose starts the app, PostgreSQL 18, Redis 8 and a read-only Docker socket proxy. The app listens on `127.0.0.1` only. For a public server with TLS, follow [docs/production.md](docs/production.md).

Create a key for each of your projects:

```bash
docker compose exec app bun dist/gen-key.js "My App"
```

## Send data

| Source | How |
|---|---|
| Any Sentry SDK | Change the DSN to `http://<key>@localhost:8001/1` |
| OpenTelemetry | `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:8001` and an `Authorization` header |
| Mastra | `HiaiObserveExporter` from `@hiai-gg/hiai-observe/mastra` |
| Claude Code telemetry | Environment variables, see the [guide](docs/integration.md#claude-code-telemetry) |
| Docker containers on the same host | Nothing to do: logs and metrics are collected |
| Other servers | `bunx --bun -p @hiai-gg/hiai-observe hiai-observe-agent` |

**Sentry**

```ts
import * as Sentry from "@sentry/node";

Sentry.init({ dsn: "http://ho_your_key@localhost:8001/1", tracesSampleRate: 1 });
```

**OpenTelemetry**, any language:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:8001
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer ho_your_key"
```

Spans with `gen_ai.*` attributes get token counts and cost automatically.

**Mastra**

```ts
import { Mastra } from "@mastra/core";
import { Observability } from "@mastra/observability";
import { HiaiObserveExporter } from "@hiai-gg/hiai-observe/mastra";

export const mastra = new Mastra({
  observability: new Observability({
    configs: {
      default: {
        serviceName: "my-app",
        exporters: [
          new HiaiObserveExporter({
            endpoint: "http://localhost:8001",
            apiKey: process.env.HIAI_OBSERVE_API_KEY,
          }),
        ],
      },
    },
  }),
});
```

More examples (Python, Go, browser, logs and metrics) are in [docs/integration.md](docs/integration.md).

## Ask from your coding agent

Every instance has an MCP server at `/api/mcp`. It is read-only and sees only what the key sees.

**Claude Code**, as a plugin with a skill that knows when to check Observe:

```bash
claude plugin marketplace add HiAi-gg/hiai-observe
claude plugin install hiai-observe@hiai-observe
```

Claude Code asks for the address and the key when you enable the plugin.

**Codex**, as a plugin. Set the two variables before you start Codex:

```bash
codex plugin marketplace add HiAi-gg/hiai-observe
codex plugin add hiai-observe@hiai-observe
export HIAI_OBSERVE_URL=http://localhost:8001 HIAI_OBSERVE_API_KEY=ho_your_key
```

**Any other MCP client**, over HTTP:

```json
{
  "mcpServers": {
    "hiai-observe": {
      "type": "http",
      "url": "http://localhost:8001/api/mcp",
      "headers": { "Authorization": "Bearer ho_your_key" }
    }
  }
}
```

Then ask: *What broke in production today? Which model costs the most this week?*

The plugins run a local copy of the server through `npx`. There you can also allow one write tool, which resolves, ignores or reopens issues. The full tool list is in the [guide](docs/integration.md#mcp).

**Shell**

```bash
export HIAI_OBSERVE_API_KEY=ho_your_key
npx @hiai-gg/hiai-observe dashboard
npx @hiai-gg/hiai-observe ai-cost --group-by model --json
```

## What you get

| Module | What it does | Similar to |
|---|---|---|
| Errors | Groups events into issues, shows stack traces, comments, releases | Sentry, Bugsink |
| AI traces | Workflows, agents, tools, tokens, cost and latency per model | Langfuse (tracing part) |
| Uptime | HTTP, TCP, DNS, ping, gRPC and certificate checks, public status pages, badges | Uptime Kuma |
| Logs | Live container logs, search, link from a log line to its trace | Dozzle |
| Infrastructure | CPU, memory, disk, GPU and containers, on one or many hosts | Beszel |
| Alerts | Rules, incidents, maintenance windows; Telegram, Slack, Discord, Teams, email, PagerDuty, ntfy, Gotify, Pushover, webhook | |

| AI cost by model | Trace |
|---|---|
| ![AI cost by model](docs/images/ai-cost.png) | ![Trace](docs/images/trace.png) |
| **Issue** | **Infrastructure** |
| ![Issue](docs/images/issue.png) | ![Infrastructure](docs/images/infrastructure.png) |

## Keys and sign-in

- **Project key** (`ho_…`): sends and reads the data of one project.
- **`ADMIN_API_KEY`**: manages projects and reads the whole instance, including logs of the host's containers. Keep it on servers.
- **Staff sign-in**: set `BETTER_AUTH_SECRET` to get email and password accounts. The first visitor creates the first account, then sign-up closes. Every account can manage the whole instance, so do not turn on `BETTER_AUTH_ALLOW_SIGNUP` on a public server.

A project key can read as well as write. Do not ship it in a browser bundle; send browser events through your own backend, as shown in the [guide](docs/integration.md#browser).

## Limits

- It is one process with PostgreSQL. It suits small teams, not high-volume event pipelines.
- There are no user roles yet: an account sees and manages everything.
- AI cost is an estimate from public list prices. Set `MODEL_PRICING` to use your own.
- Container metrics and logs need access to the Docker socket, directly or through the bundled proxy.
- Uploaded source maps are stored but not yet applied to stack traces.
- Sentry session replay, profiling and cron check-ins are not stored.

## Questions

**Does my data leave the server?** No. Only the notifications and health pings that you configure go out.

**Can I use my own PostgreSQL and Redis?** Yes: set `OBSERVE_DATABASE_URL` and `OBSERVE_REDIS_URL` for Compose, or `DATABASE_URL` and `REDIS_URL` without Docker.

**How much memory does it need?** Compose limits the app to 512 MB. PostgreSQL and Redis come on top. For a small VPS, use the log settings in [docs/configuration.md](docs/configuration.md#small-vps-512mb-ram).

**How do I update?** Back up the database, then `git pull && docker compose pull && docker compose up -d`. Migrations run at startup.

## Documentation

| | |
|---|---|
| [Integration guide](docs/integration.md) | SDKs, OpenTelemetry, MCP, plugins, CLI |
| [Configuration](docs/configuration.md) | Every environment variable |
| [Production](docs/production.md) | TLS, security, backups, updates |
| [API reference](docs/api.md) | REST and WebSocket; the OpenAPI spec is at `/api/openapi.json` |
| [Architecture](docs/architecture.md) | How it works inside |
| [Embedding](docs/EMBED.md) | Use it inside another dashboard |
| [Roadmap](docs/ROADMAP.md) | What is next |
| [Changelog](CHANGELOG.md) | What changed |

## Develop

```bash
bun install && (cd frontend && bun install)
cp .env.example .env    # point it at your PostgreSQL and Redis
bun run dev             # API on :8001
bun run test && bun run typecheck && bun run lint
```

Built with Bun 1.4, Elysia, Drizzle, SvelteKit 3, Svelte 5, [`@hiai-gg/hiai-ui`](https://www.npmjs.com/package/@hiai-gg/hiai-ui) 1.9 and [hiai-sdk](https://github.com/HiAi-gg/hiai-sdk) 1.8. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
