/**
 * Tests for Retention Worker
 * - Batch deletion (5000-row batches)
 * - Per-table retention config
 * - Admin endpoint requires ADMIN_API_KEY
 */

import { Elysia } from "elysia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Set admin key before module import
process.env.ADMIN_API_KEY = "test-admin-key";

// ── Mock DB ──────────────────────────────────────────────────────────────
// Drizzle chains are thenable: db.select().from(table) resolves to rows[].
// We use a queue to control what each db.select() call resolves to.

let selectQueue: unknown[][] = [];
let selectIndex = 0;
const state = vi.hoisted(() => ({
  counts: [] as (number | Error)[],
  acquired: true,
  recent: null as Date | null,
  remove: vi.fn(),
  complete: vi.fn(),
  release: vi.fn(),
  unlock: vi.fn(),
  success: vi.fn(),
  failure: vi.fn(),
}));
vi.mock("../../src/workers/health.js", () => ({
  recordWorkerRun: state.success,
  recordWorkerFailure: state.failure,
}));

// postgres.js returns an empty row list with the affected count on DELETE.
function query(strings: TemplateStringsArray | string, ...args: unknown[]) {
  if (typeof strings === "string") return strings;
  const statement = strings.join("?");
  if (statement.includes("pg_try_advisory_lock")) return [{ acquired: state.acquired }];
  if (statement.includes("pg_advisory_unlock")) return state.unlock();
  if (statement.includes("SELECT last_success_at"))
    return state.recent ? [{ last_success_at: state.recent }] : [];
  if (statement.includes("UPDATE retention_worker SET")) return state.complete();
  if (statement.includes("DELETE FROM")) {
    state.remove(...args);
    const count = state.counts.shift() ?? 0;
    if (count instanceof Error) throw count;
    return Object.assign([], { count });
  }
  return [];
}

function createThenableChain(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  return Object.assign(promise, {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
  });
}

vi.mock("../../src/store/db.js", () => ({
  client: { reserve: async () => Object.assign(query, { release: state.release }) },
  db: {
    select: vi.fn(() => {
      const rows = selectQueue[selectIndex] ?? [];
      selectIndex++;
      return createThenableChain(rows);
    }),
    insert: vi.fn(() => ({ values: vi.fn().mockResolvedValue(undefined) })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: vi.fn().mockResolvedValue(undefined) })),
    })),
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((a: unknown, b: unknown) => ({ type: "eq", left: a, right: b })),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

beforeEach(() => {
  selectQueue = [];
  selectIndex = 0;
  state.counts = [];
  state.acquired = true;
  state.recent = null;
  process.env.ADMIN_API_KEY = "test-admin-key";
  vi.stubEnv("RETENTION_PRESERVE_BEFORE", undefined);
  vi.clearAllMocks();
  vi.resetModules();
});

async function requestCleanup() {
  const { adminRoutes } = await import("../../src/workers/retention.js");
  return adminRoutes.handle(
    new Request("http://localhost/api/admin/cleanup", {
      method: "POST",
      headers: { Authorization: "Bearer test-admin-key" },
    }),
  );
}

describe("batch deletion", () => {
  it.each([
    [0, [0]],
    [4999, [4999]],
    [5000, [5000, 0]],
    [5200, [5000, 200]],
  ] as const)("counts %i expired rows using the command count", async (total, batches) => {
    state.counts = [...batches];
    const res = await requestCleanup();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ message: "Cleanup complete", totalDeleted: total });
    expect(state.remove).toHaveBeenCalledTimes(8 + batches.length);
    expect(state.complete).toHaveBeenCalledOnce();
    expect(state.unlock).toHaveBeenCalledOnce();
    expect(state.release).toHaveBeenCalledOnce();
  });

  it("reports failed tables and committed batches and retries without publishing success", async () => {
    state.counts = [5000, new Error("test write error"), 7];
    const failed = await requestCleanup();
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ failedTables: ["events"], totalDeleted: 5007 });
    expect(state.failure).toHaveBeenCalledWith("retention");
    expect(state.success).not.toHaveBeenCalled();
    expect(state.complete).not.toHaveBeenCalled();
    expect(state.unlock).toHaveBeenCalledOnce();
    expect((await requestCleanup()).status).toBe(200);
    expect(state.success).toHaveBeenCalledWith("retention");
  });

  it("does not run when another process holds the session lock", async () => {
    state.acquired = false;
    expect((await requestCleanup()).status).toBe(409);
    expect(state.remove).not.toHaveBeenCalled();
    expect(state.unlock).not.toHaveBeenCalled();
    expect(state.release).toHaveBeenCalledOnce();
  });

  it("protects the entire historical interval on the manual route", async () => {
    vi.stubEnv("RETENTION_PRESERVE_BEFORE", new Date().toISOString());
    const res = await requestCleanup();
    expect(res.status).toBe(200);
    expect(state.remove).not.toHaveBeenCalled();
  });

  it("restores a recent checkpoint after restart, catches up when due, and cancels polling on stop", async () => {
    vi.useFakeTimers();
    state.recent = new Date(Date.now() - 3_600_000);
    const { startRetentionWorker, stopRetentionWorker } = await import(
      "../../src/workers/retention.js"
    );
    startRetentionWorker();
    startRetentionWorker();
    await vi.advanceTimersByTimeAsync(9999);
    expect(state.release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(state.success).toHaveBeenCalledWith("retention", state.recent.getTime());
    expect(state.remove).not.toHaveBeenCalled();
    state.recent = null;
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(state.remove).toHaveBeenCalledTimes(9);
    stopRetentionWorker();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(state.remove).toHaveBeenCalledTimes(9);
  });
});

// ── Per-table retention config ───────────────────────────────────────────
describe("per-table retention config", () => {
  it("uses default retention (30 days) when no DB config", async () => {
    // GET /retention: db.select().from(retentionConfig) → empty array
    selectQueue = [[]];

    const { adminRoutes } = await import("../../src/workers/retention.js");
    process.env.ADMIN_API_KEY = "test-admin-key";

    const res = await new Elysia().use(adminRoutes).handle(
      new Request("http://localhost/api/admin/retention", {
        headers: { Authorization: "Bearer test-admin-key" },
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.defaultDays).toBe(30);
    expect(body.tables).toHaveLength(9);
    expect(body.tables[0].retentionDays).toBe(30);
  });

  it("returns per-table retention from DB config", async () => {
    const configRows = [
      { tableName: "events", retentionDays: 7 },
      { tableName: "traces", retentionDays: 14 },
    ];
    selectQueue = [configRows];

    const { adminRoutes } = await import("../../src/workers/retention.js");
    process.env.ADMIN_API_KEY = "test-admin-key";

    const res = await new Elysia().use(adminRoutes).handle(
      new Request("http://localhost/api/admin/retention", {
        headers: { Authorization: "Bearer test-admin-key" },
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tables).toHaveLength(9);

    const eventsConfig = body.tables.find((t: { tableName: string }) => t.tableName === "events");
    const tracesConfig = body.tables.find((t: { tableName: string }) => t.tableName === "traces");
    const logsConfig = body.tables.find((t: { tableName: string }) => t.tableName === "logs");

    expect(eventsConfig.retentionDays).toBe(7);
    expect(tracesConfig.retentionDays).toBe(14);
    expect(logsConfig.retentionDays).toBe(30); // falls back to default
  });

  it("lists all 9 tables", async () => {
    selectQueue = [[]];

    const { adminRoutes } = await import("../../src/workers/retention.js");
    process.env.ADMIN_API_KEY = "test-admin-key";

    const res = await new Elysia().use(adminRoutes).handle(
      new Request("http://localhost/api/admin/retention", {
        headers: { Authorization: "Bearer test-admin-key" },
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    const tableNames = body.tables.map((t: { tableName: string }) => t.tableName);
    expect(tableNames).toEqual([
      "events",
      "traces",
      "logs",
      "container_stats",
      "host_stats",
      "uptime_checks",
      "alert_history",
      "agent_health_scans",
      "agent_health_findings",
    ]);
  });
});

// ── Admin API key protection ─────────────────────────────────────────────
describe("admin endpoint auth", () => {
  it("returns 401 when Authorization header is missing", async () => {
    const { adminRoutes } = await import("../../src/workers/retention.js");
    process.env.ADMIN_API_KEY = "test-admin-key";

    const res = await new Elysia()
      .use(adminRoutes)
      .handle(new Request("http://localhost/api/admin/cleanup", { method: "POST" }));

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain("admin API key");
  });

  it("returns 401 when Authorization key is wrong", async () => {
    const { adminRoutes } = await import("../../src/workers/retention.js");
    process.env.ADMIN_API_KEY = "test-admin-key";

    const res = await new Elysia().use(adminRoutes).handle(
      new Request("http://localhost/api/admin/cleanup", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-key" },
      }),
    );

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Invalid admin API key");
  });

  it("returns 403 when ADMIN_API_KEY is not set", async () => {
    const savedKey = process.env.ADMIN_API_KEY;
    delete process.env.ADMIN_API_KEY;

    const { adminRoutes } = await import("../../src/workers/retention.js");

    // Wrap in full Elysia app so headers are properly forwarded
    const { Elysia } = await import("elysia");
    const testApp = new Elysia().use(adminRoutes);

    const res = await testApp.handle(
      new Request("http://localhost/api/admin/cleanup", {
        method: "POST",
        headers: { Authorization: "Bearer any-key" },
      }),
    );

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toContain("Admin API key not configured");

    if (savedKey) process.env.ADMIN_API_KEY = savedKey;
  });

  it("accepts correct Bearer token", async () => {
    selectQueue = Array(7).fill([]);

    process.env.ADMIN_API_KEY = "correct-key";
    const { adminRoutes } = await import("../../src/workers/retention.js");

    const res = await new Elysia().use(adminRoutes).handle(
      new Request("http://localhost/api/admin/cleanup", {
        method: "POST",
        headers: { Authorization: "Bearer correct-key" },
      }),
    );

    expect(res.status).toBe(200);
  });

  it("accepts raw token without Bearer prefix", async () => {
    selectQueue = Array(7).fill([]);

    process.env.ADMIN_API_KEY = "raw-token";
    const { adminRoutes } = await import("../../src/workers/retention.js");

    const res = await new Elysia().use(adminRoutes).handle(
      new Request("http://localhost/api/admin/cleanup", {
        method: "POST",
        headers: { Authorization: "raw-token" },
      }),
    );

    expect(res.status).toBe(200);
  });

  it("protects GET /retention endpoint", async () => {
    process.env.ADMIN_API_KEY = "test-key";
    const { adminRoutes } = await import("../../src/workers/retention.js");

    const res = await new Elysia()
      .use(adminRoutes)
      .handle(new Request("http://localhost/api/admin/retention"));

    expect(res.status).toBe(401);
  });
});

// ── PUT /retention/:table ────────────────────────────────────────────────
describe("PUT /api/admin/retention/:table", () => {
  it("creates new config when none exists", async () => {
    // db.select().from(...).where(...).limit(1) → [] (no existing config)
    selectQueue = [[]];

    process.env.ADMIN_API_KEY = "test-key";
    const { adminRoutes } = await import("../../src/workers/retention.js");

    const res = await new Elysia().use(adminRoutes).handle(
      new Request("http://localhost/api/admin/retention/events", {
        method: "PUT",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ retentionDays: 14 }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tableName).toBe("events");
    expect(body.retentionDays).toBe(14);
  });

  it("returns 400 for invalid table name", async () => {
    process.env.ADMIN_API_KEY = "test-key";
    const { adminRoutes } = await import("../../src/workers/retention.js");

    const res = await new Elysia().use(adminRoutes).handle(
      new Request("http://localhost/api/admin/retention/invalid_table", {
        method: "PUT",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ retentionDays: 7 }),
      }),
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Invalid table");
  });
});
