#!/usr/bin/env node
/** `hiai-observe` command-line client. Reads data, and uploads source maps. */
import { readdir, readFile } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { HiaiClient, HiaiError } from "./client.js";

const BASE_URL = (process.env.HIAI_OBSERVE_URL ?? "http://localhost:8001").replace(/\/$/, "");
const API_KEY = process.env.HIAI_OBSERVE_API_KEY ?? "";

const argv = process.argv.slice(2).filter((arg) => arg !== "--json");
const IS_JSON = process.argv.includes("--json");
const client = new HiaiClient({ baseUrl: BASE_URL, apiKey: API_KEY });

type Cell = string | number;
type Column<T> = [header: string, width: number, cell: (row: T) => Cell];

function flag(name: string): string | undefined {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

function limit(fallback: number): number {
  const value = Number.parseInt(flag("--limit") ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Endpoints the typed client does not cover. */
async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${API_KEY}` },
  });
  if (!res.ok) throw new HiaiError(`${path} failed`, res.status, await res.text());
  return (await res.json()) as T;
}

function pad(value: Cell, width: number): string {
  const text = String(value).replace(/\s+/g, " ");
  return text.length > width ? `${text.slice(0, width - 1)}…` : text.padEnd(width);
}

function table<T>(rows: T[], columns: Array<Column<T>>): void {
  if (rows.length === 0) {
    console.log("(no data)");
    return;
  }
  const line = (cells: string[]) => console.log(cells.join("  ").trimEnd());
  line(columns.map(([header, width]) => pad(header, width)));
  line(columns.map(([, width]) => "-".repeat(width)));
  for (const row of rows) line(columns.map(([, width, cell]) => pad(cell(row), width)));
}

function fields(entries: Array<[string, Cell]>): void {
  for (const [name, value] of entries) console.log(`${pad(`${name}:`, 19)} ${value}`);
}

function date(iso: string | null | undefined): string {
  const value = new Date(iso ?? "");
  return Number.isNaN(value.getTime()) ? "-" : value.toISOString().slice(0, 19).replace("T", " ");
}

const percent = (value: number | null | undefined) =>
  value === null || value === undefined ? "-" : `${Number(value).toFixed(1)}%`;

/** Run a request, then print it as JSON or hand it to the formatter. */
async function show<T>(request: Promise<T>, print: (data: T) => void): Promise<void> {
  const data = await request;
  if (IS_JSON) console.log(JSON.stringify(data, null, 2));
  else print(data);
}

function requireArg(usage: string): string {
  const value = argv[1];
  if (!value || value.startsWith("--")) throw new Error(`Usage: hiai-observe ${usage}`);
  return value;
}

/** Stack traces are stored as a JSON list of frames, oldest call first. */
function printStack(stackTrace: string | null | undefined): void {
  if (!stackTrace) return;
  console.log("\nStack trace (most recent call first):");
  try {
    const frames = JSON.parse(stackTrace) as Array<{
      function?: string;
      filename?: string;
      lineno?: number;
    }>;
    for (const frame of frames.reverse()) {
      console.log(
        `  at ${frame.function ?? "?"} (${frame.filename ?? "?"}:${frame.lineno ?? "?"})`,
      );
    }
  } catch {
    console.log(stackTrace);
  }
}

interface Host {
  hostId: string;
  osName?: string;
  coreCount?: number;
  uptimeSeconds?: number;
}
interface Container {
  name: string;
  status: string;
  cpu_percent?: number;
  memory_usage_mb?: number;
}
interface Gpu {
  name?: string;
}

async function findMaps(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const found = await Promise.all(
    entries.map((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "node_modules" ? [] : findMaps(path);
      return entry.isFile() && /\.[cm]?js\.map$/.test(entry.name) ? [path] : [];
    }),
  );
  return found.flat();
}

async function uploadMap(projectId: string, release: string, name: string, path: string) {
  const content = await readFile(path);
  for (let attempt = 1; ; attempt++) {
    const form = new FormData();
    form.set("release", release);
    form.set("name", name);
    form.set("file", new Blob([content], { type: "application/json" }), basename(path));
    const res = await fetch(`${BASE_URL}/api/sourcemaps/${projectId}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${API_KEY}` },
      body: form,
    });
    if (res.ok) return;
    if (res.status !== 429 || attempt === 5) {
      throw new HiaiError(`Upload of ${name} failed`, res.status, await res.text());
    }
    const seconds = Number(res.headers.get("retry-after")) || 5;
    await new Promise((resolve) => setTimeout(resolve, Math.min(seconds, 60) * 1000));
  }
}

const commands: Record<string, () => Promise<void>> = {
  sourcemaps: async () => {
    const usage = "Usage: hiai-observe sourcemaps upload <folder> --release <release>";
    const [, action, dir] = argv;
    const release = flag("--release");
    if (action !== "upload" || !dir || dir.startsWith("--") || !release) throw new Error(usage);
    const projectId = flag("--project") ?? (await client.projects.list()).projects[0]?.id;
    if (!projectId) throw new Error("No project found. Pass --project <id>.");
    const maps = await findMaps(dir);
    if (maps.length === 0) throw new Error(`No .js.map files in ${dir}`);
    const names = maps.map((path) => relative(dir, path).split(sep).join("/").slice(0, -4));
    for (const [index, path] of maps.entries()) {
      await uploadMap(projectId, release, names[index] ?? "", path);
      if (!IS_JSON) console.log(`uploaded ${names[index]}`);
    }
    if (IS_JSON) console.log(JSON.stringify({ release, uploaded: names }, null, 2));
    else console.log(`${maps.length} source maps for ${release}`);
  },

  dashboard: () =>
    show(client.dashboard.get(), (d) => {
      fields([
        ["Errors (24h)", d.errorCount24h],
        ["Traces (24h)", d.traceCount24h],
        ["Uptime", percent(d.uptimePercent)],
        ["Active containers", d.activeContainers],
        ["Active alerts", d.alertCount],
      ]);
      console.log("\nRecent issues:");
      table(d.recentIssues, [
        ["ID", 36, (i) => i.id],
        ["Title", 44, (i) => i.title],
        ["Status", 10, (i) => i.status],
        ["Count", 6, (i) => i.count],
      ]);
    }),

  issues: () =>
    show(
      client.issues.list({
        status: flag("--status"),
        level: flag("--level"),
        search: flag("--search"),
        limit: limit(20),
      }),
      ({ data, total }) => {
        console.log(`Issues (${data.length} of ${total}):`);
        table(data, [
          ["ID", 36, (i) => i.id],
          ["Title", 44, (i) => i.title],
          ["Status", 10, (i) => i.status],
          ["Count", 6, (i) => i.count],
          ["Last seen (UTC)", 19, (i) => date(i.lastSeen)],
        ]);
      },
    ),

  issue: () =>
    show(client.issues.get(requireArg("issue <issue id>")), (issue) => {
      fields([
        ["ID", issue.id],
        ["Title", issue.title],
        ["Status", issue.status],
        ["Count", issue.count],
        ["First seen (UTC)", date(issue.firstSeen)],
        ["Last seen (UTC)", date(issue.lastSeen)],
      ]);
      const trace = issue.events.find((e) => e.traceStored)?.traceId;
      if (trace) fields([["Trace", trace]]);
      printStack(issue.events[0]?.stackTrace);
      console.log("\nRecent events:");
      table(issue.events.slice(0, 5), [
        ["Time (UTC)", 19, (e) => date(e.createdAt)],
        ["Level", 7, (e) => e.level],
        ["Message", 80, (e) => e.message ?? "-"],
      ]);
    }),

  "ai-cost": async () => {
    const groupBy = flag("--group-by") ?? "model";
    const projectId = flag("--project") ?? (await client.projects.list()).projects[0]?.id;
    if (!projectId) throw new Error("No project found. Pass --project <id>.");
    const query = new URLSearchParams({ projectId, groupBy });
    for (const name of ["from", "to"]) {
      const value = flag(`--${name}`);
      if (value) query.set(name, value);
    }
    type Usage = {
      groupKey: string;
      requestCount: number;
      totalTokens: number;
      estimatedCostUsd: number;
    };
    await show(get<{ tokenUsage: Usage[] }>(`/api/traces/stats?${query}`), ({ tokenUsage }) => {
      console.log(`AI cost by ${groupBy} (estimated from list prices):`);
      table(tokenUsage, [
        [groupBy, 30, (u) => u.groupKey],
        ["Calls", 7, (u) => u.requestCount],
        ["Tokens", 10, (u) => u.totalTokens],
        ["Cost", 10, (u) => `$${u.estimatedCostUsd.toFixed(4)}`],
      ]);
    });
  },

  traces: () =>
    show(
      client.traces.list({
        workflowName: flag("--workflow"),
        agentName: flag("--agent"),
        status: flag("--status"),
        limit: limit(20),
      }),
      ({ data, total }) => {
        console.log(`Spans (${data.length} of ${total}):`);
        table(data, [
          ["Trace ID", 32, (t) => t.traceId],
          ["Name", 40, (t) => t.name],
          ["Status", 7, (t) => t.status ?? "-"],
          ["Duration", 9, (t) => (t.durationMs == null ? "-" : `${t.durationMs}ms`)],
          ["Received (UTC)", 19, (t) => date(t.createdAt)],
        ]);
      },
    ),

  trace: () => {
    const path = `/api/traces/${encodeURIComponent(requireArg("trace <traceId>"))}`;
    type Span = { name: string; status?: string; durationMs?: number; startTime: string };
    return show(get<{ traceId: string; spans: Span[] }>(path), ({ traceId, spans }) => {
      console.log(`Trace ${traceId} (${spans.length} spans):`);
      table(spans, [
        ["Started (UTC)", 19, (s) => date(s.startTime)],
        ["Name", 50, (s) => s.name],
        ["Status", 7, (s) => s.status ?? "-"],
        ["Duration", 9, (s) => (s.durationMs == null ? "-" : `${s.durationMs}ms`)],
      ]);
    });
  },

  uptime: () =>
    show(Promise.all([client.monitors.list(), client.dashboard.get()]), ([list, dashboard]) => {
      const up = new Map(dashboard.monitorStatuses.map((m) => [m.id, m.isUp]));
      console.log(`Uptime monitors (${list.monitors.length}):`);
      table(list.monitors, [
        ["Name", 28, (m) => m.name],
        ["Type", 8, (m) => m.type],
        ["Status", 8, (m) => (!m.active ? "paused" : up.get(m.id) ? "up" : "down")],
        ["24h", 7, (m) => percent(m.uptime24h)],
        ["URL", 50, (m) => m.url],
      ]);
    }),

  logs: () => {
    const query = new URLSearchParams({ limit: String(limit(50)) });
    for (const [name, param] of [
      ["--search", "search"],
      ["--level", "level"],
      ["--container", "container"],
      ["--trace-id", "traceId"],
    ] as const) {
      const value = flag(name);
      if (value) query.set(param, value);
    }
    type Log = { timestamp: string; level?: string; containerName: string; message: string };
    return show(get<{ data: { logs: Log[] } }>(`/api/logs?${query}`), ({ data }) => {
      console.log(`Logs (${data.logs.length}):`);
      for (const log of data.logs) {
        const level = pad((log.level ?? "-").toLowerCase(), 5);
        console.log(
          `${date(log.timestamp)}  ${level}  ${pad(log.containerName, 20)}  ${log.message}`,
        );
      }
    });
  },

  infra: () =>
    show(
      Promise.all([
        get<{ hosts: Host[] }>("/api/infrastructure/hosts"),
        get<{ containers: Container[] }>("/api/infrastructure/containers"),
        get<{ gpus: Gpu[] }>("/api/infrastructure/gpu"),
      ]).then(([hosts, containers, gpus]) => ({ ...hosts, ...containers, ...gpus })),
      ({ hosts, containers, gpus }) => {
        console.log("Hosts:");
        table(hosts, [
          ["Host", 20, (h) => h.hostId],
          ["OS", 44, (h) => h.osName ?? "-"],
          ["Cores", 5, (h) => h.coreCount ?? "-"],
          ["Uptime", 10, (h) => `${((h.uptimeSeconds ?? 0) / 86_400).toFixed(1)}d`],
        ]);
        console.log("\nContainers:");
        table(containers, [
          ["Container", 36, (c) => c.name],
          ["Status", 10, (c) => c.status],
          ["CPU", 7, (c) => percent(c.cpu_percent)],
          ["Memory", 10, (c) => `${Math.round(c.memory_usage_mb ?? 0)} MB`],
        ]);
        if (gpus.length > 0) {
          console.log("\nGPUs:");
          table(gpus, [["Name", 40, (g) => g.name ?? "-"]]);
        }
      },
    ),

  alerts: () =>
    show(
      Promise.all([client.alerts.list(), client.alerts.history({ limit: limit(20) })]).then(
        ([rules, history]) => ({ rules: rules.items, history: history.items }),
      ),
      ({ rules, history }) => {
        const names = new Map(rules.map((rule) => [rule.id, rule.name]));
        console.log("Alert rules:");
        table(rules, [
          ["Name", 30, (r) => r.name],
          ["Severity", 8, (r) => r.severity],
          ["Condition", 32, ({ condition: c }) => `${c.type} ${c.operator} ${c.threshold}`],
          ["Active", 6, (r) => (r.isActive ? "yes" : "no")],
        ]);
        console.log("\nRecent history:");
        table(history, [
          ["Alert", 30, (h) => names.get(h.alertId) ?? h.alertId],
          ["Triggered (UTC)", 19, (h) => date(h.triggeredAt)],
          ["Resolved (UTC)", 19, (h) => date(h.resolvedAt)],
        ]);
      },
    ),

  health: () =>
    show(get<{ status: string; version?: string }>("/api/health"), (h) =>
      fields([
        ["Status", h.status],
        ["Version", h.version ?? "-"],
        ["URL", BASE_URL],
      ]),
    ),
};

const HELP = `
hiai-observe CLI — Thin command-line interface for HiAi Observe

Usage: hiai-observe <command> [options] [--json]

Commands:
  dashboard              24h overview: errors, uptime, containers, traces
  issues [opts]          List error-tracking issues
  issue <id>             Show full detail for one issue
  ai-cost [opts]         AI/LLM token usage and estimated cost
  traces [opts]          List recent spans
  trace <traceId>        Show every span of one trace
  uptime                 Uptime monitors and current status
  logs [opts]            Search container, OTLP and Sentry logs
  infra                  Host resources, containers, and GPU stats
  alerts [opts]          Alert rules and recent history
  health                 Quick connectivity check
  mcp                    Start the MCP server over stdio
  doctor [opts]          Check Skills, MCP settings and plugins on this machine
                         (needs no server, see hiai-observe doctor --help)
  sourcemaps upload <folder> --release <release>
                         Upload source maps, so that stack traces show your sources

Global flags:
  --json                 Output raw JSON instead of formatted tables
  --help, -h             Show this help

Issue options:
  --status <unresolved|resolved|ignored>
  --level <error|warning|info|debug>
  --search <text>
  --limit <n>            (default 20)

AI-cost options:
  --group-by <model|agent|workflow>  (default model)
  --from <ISO>
  --to <ISO>

Traces options:
  --workflow <name>
  --agent <name>
  --status <status>
  --limit <n>            (default 20)

Logs options:
  --search <text>
  --level <level>
  --container <name>
  --trace-id <hex32>
  --limit <n>            (default 50)

Alerts options:
  --limit <n>            (default 20)

Environment:
  HIAI_OBSERVE_URL       Base URL (default http://localhost:8001)
  HIAI_OBSERVE_API_KEY   Bearer API key

Examples:
  HIAI_OBSERVE_API_KEY=ho_... hiai-observe dashboard
  hiai-observe issues --status unresolved --limit 10
  hiai-observe issue <issue id>
  hiai-observe ai-cost --group-by workflow --from 2026-12-01
  hiai-observe logs --search "error" --level error --limit 20
`;

async function main(): Promise<void> {
  const name = argv[0];
  if (name === "mcp") {
    await import("./mcp.js");
    return;
  }
  // It works without a server and a key, and has its own exit codes.
  if (name === "doctor") {
    const { runDoctor } = await import("./doctor/index.js");
    process.exitCode = await runDoctor(process.argv.slice(3));
    return;
  }
  if (!name || name === "--help" || name === "-h") {
    console.log(HELP);
    return;
  }
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) {
    console.error(`Unknown command: ${name}. Run hiai-observe --help.`);
    process.exitCode = 1;
    return;
  }
  try {
    await command();
  } catch (err) {
    const message =
      err instanceof HiaiError ? `HTTP ${err.status}: ${err.message}` : (err as Error).message;
    if (IS_JSON) console.log(JSON.stringify({ error: message }, null, 2));
    else console.error(`Error: ${message}`);
    process.exitCode = 1;
  }
}

await main();
