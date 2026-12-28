/**
 * Add a "Demo shop" project with sample data, next to your own projects.
 *
 *   docker compose exec app bun dist/demo.js            create it and print its key
 *   docker compose exec app bun dist/demo.js --url URL  use a custom dashboard URL
 *   docker compose exec app bun dist/demo.js --remove   delete it
 *
 * The data tells one story. Release shop@2.4.0 looks up orders without closing
 * database connections. The pool runs dry, the lookup tool of the support agent
 * times out, and the agent retries with an ever longer prompt.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { generateIngestKey, hashApiKey } from "../src/lib/auth.js";
import { type Config, config } from "../src/lib/config.js";
import { db } from "../src/store/db.js";
import { deleteProjectData } from "../src/store/projects.js";
import {
  alerts,
  events,
  issues,
  logs,
  projects,
  releases,
  traces,
  uptimeChecks,
  uptimeMonitors,
} from "../src/store/schema.js";

const SLUG = "hiai-observe-demo";
const HOUR = 3_600_000;
const now = Date.now();
const hex = (bytes: number) => randomBytes(bytes).toString("hex");

/** Repeatable "random" numbers, so every demo looks the same. */
let state = 42;
function random(): number {
  state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
  return state / 2_147_483_648;
}
const between = (min: number, max: number) => Math.round(min + random() * (max - min));

type Span = typeof traces.$inferInsert;
type Log = typeof logs.$inferInsert;

async function insertAll<T>(rows: T[], insert: (part: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += 500) await insert(rows.slice(i, i + 500));
}

async function create() {
  const projectId = randomUUID();
  const apiKey = `ho_${randomUUID().replace(/-/g, "")}`;
  const { hash, prefix } = await hashApiKey(apiKey);
  await db.insert(projects).values({
    id: projectId,
    name: "Demo shop",
    slug: SLUG,
    apiKeyHash: hash,
    keyPrefix: prefix,
    ingestKey: generateIngestKey(),
  });

  const deployedAt = now - 5 * HOUR;
  await db.insert(releases).values([
    { projectId, version: "shop@2.3.9", deployedAt: new Date(now - 6 * 24 * HOUR) },
    { projectId, version: "shop@2.4.0", deployedAt: new Date(deployedAt) },
  ]);

  const spans: Span[] = [];
  const logRows: Log[] = [];

  const log = (at: number, level: string, message: string, traceId?: string, service = "api") =>
    logRows.push({
      projectId,
      containerId: `demo-${service}`,
      containerName: `shop-${service}`,
      stream: level === "error" ? "stderr" : "stdout",
      message,
      level,
      timestamp: new Date(at),
      traceId,
    });

  const span = (
    traceId: string,
    parentSpanId: string | null,
    name: string,
    start: number,
    durationMs: number,
    attributes: Record<string, unknown> = {},
    status = "ok",
  ) => {
    const spanId = hex(8);
    spans.push({
      projectId,
      traceId,
      spanId,
      parentSpanId,
      name,
      kind: name.startsWith("POST") || name.startsWith("GET") ? "SERVER" : "INTERNAL",
      status,
      startTime: new Date(start),
      endTime: new Date(start + durationMs),
      durationMs,
      attributes: { "service.name": "shop-api", ...attributes },
      createdAt: new Date(start + durationMs),
    });
    return spanId;
  };

  const modelCall = (
    traceId: string,
    parent: string,
    at: number,
    model: string,
    input: number,
    output: number,
  ) => {
    const duration = 700 + output * 12;
    span(traceId, parent, `chat ${model}`, at, duration, {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": model.startsWith("claude") ? "anthropic" : "openai",
      "gen_ai.request.model": model,
      "gen_ai.usage.input_tokens": String(input),
      "gen_ai.usage.output_tokens": String(output),
    });
    return duration;
  };

  /** One reply of the support agent. Returns the trace and the time of the last failure. */
  const supportReply = (start: number, failures: number) => {
    const traceId = hex(16);
    const order = between(10_200, 10_900);
    const steps: Array<(parent: string) => void> = [];
    let at = start + 40;
    let prompt = between(5_200, 6_800);
    let lastFailure = start;

    for (let attempt = 0; attempt <= failures; attempt++) {
      const [callAt, input, output] = [at, prompt, between(90, 160)];
      steps.push((p) => modelCall(traceId, p, callAt, "claude-opus-5-6", input, output));
      at += 700 + output * 12 + 15;
      const failed = attempt < failures;
      const toolAt = at;
      const toolMs = failed ? 10_000 : between(60, 180);
      steps.push((p) =>
        span(
          traceId,
          p,
          "tool lookup_order",
          toolAt,
          toolMs,
          { "mastra.tool": "lookup_order", "order.id": String(order) },
          failed ? "error" : "ok",
        ),
      );
      at += toolMs + 10;
      if (failed) {
        lastFailure = at;
        log(
          at - 20,
          "warn",
          "db pool exhausted: 20/20 connections in use, 14 waiting; oldest checked out by orders/lookup.ts",
          traceId,
        );
        log(at, "error", `lookup_order timed out after 10000 ms (order ${order})`, traceId);
        // The agent adds the failure and the full tool list to the next prompt.
        prompt += between(21_000, 26_000);
      }
    }
    const [answerAt, input, output] = [at, prompt + 900, between(220, 420)];
    steps.push((p) => modelCall(traceId, p, answerAt, "claude-opus-5-6", input, output));
    at += 700 + output * 12;

    const agentError = failures > 0 ? "error" : "ok";
    const root = span(traceId, null, "POST /support/reply", start, at - start + 20, {
      "mastra.workflow": "support-reply",
      "http.route": "/support/reply",
    });
    const agent = span(
      traceId,
      root,
      "agent support-agent",
      start + 20,
      at - start - 20,
      { "mastra.agent": "support-agent" },
      agentError,
    );
    for (const step of steps) step(agent);
    log(at + 20, "info", `POST /support/reply 200 ${at - start} ms`, traceId);
    return { traceId, lastFailure, order };
  };

  /** Healthy work: search answers and product texts. */
  const smallJob = (start: number, workflow: string, agentName: string, model: string) => {
    const traceId = hex(16);
    const output = between(120, 500);
    const duration = 700 + output * 12;
    const root = span(traceId, null, `workflow ${workflow}`, start, duration + 90, {
      "mastra.workflow": workflow,
    });
    const agent = span(traceId, root, `agent ${agentName}`, start + 20, duration + 50, {
      "mastra.agent": agentName,
    });
    modelCall(traceId, agent, start + 40, model, between(900, 4_000), output);
  };

  // A week of normal traffic, then the release.
  for (let hour = 7 * 24; hour > 5; hour -= 3) {
    supportReply(now - hour * HOUR + between(0, HOUR), 0);
    smallJob(now - hour * HOUR + between(0, HOUR), "product-text", "copywriter", "gpt-6.2-sol");
    smallJob(
      now - hour * HOUR + between(0, HOUR),
      "search-answer",
      "search-agent",
      "claude-haiku-5-5",
    );
  }
  const failing: ReturnType<typeof supportReply>[] = [];
  for (let i = 0; i < 28; i++) {
    const start = deployedAt + 15 * 60_000 + i * 9.8 * 60_000;
    failing.push(supportReply(start, 3 + (i % 3)));
  }
  log(deployedAt, "info", "shop@2.4.0 started, commit 7c1e0fa: look up orders in one transaction");
  for (let minutes = 0; minutes < 24 * 60; minutes += 12) {
    log(now - minutes * 60_000, "info", `GET /products 200 ${between(12, 60)} ms`);
    if (minutes % 60 === 0)
      log(now - minutes * 60_000, "info", "job sync-stock done", undefined, "worker");
  }

  type Frame = {
    function: string;
    filename: string;
    lineno: number;
    colno: number;
    inApp: boolean;
  };
  const addIssue = async (options: {
    type: string;
    message: string;
    frames: Frame[];
    contextLine?: string;
    status?: string;
    level?: string;
    release: string;
    times: Array<{ at: number; traceId?: string; tags?: Record<string, string> }>;
    metadata?: Record<string, unknown>;
  }) => {
    const top = options.frames.at(-1);
    const times = [...options.times].sort((a, b) => a.at - b.at);
    const first = times[0];
    const last = times.at(-1);
    if (!top || !first || !last) return;
    const [issue] = await db
      .insert(issues)
      .values({
        projectId,
        title: `${options.type}: ${options.message}`,
        type: "exception",
        fingerprint: [options.type, top.function, top.filename].join("::"),
        status: options.status ?? "unresolved",
        count: times.length,
        firstSeen: new Date(first.at),
        lastSeen: new Date(last.at),
        environment: "production",
        metadata: { lastMessage: options.message, ...options.metadata },
      })
      .returning({ id: issues.id });
    const frames = options.frames.map((frame) =>
      frame === top ? { ...frame, contextLine: options.contextLine } : frame,
    );
    await db.insert(events).values(
      times.map(({ at, traceId, tags }) => ({
        projectId,
        issueId: issue?.id,
        message: options.message,
        exceptionType: options.type,
        stackTrace: JSON.stringify(frames),
        level: options.level ?? "error",
        tags: { release: options.release, ...tags },
        context: { release: options.release, environment: "production" },
        fingerprint: hex(16),
        sdk: "sentry.javascript.node@10.30.0",
        environment: "production",
        traceId,
        createdAt: new Date(at),
      })),
    );
  };
  const frame = (fn: string, filename: string, lineno: number, colno: number, inApp = true) => ({
    function: fn,
    filename,
    lineno,
    colno,
    inApp,
  });

  await addIssue({
    type: "ToolTimeoutError",
    message: "lookup_order timed out after 10000 ms",
    contextLine: "    const client = await pool.connect(); // never released",
    frames: [
      frame("handle", "node_modules/hono/dist/hono-base.js", 301, 12, false),
      frame("replyToTicket", "src/support/reply.ts", 48, 20),
      frame("runTool", "src/agents/support-agent.ts", 91, 24),
      frame("lookupOrder", "src/orders/lookup.ts", 17, 32),
    ],
    release: "shop@2.4.0",
    times: failing.map((run) => ({
      at: run.lastFailure,
      traceId: run.traceId,
      tags: { order: String(run.order) },
    })),
  });
  await addIssue({
    type: "TypeError",
    message: "Cannot read properties of null (reading 'currency')",
    contextLine: "  return format(cart.total, cart.region.currency);",
    frames: [
      frame("renderCart", "src/cart/page.ts", 22, 10),
      frame("formatTotal", "src/cart/total.ts", 9, 41),
    ],
    release: "shop@2.3.9",
    times: Array.from({ length: 9 }, (_, i) => ({ at: now - (4 + i * 13) * HOUR })),
    metadata: { reopenCount: 1, reopenedAt: new Date(now - 4 * HOUR).toISOString() },
  });
  await addIssue({
    type: "RateLimitError",
    message: "429 from the model provider, retry after 12 s",
    level: "warning",
    frames: [
      frame("create", "node_modules/openai/client.mjs", 402, 15, false),
      frame("describeProduct", "src/agents/copywriter.ts", 33, 18),
    ],
    status: "ignored",
    release: "shop@2.3.9",
    times: Array.from({ length: 14 }, (_, i) => ({ at: now - (7 + i * 9) * HOUR })),
  });
  await addIssue({
    type: "ValidationError",
    message: "postcode is required",
    frames: [frame("parseAddress", "src/checkout/address.ts", 57, 11)],
    status: "resolved",
    release: "shop@2.3.9",
    times: Array.from({ length: 5 }, (_, i) => ({ at: now - (60 + i * 17) * HOUR })),
  });

  await insertAll(spans, (rows) => db.insert(traces).values(rows));
  await insertAll(logRows, (rows) => db.insert(logs).values(rows));

  // Paused, so that the demo never calls or notifies anyone.
  for (const [name, path, base] of [
    ["Shop API", "health", 45],
    ["Storefront", "", 120],
  ] as const) {
    const [monitor] = await db
      .insert(uptimeMonitors)
      .values({
        projectId,
        name: `${name} (demo, paused)`,
        url: `https://shop.example.com/${path}`,
        intervalSeconds: 600,
        active: false,
      })
      .returning({ id: uptimeMonitors.id });
    if (!monitor) continue;
    const checks = Array.from({ length: 48 * 6 }, (_, i) => {
      const slow = name === "Shop API" && i < 29;
      const success = !(slow && i % 9 === 4);
      return {
        monitorId: monitor.id,
        statusCode: success ? 200 : 503,
        responseTimeMs: slow ? between(900, 2_600) : between(base, base * 2),
        success,
        error: success ? null : "HTTP 503",
        checkedAt: new Date(now - i * 600_000),
      };
    });
    await db.insert(uptimeChecks).values(checks);
  }
  await db.insert(alerts).values({
    projectId,
    name: "AI cost above $5 a day (demo, off)",
    severity: "warning",
    condition: { type: "ai_cost", operator: "gt", threshold: 5, duration: 86_400 },
    channels: [{ type: "email", target: "oncall@example.com" }],
    isActive: false,
    cooldownSeconds: 3_600,
  });

  const url = resolveDemoUrl(process.argv, config);
  console.log(`
Demo shop is ready.

  Dashboard   ${url} (sign in with the key below)
  Key         ${apiKey}

Ask your coding agent:

  claude mcp add --transport http observe-demo ${url}/api/mcp \\
    --header "Authorization: Bearer ${apiKey}"
  claude "Support replies got slow and expensive today. What broke, why, and what did it cost?"

Remove the demo with --remove. Your other projects are not affected.
`);
}

export function resolveDemoUrl(
  argv: readonly string[],
  cfg: Pick<Config, "PORT" | "BETTER_AUTH_URL">,
): string {
  const eqFlag = argv.find((arg) => arg.startsWith("--url="));
  if (eqFlag) {
    const value = eqFlag.slice("--url=".length).replace(/\/+$/, "");
    if (value && !value.startsWith("--")) return value;
  }
  const idx = argv.indexOf("--url");
  if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith("--")) {
    return argv[idx + 1].replace(/\/+$/, "");
  }
  if (cfg.BETTER_AUTH_URL !== "http://localhost:8001") {
    return cfg.BETTER_AUTH_URL.replace(/\/+$/, "");
  }
  return `http://localhost:${cfg.PORT}`;
}

async function main() {
  const [existing] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.slug, SLUG))
    .limit(1);
  const remove = process.argv.includes("--remove");
  if (existing) {
    // Running it again gives fresh dates and a new key.
    await deleteProjectData(existing.id);
    if (remove) console.log("Demo shop removed.");
  } else if (remove) {
    console.log("There is no demo project.");
  }
  if (!remove) await create();
}

if (import.meta.main) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Demo failed:", err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
