# HiAi Observe · Self-hosted monitoring for AI applications

[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/HiAi-gg/hiai-observe?sort=semver)](https://github.com/HiAi-gg/hiai-observe/releases)
[![CI](https://github.com/HiAi-gg/hiai-observe/actions/workflows/ci.yml/badge.svg)](https://github.com/HiAi-gg/hiai-observe/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@hiai-gg/hiai-observe?logo=npm)](https://www.npmjs.com/package/@hiai-gg/hiai-observe)
[![Docker](https://img.shields.io/docker/v/vgalibov/hiai-observe?logo=docker&logoColor=white&label=docker&sort=semver)](https://hub.docker.com/r/vgalibov/hiai-observe)

**Ask your coding agent what broke, why, and what it cost.**

HiAi Observe combines **error tracking, LLM observability, logs and uptime monitoring** in one open-source dashboard. Follow a Sentry error to its OpenTelemetry trace, check LLM cost by model, and ask your coding agent to investigate through the built-in MCP server.

[Run the demo](#try-it-with-sample-data) · [Connect an agent](#ask-from-your-coding-agent) · [Install the skill](#agent-skills) · [Contribute](CONTRIBUTING.md)

![Claude Code finds the cause and the cost of an incident through Observe](docs/images/agent-session.svg)

<sub>A real Claude Code session with the demo data below, shortened. The agent did not have the source code of the shop.</sub>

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

### Try it with sample data

```bash
docker compose exec app bun dist/demo.js
```

This adds a "Demo shop" project with a day of traffic and one incident to investigate, and prints the command that connects your agent. Your other projects are not touched. Remove it with `docker compose exec app bun dist/demo.js --remove`.

### What runs

Compose starts four containers: the app, PostgreSQL 18, Redis 8 and a read-only Docker socket proxy. The app listens on `127.0.0.1` only. For a public server with TLS, follow [docs/production.md](docs/production.md).

Create a project with its own keys for each of your apps:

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

**Browser:** every project also has an ingest key (`hoi_…`) that can send data but not read it, so it is safe in a public bundle. Copy the ready DSN from **Settings**. Upload source maps, and stack traces show your original code:

```bash
npx @hiai-gg/hiai-observe sourcemaps upload dist --release shop@1.0.0
```

More examples (Python, Go, browser, logs and metrics) are in [docs/integration.md](docs/integration.md).

## Ask from your coding agent

Every instance has an MCP server at `/api/mcp`. It is read-only and sees only what the key sees.

### Agent Skills

If you use Cursor, GitHub Copilot, Gemini CLI, OpenCode, Windsurf, Cline or another client supported by [skills.sh](https://skills.sh/docs), install the [HiAi Observe skill](plugins/hiai-observe/skills/hiai-observe/SKILL.md) from GitHub.

```bash
npx skills add HiAi-gg/hiai-observe --skill hiai-observe
```

The skill guides investigations. Connect the [MCP server](docs/integration.md#mcp) or set `HIAI_OBSERVE_URL` and `HIAI_OBSERVE_API_KEY` for the CLI to read your project. Store the key in your client's secret settings or environment. Keep it out of prompts and source control.

### Claude Code and Codex plugins

Both plugins include the skill and start the MCP server through `npx`. Choose the plugin for your client to avoid installing the skill twice.

**Claude Code**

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

### Other MCP clients

For stdio, set the two environment variables above and use the following command. The project key controls what the agent can read.

```bash
npx -y @hiai-gg/hiai-observe mcp
```

For HTTP, use your instance's `/api/mcp` endpoint. A typical client configuration looks like this.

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

The local MCP server is read-only by default. You can opt in to one additional tool that resolves, ignores or reopens issues. The full tool list is in the [guide](docs/integration.md#mcp).

**Shell**

```bash
export HIAI_OBSERVE_API_KEY=ho_your_key
npx @hiai-gg/hiai-observe dashboard
npx @hiai-gg/hiai-observe ai-cost --group-by model --json
```

**Agent not seeing a Skill or an MCP server?** Check its setup on your machine. This needs no server and sends nothing:

```bash
npx @hiai-gg/hiai-observe doctor
```

With `--upload --environment dev-01` it sends codes and counts to Observe, without names, paths or contents. You see what changed between checks and can get an alert. See [Agent Health](docs/agent-health.md).

## What you get

| Module | What it does | Similar to |
|---|---|---|
| Errors | Groups events into issues, applies source maps, links each error to its trace, reopens an issue that comes back | Sentry, Bugsink |
| AI traces | Workflows, agents, tools, tokens, cost and latency per model | Langfuse (tracing part) |
| Uptime | HTTP, TCP, DNS, ping, gRPC and certificate checks, heartbeats for cron jobs and backups, public status pages, badges | Uptime Kuma |
| Logs | Live container logs, search, link from a log line to its trace | Dozzle |
| Infrastructure | CPU, memory, disk, GPU and containers, on one or many hosts | Beszel |
| Agent Health | Finds broken Skills, MCP settings and plugins of Codex and Claude Code, and shows what changed | |
| Alerts | Rules for errors, AI cost in dollars, uptime and hosts; incidents, maintenance windows; Telegram, Slack, Discord, Teams, email, PagerDuty, ntfy, Gotify, Pushover, webhook | |

![Dashboard](docs/images/dashboard.png)

| AI cost by model | Trace |
|---|---|
| ![AI cost by model](docs/images/ai-cost.png) | ![Trace](docs/images/trace.png) |
| **Issue** | **Infrastructure** |
| ![Issue](docs/images/issue.png) | ![Infrastructure](docs/images/infrastructure.png) |

## Is it right for you?

**Choose Observe** if you run a few apps or agents on your own servers, want one small tool instead of several, and want your coding agent to investigate with you.

**Choose something else** if you need more depth in one area:

| Tool | Better for | To self-host |
|---|---|---|
| [Sentry](https://develop.sentry.dev/self-hosted/) | Error tracking for large teams: session replay, profiling, mobile symbols, user roles | At least 4 CPU cores and 16 GB of RAM plus 16 GB of swap |
| [Langfuse](https://langfuse.com/self-hosting) | LLM work: evaluations, prompt management, datasets | Two app containers, PostgreSQL, ClickHouse, Redis and S3 storage |
| [SigNoz](https://github.com/SigNoz/signoz) | OpenTelemetry at high volume: service metrics, Kubernetes, custom dashboards. It also has an MCP server | Built on a columnar database, ClickHouse |

Observe has no evaluations, session replay, user roles or custom dashboards.

<sub>Checked in December 2026. Open an issue if something here is out of date.</sub>

## Keys and sign-in

- **Project key** (`ho_…`): sends and reads the data of one project. Keep it on servers.
- **Ingest key** (`hoi_…`): only sends data to one project. Safe in a browser or a mobile app.
- **`ADMIN_API_KEY`**: manages projects and reads the whole instance, including logs of the host's containers. Keep it on servers.
- **Staff sign-in**: set `BETTER_AUTH_SECRET` to get email and password accounts. The first visitor creates the first account, then sign-up closes. Every account can manage the whole instance, so do not turn on `BETTER_AUTH_ALLOW_SIGNUP` on a public server.

## Limits

- It is one process with PostgreSQL. It suits small teams, not high-volume event pipelines.
- There are no user roles yet: an account sees and manages everything.
- AI cost is an estimate from public list prices. Set `MODEL_PRICING` to use your own.
- Container metrics and logs need access to the Docker socket, directly or through the bundled proxy.
- Source maps apply to errors that arrive after the upload. Older events keep the minified trace.
- Sentry session replay, profiling and cron check-ins are not stored.

## Questions

**Who sees my data?** Observe stores telemetry on your server. Connected clients receive the results they request and may share them with their model provider. Configured alerts, uptime checks and integrations also make outbound requests. See [plugin privacy](docs/plugin-privacy.md).

**Can I use my own PostgreSQL and Redis?** Yes: set `OBSERVE_DATABASE_URL` and `OBSERVE_REDIS_URL` for Compose, or `DATABASE_URL` and `REDIS_URL` without Docker.

**How much memory does it need?** About 165 MB when idle: 51 MB for the app, 95 MB for PostgreSQL and 18 MB for Redis. In a one-minute test with 50 errors, 330 spans and 500 log lines per second, the three stayed under 270 MB, and the app peaked at 88 MB of its 512 MB limit. Your numbers grow with the amount of stored data. For a small VPS, use the log settings in [docs/configuration.md](docs/configuration.md#small-vps-512mb-ram).

**How do I update?** Back up the database, then `git pull && docker compose pull && docker compose up -d`. Migrations run at startup.

## Documentation

| | |
|---|---|
| [Integration guide](docs/integration.md) | SDKs, OpenTelemetry, MCP, plugins, CLI |
| [Agent Health](docs/agent-health.md) | Check Skills, MCP settings and plugins of Codex and Claude Code |
| [Configuration](docs/configuration.md) | Every environment variable |
| [Production](docs/production.md) | TLS, security, backups, updates |
| [API reference](docs/api.md) | REST and WebSocket; the OpenAPI spec is at `/api/openapi.json` |
| [Architecture](docs/architecture.md) | How it works inside |
| [Embedding](docs/EMBED.md) | Use it inside another dashboard |
| [Roadmap](docs/ROADMAP.md) | What is next |
| [Changelog](CHANGELOG.md) | What changed |

## Contributing

New contributors are welcome. [Find an open task](https://github.com/HiAi-gg/hiai-observe/issues?q=is%3Aissue%20is%3Aopen%20no%3Aassignee) or share a problem you hit in your own setup. For larger changes, describe your plan in an issue before writing code. See [the contributor guide](CONTRIBUTING.md) for tests and pull requests.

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
