/**
 * From a reported error to a readable issue, against a real database:
 * grouping, reopening, ingest keys, source maps, traces and cost alerts.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { Elysia } from "elysia";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type AlertCondition, checkCondition } from "../../src/alerts/rules-engine.js";
import { eventsPlugin } from "../../src/api/events.js";
import { issuesPlugin } from "../../src/api/issues.js";
import { projectsRoutes } from "../../src/api/projects.js";
import { sentryIngestPlugin } from "../../src/api/sentry-ingest.js";
import { sourcemapsRoutes } from "../../src/api/sourcemaps.js";
import { tracesRoutes } from "../../src/api/traces.js";
import { hashApiKey } from "../../src/lib/auth.js";
import { authGuard } from "../../src/middleware/auth.js";
import { ingestCorsPlugin } from "../../src/middleware/ingest-cors.js";
import { db } from "../../src/store/db.js";
import { deleteProjectData } from "../../src/store/projects.js";
import { events, fingerprintRules, issues, projects, traces } from "../../src/store/schema.js";

const hex = (length: number) =>
  Array.from({ length }, () => Math.floor(Math.random() * 16).toString(16)).join("");
const KEY = `ho_${hex(32)}`;
let projectId = "";
let ingestKey = "";

const app = new Elysia()
  .use(ingestCorsPlugin)
  .onBeforeHandle(authGuard)
  .use(sentryIngestPlugin)
  .use(issuesPlugin)
  .use(eventsPlugin)
  .use(tracesRoutes)
  .use(projectsRoutes)
  .use(sourcemapsRoutes);

function call(path: string, init: RequestInit & { key?: string } = {}) {
  const { key = KEY, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (key) headers.set("authorization", `Bearer ${key}`);
  if (typeof rest.body === "string") headers.set("content-type", "application/json");
  return app.handle(new Request(`http://localhost${path}`, { ...rest, headers }));
}

type Frame = Record<string, unknown>;
const frames = (inner: string): Frame[] => [
  { filename: "src/server.ts", function: "dispatch", lineno: 5, colno: 3, in_app: true },
  { filename: `src/${inner}.ts`, function: inner, lineno: 9, colno: 7, in_app: true },
  { filename: "node_modules/pg/index.js", function: "query", lineno: 1, colno: 1, in_app: false },
];

async function report(options: {
  type?: string;
  value?: string;
  frames?: Frame[];
  key?: string;
  extra?: Record<string, unknown>;
}) {
  const res = await call("/api/1/store", {
    method: "POST",
    key: options.key,
    body: JSON.stringify({
      event_id: hex(32),
      exception: {
        values: [
          {
            type: options.type ?? "TypeError",
            value: options.value ?? "boom",
            stacktrace: { frames: options.frames ?? frames("total") },
          },
        ],
      },
      ...options.extra,
    }),
  });
  expect(res.status).toBe(200);
}

const issuesOf = (type: string) =>
  db
    .select()
    .from(issues)
    .where(and(eq(issues.projectId, projectId), eq(issues.title, `${type}: boom`)));

async function onlyIssue(type: string) {
  const rows = await issuesOf(type);
  expect(rows).toHaveLength(1);
  // biome-ignore lint/style/noNonNullAssertion: length checked above
  return rows[0]!;
}

beforeAll(async () => {
  // Vitest runs in Node, which has no Bun.password.
  vi.stubGlobal("Bun", {
    password: {
      hash: async (key: string) => `hash:${key}`,
      verify: async (key: string, hash: string) => hash === `hash:${key}`,
    },
  });
  const { hash, prefix } = await hashApiKey(KEY);
  const [row] = await db
    .insert(projects)
    .values({
      name: "pipeline",
      slug: `pipeline-${hex(8)}`,
      apiKeyHash: hash,
      keyPrefix: prefix,
      apiRole: "admin",
    })
    .returning({ id: projects.id });
  projectId = row?.id ?? "";
  const res = await call(`/api/projects/${projectId}/ingest-key`, { method: "POST" });
  expect(res.status).toBe(200);
  ingestKey = (await res.json()).ingestKey;
});

afterAll(async () => {
  rmSync(join("sourcemaps", projectId), { recursive: true, force: true });
  await deleteProjectData(projectId);
});

describe("grouping", () => {
  it("separates errors that share only the request handler", async () => {
    await report({ type: "GroupError", frames: frames("cart") });
    await report({ type: "GroupError", frames: frames("address") });
    expect(await issuesOf("GroupError")).toHaveLength(2);
  });

  it("creates one issue when first events arrive together", async () => {
    await Promise.all(Array.from({ length: 12 }, () => report({ type: "RaceError" })));
    expect((await onlyIssue("RaceError")).count).toBe(12);
  });

  it("reopens a resolved issue and leaves an ignored one alone", async () => {
    await report({ type: "BackError" });
    const { id } = await onlyIssue("BackError");
    const setStatus = (status: string) =>
      call(`/api/issues/${id}`, { method: "PATCH", body: JSON.stringify({ status }) });

    expect((await setStatus("resolved")).status).toBe(200);
    await report({ type: "BackError" });
    let issue = await onlyIssue("BackError");
    expect(issue.status).toBe("unresolved");
    expect(issue.metadata).toMatchObject({ reopenCount: 1, reopenedAt: expect.any(String) });

    await setStatus("ignored");
    await report({ type: "BackError" });
    issue = await onlyIssue("BackError");
    expect(issue.status).toBe("ignored");
    expect(issue.metadata).toMatchObject({ reopenCount: 1 });
  });

  it("keeps an issue from an earlier version when its title matches", async () => {
    const old = (title: string) => ({
      projectId,
      title,
      type: "error",
      status: "ignored",
      count: 7,
      fingerprint: "OldError::dispatch::src/server.ts",
    });
    await db.insert(issues).values([old("OldError: another"), old("OldError: boom")]);
    await report({ type: "OldError" });
    const issue = await onlyIssue("OldError");
    expect(issue).toMatchObject({
      status: "ignored",
      count: 8,
      fingerprint: "OldError::total::src/total.ts",
    });
  });

  it("applies the project's fingerprint rules", async () => {
    await db.insert(fingerprintRules).values({
      projectId,
      name: "timeouts",
      pattern: "RuleError: boom",
      groupBy: "type",
    });
    await report({ type: "RuleError", frames: frames("a") });
    await report({ type: "RuleError", frames: frames("b") });
    expect((await onlyIssue("RuleError")).count).toBe(2);
  });
});

describe("ingest key", () => {
  it("sends events", async () => {
    await report({ type: "BrowserError", key: ingestKey });
    await onlyIssue("BrowserError");
  });

  it.each([
    ["GET", "/api/issues"],
    ["GET", "/api/events"],
    ["GET", "/api/traces"],
    ["GET", "/api/projects"],
    ["GET", `/api/1/store/receipts/${"a".repeat(32)}`],
  ])("cannot use %s %s", async (method, path) => {
    const res = await call(path, { method, key: ingestKey });
    expect([401, 403]).toContain(res.status);
  });

  it("cannot change keys or upload source maps", async () => {
    for (const [method, path] of [
      ["POST", `/api/projects/${projectId}/rotate-key`],
      ["POST", `/api/projects/${projectId}/ingest-key`],
      ["DELETE", `/api/projects/${projectId}/ingest-key`],
      ["GET", `/api/sourcemaps/${projectId}`],
    ] as const) {
      expect([401, 403]).toContain((await call(path, { method, key: ingestKey })).status);
    }
  });

  it("works from a page on another origin", async () => {
    const preflight = await call("/api/1/envelope", {
      method: "OPTIONS",
      key: "",
      headers: { origin: "https://shop.example", "access-control-request-method": "POST" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    const read = await call("/api/issues", { headers: { origin: "https://shop.example" } });
    expect(read.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("stops working when it is replaced", async () => {
    const old = ingestKey;
    const res = await call(`/api/projects/${projectId}/ingest-key`, { method: "POST" });
    ingestKey = (await res.json()).ingestKey;
    const body = JSON.stringify({ message: "late" });
    expect((await call("/api/1/store", { method: "POST", key: old, body })).status).toBe(401);
    expect((await call("/api/1/store", { method: "POST", key: ingestKey, body })).status).toBe(200);
  });
});

describe("source maps", () => {
  it("shows the original source of a minified bundle", async () => {
    const dir = mkdtempSync(join(tmpdir(), "observe-maps-"));
    try {
      writeFileSync(
        join(dir, "cart.ts"),
        [
          "interface Cart { region: { currency: string } | null }",
          "export function formatTotal(cart: Cart): string {",
          "  return cart.region!.currency.toUpperCase();",
          "}",
          "export function renderCart(cart: Cart) {",
          "  const total = formatTotal(cart);",
          "  return [total, total.length];",
          "}",
          "try { console.log(renderCart(JSON.parse(process.argv[2]!)), renderCart); }",
          "catch (e) { console.log(JSON.stringify((e as Error).stack)); }",
        ].join("\n"),
      );
      execFileSync(
        "bun",
        [
          "build",
          "cart.ts",
          "--minify",
          "--sourcemap=linked",
          "--outdir",
          "out/assets",
          "--target",
          "node",
        ],
        { cwd: dir, stdio: "pipe" },
      );
      const bundle = join(dir, "out/assets/cart.js");
      const stack: string = JSON.parse(
        execFileSync("node", [bundle, '{"region":null}'], { encoding: "utf8" }),
      );
      const parsed = [...stack.matchAll(/at (?:(\S+) \()?(?:file:\/\/)?(\/[^:]+):(\d+):(\d+)/g)]
        .filter((m) => m[2] === bundle)
        .map((m) => ({
          function: m[1] ?? "?",
          filename: "https://shop.example/assets/cart.js?v=3",
          lineno: Number(m[3]),
          colno: Number(m[4]),
          in_app: true,
        }))
        .reverse();
      expect(parsed.length).toBeGreaterThan(0);

      const upload = (name: string, content: string | Buffer) => {
        const form = new FormData();
        form.set("release", "web@1");
        form.set("name", name);
        form.set("file", new File([new Uint8Array(Buffer.from(content))], "x.map"));
        return call(`/api/sourcemaps/${projectId}`, { method: "POST", body: form });
      };
      expect((await upload("assets/cart.js", "<html>")).status).toBe(400);
      const res = await upload("~/assets/cart.js.map", readFileSync(`${bundle}.map`));
      expect(await res.json()).toMatchObject({ uploaded: true, name: "assets/cart.js" });

      await report({
        type: "MapError",
        frames: parsed,
        key: ingestKey,
        extra: { release: "web@1" },
      });
      const issue = await onlyIssue("MapError");
      const [event] = await db.select().from(events).where(eq(events.issueId, issue.id));
      const top = JSON.parse(event?.stackTrace ?? "[]").at(-1);
      expect(top).toMatchObject({ filename: "cart.ts", lineno: 3 });
      expect(top.contextLine).toContain("cart.region!.currency");
      expect(issue.fingerprint).toContain("cart.ts");

      const list = await (await call(`/api/sourcemaps/${projectId}`)).json();
      expect(list).toEqual({
        releases: ["web@1"],
        files: [{ release: "web@1", name: "assets/cart.js" }],
      });
      expect((await call(`/api/sourcemaps/${projectId}/web%401`)).status).toBe(200);
      const removed = await call(`/api/sourcemaps/${projectId}/web%401`, { method: "DELETE" });
      expect(removed.status).toBe(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the event when the release has no maps", async () => {
    await report({ type: "PlainError", extra: { release: "../../etc" } });
    expect((await onlyIssue("PlainError")).fingerprint).toContain("src/total.ts");
  });
});

describe("traces", () => {
  const traceId = hex(32);

  it("links an error to its trace and back", async () => {
    await db.insert(traces).values({
      projectId,
      traceId,
      spanId: hex(16),
      name: "POST /checkout",
      status: "error",
      startTime: new Date(),
      endTime: new Date(),
      attributes: {
        "gen_ai.request.model": "claude-opus-5-6",
        "gen_ai.usage.input_tokens": "1000000",
        "gen_ai.usage.output_tokens": "100000",
      },
    });
    const contexts = (id: string) => ({ contexts: { trace: { trace_id: id, span_id: hex(16) } } });
    await report({ type: "TraceError", extra: contexts(hex(32)) });
    await report({ type: "TraceError", extra: contexts(traceId.toUpperCase()) });
    const issue = await onlyIssue("TraceError");

    const detail = await (await call(`/api/issues/${issue.id}`)).json();
    const stored = detail.events.map((e: { traceStored: boolean }) => e.traceStored).sort();
    expect(stored).toEqual([false, true]);
    const trace = await (await call(`/api/traces/${traceId}`)).json();
    expect(trace.issues).toEqual([
      { id: issue.id, title: "TraceError: boom", type: "exception", status: "unresolved" },
    ]);
  });

  it("alerts on AI cost, tokens and failed spans", async () => {
    const check = (condition: Partial<AlertCondition>) =>
      checkCondition({
        id: "x",
        name: "x",
        projectId,
        severity: "warning",
        condition: { operator: "gt", threshold: 5, duration: 3600, ...condition } as AlertCondition,
        channels: [],
        isActive: true,
        cooldownSeconds: 0,
        createdAt: new Date(),
      });
    // One million input tokens at $4 and 100,000 output tokens at $20 per million.
    expect(await check({ type: "ai_cost" })).toMatchObject({ triggered: true, currentValue: 6 });
    expect(await check({ type: "ai_cost", threshold: 7 })).toMatchObject({ triggered: false });
    expect(await check({ type: "ai_cost", model: "gpt-6.2-sol" })).toMatchObject({
      currentValue: 0,
    });
    expect(await check({ type: "token_usage", threshold: 1e6 })).toMatchObject({
      triggered: true,
      currentValue: 1_100_000,
    });
    expect(await check({ type: "trace_error", threshold: 0 })).toMatchObject({ triggered: true });
  });
});
