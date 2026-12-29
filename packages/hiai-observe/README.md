# @hiai-gg/hiai-observe

Client SDK, CLI, MCP server, and Mastra exporter for
[HiAi Observe](https://github.com/HiAi-gg/hiai-observe) — self-hosted monitoring
that your coding agent can query: errors, LLM traces and cost, logs, uptime and servers.

Works on **Node 18 or newer** and Bun.

```bash
npm install @hiai-gg/hiai-observe      # library
npx @hiai-gg/hiai-observe dashboard    # command line, no install
```

The commands, the MCP server and the host agent read two variables:

| Variable               | Default                 |                          |
| ---------------------- | ----------------------- | ------------------------ |
| `HIAI_OBSERVE_URL`     | `http://localhost:8001` | Address of your instance |
| `HIAI_OBSERVE_API_KEY` | none                    | Project key (`ho_…`)     |

## Agent Skills and plugins

Use the [Claude Code or Codex plugin](https://github.com/HiAi-gg/hiai-observe#claude-code-and-codex-plugins) for LLM observability, error tracking and LLM cost analysis. Both include the skill and the MCP server.

For Cursor, GitHub Copilot, Gemini CLI, OpenCode and other [skills.sh](https://skills.sh/docs) clients, install the skill and configure the CLI or MCP server separately.

```bash
npx skills add HiAi-gg/hiai-observe --skill hiai-observe
# Start the stdio server with the variables above.
npx -y @hiai-gg/hiai-observe mcp
```

## 1. Command line: `hiai-observe`

```bash
hiai-observe dashboard
hiai-observe issues --status unresolved
hiai-observe trace <traceId>
hiai-observe ai-cost --group-by model
hiai-observe logs --search ECONNREFUSED --level error
hiai-observe sourcemaps upload dist --release shop@1.0.0
```

Add `--json` for machine-readable output and `--help` for all commands.

`hiai-observe doctor` needs no server and no key. It checks the Skills, MCP settings and plugins
of Codex and Claude Code on your machine:

```bash
hiai-observe doctor                        # your home folder and the current project
hiai-observe doctor --root ./project --json
hiai-observe doctor --upload --environment dev-01   # send codes and counts to your Observe
```

It only reads files, and only `--upload` sends something: codes, counts and keyed hashes, no names, paths or contents. See [Agent Health](https://github.com/HiAi-gg/hiai-observe/blob/main/docs/agent-health.md).

## 2. MCP server: `hiai-observe-mcp`

Lets a coding agent query Observe: 21 read-only tools for issues, traces, AI cost, logs, uptime and hosts.

```json
{
  "mcpServers": {
    "hiai-observe": {
      "command": "npx",
      "args": ["-y", "-p", "@hiai-gg/hiai-observe", "hiai-observe-mcp"],
      "env": { "HIAI_OBSERVE_URL": "http://localhost:8001", "HIAI_OBSERVE_API_KEY": "ho_your_key" }
    }
  }
}
```

`HIAI_OBSERVE_MCP_WRITE=true` adds a tool that resolves, ignores or reopens issues.

Clients with HTTP support can use `/api/mcp` on your instance instead. There are also plugins for Claude Code and Codex: see the [guide](https://github.com/HiAi-gg/hiai-observe/blob/main/docs/integration.md#mcp).

## 3. TypeScript client

```ts
import { HiaiClient } from "@hiai-gg/hiai-observe";

const observe = new HiaiClient({ baseUrl: "http://localhost:8001", apiKey: "ho_your_key" });
const { data: issues } = await observe.issues.list({ status: "unresolved" });
```

## 4. Mastra exporter

`HiaiObserveExporter` implements Mastra 1.16+'s `ObservabilityExporter`
interface (it extends `BaseExporter` from `@mastra/observability`), so it can be
passed straight into an `Observability` config — no adapter shim required.

`@mastra/core` and `@mastra/observability` are **peer dependencies** (only
needed when you use the exporter; the SDK/CLI/MCP entry points work without them).

```bash
npm install @mastra/core @mastra/observability
```

```ts
import { Mastra } from "@mastra/core";
import { Observability } from "@mastra/observability";
import { HiaiObserveExporter } from "@hiai-gg/hiai-observe/mastra";

const observability = new Observability({
  configs: {
    default: {
      serviceName: "my-app",
      exporters: [
        new HiaiObserveExporter({
          endpoint: "http://localhost:8001",
          apiKey: process.env.HIAI_OBSERVE_API_KEY,
          // optional: serviceName, batchSize, flushInterval, timeout, maxRetries,
          // and the standard BaseExporter options (logger, logLevel, customSpanFormatter)
        }),
      ],
    },
  },
});

new Mastra({ observability /* agents, workflows, ... */ });
```

The exporter receives Mastra's `TracingEvent`s, buffers completed
(`SPAN_ENDED`) spans, and flushes them in batches to `POST /v1/traces` with
retry + exponential backoff. It converts Mastra `ExportedSpan`s into the OTLP
shape HiAi Observe ingests (Date → nanosecond strings, typed attribute values,
error → `ERROR` status).

## 5. Host agent: `hiai-observe-agent` (Bun, Linux)

Reports CPU, memory, disk and load of a host every 30 seconds. `HOST_ID` sets its name and `INTERVAL` the period in seconds.

```bash
HIAI_OBSERVE_URL=http://observe.example.com HIAI_OBSERVE_API_KEY=ho_your_key \
  bunx --bun -p @hiai-gg/hiai-observe hiai-observe-agent
```

When the local Docker socket is readable, the agent also reports running container IDs,
names, status, CPU percentage and memory in MiB. It reads only the container list and
stats via `/var/run/docker.sock`. A missing or restricted socket leaves host reporting
enabled. **Docker socket access is effectively root access**, even with a read-only
socket mount. Do not grant the agent Docker access solely for host metrics.

It needs the Bun runtime. Everything else in this package also runs on Node.

## License

MIT
