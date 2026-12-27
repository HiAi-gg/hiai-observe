# Integration guide

This guide shows how to send data to HiAi Observe and how to read it back from code, a shell or a coding agent.

The examples use a local instance at `http://localhost:8001` and the key `ho_your_key`. To start an instance, see the [quick start](../README.md#quick-start).

- [Projects and keys](#projects-and-keys)
- [Sentry SDKs](#sentry-sdks)
- [OpenTelemetry](#opentelemetry)
- [Mastra](#mastra)
- [Claude Code telemetry](#claude-code-telemetry)
- [Hosts and containers](#hosts-and-containers)
- [MCP](#mcp)
- [Command line](#command-line)
- [TypeScript client](#typescript-client)
- [Troubleshooting](#troubleshooting)

## Projects and keys

`HIAI_OBSERVE_API_KEY` in `.env` creates a `Default` project with that key at startup. Create a separate project for each app:

```bash
docker compose exec app bun dist/gen-key.js "My App"   # Docker
bun run gen-key "My App"                               # from source
```

The command prints the key once. The server stores only its hash. You can also create projects with `POST /api/projects` and the `ADMIN_API_KEY`, or in **Settings** when you are signed in with an account.

Send the key as `Authorization: Bearer ho_your_key` or `X-Api-Key: ho_your_key`. It reads and writes one project.

Check that it works:

```bash
curl -H "Authorization: Bearer ho_your_key" http://localhost:8001/api/dashboard
```

## Sentry SDKs

Change the DSN. Put the key where the public key goes. SDKs require a project number at the end; Observe ignores it, because the key already names the project.

```ts
import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: "http://ho_your_key@localhost:8001/1",
  environment: "production",
  release: "shop@1.0.0",
  tracesSampleRate: 1,
  enableLogs: true,
});
```

```python
import sentry_sdk

sentry_sdk.init(
    dsn="http://ho_your_key@localhost:8001/1",
    environment="production",
    release="shop@1.0.0",
    traces_sample_rate=1.0,
)
```

| Sentry data | In Observe |
|---|---|
| Errors and messages | Issues and events |
| Transactions and spans | Traces |
| Structured logs | Logs |
| Replays, profiles, sessions, check-ins, attachments | Accepted and dropped |

Events with the same exception type and the same first in-app frame form one issue. Use [fingerprint rules](api.md#fingerprint-rules-b9) to group them differently.

### Browser

The key in a DSN can also read the project's data, so do not put it in a browser bundle. Give the browser a placeholder DSN and send events through your backend:

```ts
// browser
import * as Sentry from "@sentry/browser";

Sentry.init({ dsn: "https://browser@example.com/1", tunnel: "/monitoring" });
```

```ts
// backend: any framework with Request and Response
export async function monitoring(request: Request) {
  const { status } = await fetch("http://localhost:8001/api/1/envelope", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.HIAI_OBSERVE_API_KEY}`,
      "Content-Type": "application/x-sentry-envelope",
    },
    body: await request.arrayBuffer(),
  });
  return new Response(null, { status });
}
```

Limit the size and rate of this route, because anyone can call it.

## OpenTelemetry

Observe accepts OTLP over HTTP: `/v1/traces`, `/v1/metrics` and `/v1/logs`, as JSON or protobuf, plain or compressed (gzip, deflate, br, zstd). It does not accept OTLP over gRPC.

Most SDKs and auto-instrumentations read these variables:

```bash
export OTEL_SERVICE_NAME=my-app
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:8001
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer ho_your_key"
```

Python reads header values as URL-encoded. There, write `Authorization=Bearer%20ho_your_key`.

### Node.js

```ts
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { NodeSDK } from "@opentelemetry/sdk-node";

const headers = { Authorization: `Bearer ${process.env.HIAI_OBSERVE_API_KEY}` };
const url = (signal: string) => `http://localhost:8001/v1/${signal}`;

const sdk = new NodeSDK({
  serviceName: "my-app",
  traceExporter: new OTLPTraceExporter({ url: url("traces"), headers }),
  metricReaders: [
    new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: url("metrics"), headers }),
    }),
  ],
  logRecordProcessors: [
    new BatchLogRecordProcessor({
      exporter: new OTLPLogExporter({ url: url("logs"), headers }),
    }),
  ],
});

sdk.start();
```

`BatchLogRecordProcessor` takes an options object in current OpenTelemetry releases. Older ones take the exporter itself.

### Python

```python
from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

provider = TracerProvider()
provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(
    endpoint="http://localhost:8001/v1/traces",
    headers={"Authorization": "Bearer ho_your_key"},
)))
trace.set_tracer_provider(provider)
```

### Go

```go
exporter, err := otlptracehttp.New(ctx,
    otlptracehttp.WithEndpoint("localhost:8001"),
    otlptracehttp.WithInsecure(),
    otlptracehttp.WithHeaders(map[string]string{"Authorization": "Bearer ho_your_key"}),
)
```

### Model calls, tokens and cost

Observe reads the [OpenTelemetry GenAI attributes](https://opentelemetry.io/docs/specs/semconv/gen-ai/) from any span, whichever library writes them:

| Attribute | Example |
|---|---|
| `gen_ai.request.model` or `gen_ai.response.model` | `claude-opus-5-6` |
| `gen_ai.usage.input_tokens` | `1200` |
| `gen_ai.usage.output_tokens` | `340` |

Cost comes from a built-in table of public list prices. Add or replace prices with [`MODEL_PRICING`](configuration.md#external-integrations), in USD per million tokens.

A log record sent inside a span carries its trace ID. Open a trace to see its logs.

## Mastra

```bash
npm install @hiai-gg/hiai-observe @mastra/core @mastra/observability
```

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

Workflow runs, steps, agents, tool calls and model calls appear under **Traces**, with separate pages for agents, workflows and models.

## Claude Code telemetry

Claude Code can report its own sessions over OpenTelemetry:

```bash
export CLAUDE_CODE_ENABLE_TELEMETRY=1
export CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1   # adds traces
export OTEL_METRICS_EXPORTER=otlp
export OTEL_LOGS_EXPORTER=otlp
export OTEL_TRACES_EXPORTER=otlp
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:8001
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer ho_your_key"
```

You get model calls with tokens and duration, session cost and tool events. Claude Code includes the user's email and account identifiers, so treat this project as personal data. [Its documentation](https://code.claude.com/docs/en/monitoring-usage) lists what it sends.

## Hosts and containers

Observe reads the containers and resources of its own host through the Docker socket. For every other host, run the agent there. It needs [Bun](https://bun.sh) and Linux:

```bash
HIAI_OBSERVE_URL=http://observe.example.com HIAI_OBSERVE_API_KEY=ho_your_key \
  bunx --bun -p @hiai-gg/hiai-observe hiai-observe-agent
```

It reports CPU, memory, disk and load every 30 seconds. `HOST_ID` sets the name and `INTERVAL` the period in seconds. To send containers and GPUs too, post them yourself: see the [agent protocol](agent-protocol.md).

## MCP

Coding agents can query Observe through 21 read-only tools.

| Way | Use it when |
|---|---|
| HTTP, `/api/mcp` on your instance | The agent can reach the server. Nothing to install |
| Plugin for Claude Code or Codex | You also want the skill that tells the agent when to check Observe |
| `npx` server over stdio | The client has no HTTP transport, or you want the write tool |

### Claude Code

```bash
claude plugin marketplace add HiAi-gg/hiai-observe
claude plugin install hiai-observe@hiai-observe
```

Or without the plugin:

```bash
claude mcp add --transport http hiai-observe http://localhost:8001/api/mcp \
  --header "Authorization: Bearer ho_your_key"
```

### Codex

```bash
codex plugin marketplace add HiAi-gg/hiai-observe
codex plugin add hiai-observe@hiai-observe
```

The plugin reads `HIAI_OBSERVE_URL` and `HIAI_OBSERVE_API_KEY` from the environment that starts Codex. Or add the server to `~/.codex/config.toml`:

```toml
[mcp_servers.hiai-observe]
url = "http://localhost:8001/api/mcp"
bearer_token_env_var = "HIAI_OBSERVE_API_KEY"
```

### Cursor and other clients

```json
{
  "mcpServers": {
    "hiai-observe": {
      "url": "http://localhost:8001/api/mcp",
      "headers": { "Authorization": "Bearer ho_your_key" }
    }
  }
}
```

Over stdio:

```json
{
  "mcpServers": {
    "hiai-observe": {
      "command": "npx",
      "args": ["-y", "-p", "@hiai-gg/hiai-observe", "hiai-observe-mcp"],
      "env": {
        "HIAI_OBSERVE_URL": "http://localhost:8001",
        "HIAI_OBSERVE_API_KEY": "ho_your_key"
      }
    }
  }
}
```

### Tools

| Area | Tools |
|---|---|
| Overview | `observe_dashboard`, `observe_search` |
| Errors | `observe_list_issues`, `observe_get_issue`, `observe_list_events` |
| AI and traces | `observe_ai_cost`, `observe_list_traces`, `observe_get_trace` |
| Logs | `observe_search_logs`, `observe_log_stats` |
| Uptime and hosts | `observe_uptime`, `observe_infrastructure`, `observe_get_badge` |
| Operations | `observe_alerts`, `observe_list_incidents`, `observe_get_maintenance`, `observe_list_releases`, `observe_get_notifications` |
| Other | `observe_list_team`, `observe_list_saved_searches`, `observe_export` |

`HIAI_OBSERVE_MCP_WRITE=true` adds `observe_update_issue` to the stdio server and the plugins. It resolves, ignores or reopens an issue. The HTTP endpoint never offers it.

Error messages and logs come from your apps and their users. An agent that reads them can meet text that looks like instructions. Keep the write tool off for agents that act without review.

## Command line

```bash
export HIAI_OBSERVE_URL=http://localhost:8001
export HIAI_OBSERVE_API_KEY=ho_your_key

npx @hiai-gg/hiai-observe dashboard
npx @hiai-gg/hiai-observe issues --status unresolved
npx @hiai-gg/hiai-observe ai-cost --group-by model --json
npx @hiai-gg/hiai-observe logs --search ECONNREFUSED --level error
```

Commands: `dashboard`, `issues`, `issue <id>`, `ai-cost`, `traces`, `trace <traceId>`, `uptime`, `logs`, `infra`, `alerts`, `health`. Add `--json` for machine-readable output and `--help` for all options.

## TypeScript client

```ts
import { HiaiClient } from "@hiai-gg/hiai-observe";

const observe = new HiaiClient({
  baseUrl: "http://localhost:8001",
  apiKey: process.env.HIAI_OBSERVE_API_KEY,
});
const { data: issues } = await observe.issues.list({ status: "unresolved" });
```

For other languages, generate a client from the OpenAPI spec at `/api/openapi.json`.

## Troubleshooting

**401 Unauthorized.** The key is missing or unknown. Check it with the `curl` command in [Projects and keys](#projects-and-keys).

**403 Forbidden.** The request names a project that the key does not belong to. Leave out `projectId`.

**No traces.** Use OTLP over HTTP, not gRPC (port 4317 will not answer). If your SDK takes a full URL, end it with `/v1/traces`. Set the exporter's log level to debug to see the response.

**No cost for a model.** The model is not in the price table. Add it to `MODEL_PRICING`.

**Infrastructure says Docker is unavailable.** With Compose, check `docker compose ps docker-socket-proxy`. Without it, mount the socket or set `DOCKER_SOCKET`.

**Live logs disconnect.** Your reverse proxy must pass WebSocket upgrades for `/ws/logs`. See [production](production.md#4-tls-and-reverse-proxy).

**A monitor for an internal address fails.** Private and loopback addresses are blocked. Allow exact ones with [`OBSERVE_INTERNAL_MONITOR_ORIGINS`](configuration.md#security--auth).
