import { Elysia } from "elysia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateHeartbeat } from "../../src/monitoring/checks/heartbeat-check.js";

interface StoredMonitor {
  id: string;
  projectId: string;
  name: string;
  url: string;
  type: string;
  intervalSeconds: number;
  active: boolean;
  heartbeatTokenHash: string | null;
  heartbeatGraceSeconds: number | null;
  lastHeartbeatAt: Date | null;
  createdAt: Date;
}

const storedMonitors: StoredMonitor[] = [];
const recordedChecks: Array<{ monitorId: string; success: boolean; error?: string | null }> = [];

vi.mock("../../src/store/db.js", () => ({
  db: {
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ apiRole: "admin" }],
        }),
      }),
    })),
  },
}));
vi.mock("../../src/store/redis.js", () => ({ redis: {} }));

vi.mock("../../src/lib/auth.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/auth.js")>();
  return {
    ...actual,
    lookupProject: async (key: string) => {
      if (key === "ho_project_a") return { projectId: "proj-a" };
      if (key === "ho_project_b") return { projectId: "proj-b" };
      return null;
    },
  };
});

vi.mock("../../src/store/uptime.js", () => ({
  createMonitor: vi.fn(async (data: Record<string, unknown>) => {
    const monitor: StoredMonitor = {
      id: `mon-${storedMonitors.length + 1}`,
      projectId: String(data.projectId),
      name: String(data.name),
      url: String(data.url),
      type: String(data.type ?? "http"),
      intervalSeconds: Number(data.intervalSeconds ?? 60),
      active: true,
      heartbeatTokenHash: (data.heartbeatTokenHash as string | undefined) ?? null,
      heartbeatGraceSeconds: (data.heartbeatGraceSeconds as number | undefined) ?? null,
      lastHeartbeatAt: null,
      createdAt: new Date("2026-12-29T00:00:00.000Z"),
    };
    storedMonitors.push(monitor);
    return monitor;
  }),
  getMonitors: vi.fn(async (projectId?: string) =>
    projectId ? storedMonitors.filter((m) => m.projectId === projectId) : [...storedMonitors],
  ),
  getMonitor: vi.fn(async (id: string) => storedMonitors.find((m) => m.id === id) ?? null),
  getMonitorGroups: vi.fn(async () => []),
  getUptimePercentage: vi.fn(async () => 100),
  getUptimePercentages: vi.fn(async () => new Map()),
  getLatestChecks: vi.fn(async () => new Map()),
  getChecks: vi.fn(async () => ({ checks: [], total: 0, limit: 50, offset: 0 })),
  insertCheck: vi.fn(
    async (data: { monitorId: string; success: boolean; error: string | null }) => {
      recordedChecks.push({ monitorId: data.monitorId, success: data.success });
      return { id: `chk-${recordedChecks.length}`, ...data };
    },
  ),
  updateMonitor: vi.fn(async (id: string, data: Partial<StoredMonitor>) => {
    const match = storedMonitors.find((m) => m.id === id);
    if (!match) return null;
    for (const [k, v] of Object.entries(data)) {
      if (v !== undefined) {
        (match as unknown as Record<string, unknown>)[k] = v;
      }
    }
    return match;
  }),
  deleteMonitor: vi.fn(async () => undefined),
  recordHeartbeat: vi.fn(async (tokenHash: string, now = new Date(), failure = null) => {
    const match = storedMonitors.find(
      (m) => m.type === "heartbeat" && m.active && m.heartbeatTokenHash === tokenHash,
    );
    if (!match) return false;
    match.lastHeartbeatAt = now;
    recordedChecks.push(
      failure === null
        ? { monitorId: match.id, success: true }
        : { monitorId: match.id, success: false, error: failure },
    );
    return true;
  }),
}));

const { authGuard } = await import("../../src/middleware/auth.js");
const { pathBucket } = await import("../../src/middleware/rate-limiter.js");
const { hashHeartbeatToken, heartbeatBaseUrl, heartbeatPlugin, monitorsPlugin } = await import(
  "../../src/api/monitors.js"
);
const { runUptimeTick, stopUptimeWorker } = await import("../../src/monitoring/uptime-worker.js");

function buildTestApp() {
  return new Elysia()
    .onBeforeHandle({ as: "global" }, authGuard)
    .use(monitorsPlugin)
    .use(heartbeatPlugin);
}

describe("evaluateHeartbeat", () => {
  const createdAt = new Date("2026-12-29T00:00:00.000Z");

  it("reports up when a heartbeat arrives on time or within the grace period", () => {
    const lastHeartbeatAt = new Date("2026-12-29T00:05:00.000Z");
    const onTime = evaluateHeartbeat({
      lastHeartbeatAt,
      createdAt,
      intervalSeconds: 300,
      graceSeconds: 60,
      now: new Date("2026-12-29T00:09:30.000Z").getTime(),
    });
    expect(onTime.status).toBe("up");
    expect(onTime.error).toBeNull();

    const inGrace = evaluateHeartbeat({
      lastHeartbeatAt,
      createdAt,
      intervalSeconds: 300,
      graceSeconds: 60,
      now: new Date("2026-12-29T00:11:00.000Z").getTime(),
    });
    expect(inGrace.status).toBe("up");
  });

  it("reports down when a heartbeat is late past interval + grace", () => {
    const lastHeartbeatAt = new Date("2026-12-29T00:05:00.000Z");
    const late = evaluateHeartbeat({
      lastHeartbeatAt,
      createdAt,
      intervalSeconds: 300,
      graceSeconds: 60,
      now: new Date("2026-12-29T00:11:15.000Z").getTime(),
    });
    expect(late.status).toBe("down");
    expect(late.overdueSeconds).toBe(15);
    expect(late.error).toContain("overdue by 15s");
  });

  it("uses createdAt before the first heartbeat and goes down if none arrives in time", () => {
    const waiting = evaluateHeartbeat({
      lastHeartbeatAt: null,
      createdAt,
      intervalSeconds: 60,
      graceSeconds: 30,
      now: new Date("2026-12-29T00:01:20.000Z").getTime(),
    });
    expect(waiting.status).toBe("up");

    const missed = evaluateHeartbeat({
      lastHeartbeatAt: null,
      createdAt,
      intervalSeconds: 60,
      graceSeconds: 30,
      now: new Date("2026-12-29T00:01:35.000Z").getTime(),
    });
    expect(missed.status).toBe("down");
    expect(missed.error).toContain("No heartbeat received");
  });
});

describe("heartbeat monitor API and secret address", () => {
  beforeEach(() => {
    storedMonitors.length = 0;
    recordedChecks.length = 0;
  });

  it("creates a secret address, accepts on-time pings, rejects wrong addresses, and cannot read project data", async () => {
    const app = buildTestApp();

    const createRes = await app.handle(
      new Request("http://localhost/api/monitors", {
        method: "POST",
        headers: {
          authorization: "Bearer ho_project_a",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Nightly backup",
          type: "heartbeat",
          interval_seconds: 3600,
          grace_seconds: 300,
          project_id: "proj-a",
        }),
      }),
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as {
      monitor: Record<string, unknown>;
      heartbeatUrl: string;
    };
    expect(created.heartbeatUrl).toMatch(/\/api\/heartbeat\/[A-Za-z0-9_-]+$/);
    expect(created.monitor.heartbeatTokenHash).toBeUndefined();

    const token = created.heartbeatUrl.split("/").pop() ?? "";
    expect(storedMonitors[0]?.heartbeatTokenHash).toBe(hashHeartbeatToken(token));
    expect(storedMonitors[0]?.url).toBe("heartbeat:");
    expect("heartbeatTokenHash" in created.monitor).toBe(false);

    // None of GET list, GET detail, or PUT leak heartbeatTokenHash
    const listRes = await app.handle(
      new Request("http://localhost/api/monitors", {
        headers: { authorization: "Bearer ho_project_a" },
      }),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { monitors: Array<Record<string, unknown>> };
    expect(listBody.monitors).toHaveLength(1);
    expect("heartbeatTokenHash" in (listBody.monitors[0] ?? {})).toBe(false);

    const detailRes = await app.handle(
      new Request("http://localhost/api/monitors/mon-1", {
        headers: { authorization: "Bearer ho_project_a" },
      }),
    );
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as { monitor: Record<string, unknown> };
    expect("heartbeatTokenHash" in detailBody.monitor).toBe(false);

    // Pausing and resuming refreshes lastHeartbeatAt so paused time does not alert immediately,
    // and PUT also hides heartbeatTokenHash
    await app.handle(
      new Request("http://localhost/api/monitors/mon-1", {
        method: "PUT",
        headers: {
          authorization: "Bearer ho_project_a",
          "content-type": "application/json",
        },
        body: JSON.stringify({ active: false }),
      }),
    );
    const resumeRes = await app.handle(
      new Request("http://localhost/api/monitors/mon-1", {
        method: "PUT",
        headers: {
          authorization: "Bearer ho_project_a",
          "content-type": "application/json",
        },
        body: JSON.stringify({ active: true }),
      }),
    );
    expect(resumeRes.status).toBe(200);
    const resumeBody = (await resumeRes.json()) as { monitor: Record<string, unknown> };
    expect("heartbeatTokenHash" in resumeBody.monitor).toBe(false);
    expect(storedMonitors[0]?.lastHeartbeatAt).toBeInstanceOf(Date);

    // On-time ping without any API key records "up" and leaks no monitor details
    const pingRes = await app.handle(new Request(`http://localhost/api/heartbeat/${token}`));
    expect(pingRes.status).toBe(200);
    expect(await pingRes.json()).toEqual({ ok: true });
    expect(recordedChecks).toEqual([{ monitorId: "mon-1", success: true }]);

    // Wrong address returns 404
    const wrongRes = await app.handle(
      new Request("http://localhost/api/heartbeat/wrong-secret-token", { method: "POST" }),
    );
    expect(wrongRes.status).toBe(404);

    // Secret token cannot authenticate to read endpoints
    const readWithToken = await app.handle(
      new Request("http://localhost/api/monitors", {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(readWithToken.status).toBe(401);

    // Second project sees nothing
    const otherList = await app.handle(
      new Request("http://localhost/api/monitors", {
        headers: { authorization: "Bearer ho_project_b" },
      }),
    );
    expect(otherList.status).toBe(200);
    expect((await otherList.json()).monitors).toEqual([]);

    const otherDetail = await app.handle(
      new Request("http://localhost/api/monitors/mon-1", {
        headers: { authorization: "Bearer ho_project_b" },
      }),
    );
    expect(otherDetail.status).toBe(404);
  });

  it("records a failure that the job reports, with its reason", async () => {
    const token = "job-token";
    storedMonitors.push({
      id: "job-1",
      projectId: "proj-a",
      name: "Backup",
      url: "heartbeat:",
      type: "heartbeat",
      intervalSeconds: 300,
      active: true,
      heartbeatTokenHash: hashHeartbeatToken(token),
      heartbeatGraceSeconds: 60,
      lastHeartbeatAt: null,
      createdAt: new Date(),
    });
    const app = buildTestApp();
    const url = `http://localhost/api/heartbeat/${token}/fail`;
    const text = (body: string) =>
      new Request(url, { method: "POST", headers: { "content-type": "text/plain" }, body });

    expect((await app.handle(text("disk 95% full"))).status).toBe(200);
    expect((await app.handle(new Request(`${url}?message=late`))).status).toBe(200);
    expect((await app.handle(new Request(url, { method: "POST" }))).status).toBe(200);
    expect((await app.handle(text("x".repeat(900)))).status).toBe(200);
    expect(recordedChecks.map((c) => c.success)).toEqual([false, false, false, false]);
    expect(recordedChecks.map((c) => c.error)).toEqual([
      "disk 95% full",
      "late",
      "The job reported a failure",
      "x".repeat(500),
    ]);
    expect(storedMonitors.at(-1)?.lastHeartbeatAt).not.toBeNull();
    const unknown = await app.handle(new Request("http://localhost/api/heartbeat/nope/fail"));
    expect(unknown.status).toBe(404);
  });

  it("collapses heartbeat tokens in the rate-limiter path bucket", () => {
    const secretA = "secret-token-alpha-123";
    const secretB = "secret-token-beta-456";
    const bucketA = pathBucket(`/api/heartbeat/${secretA}`);
    const bucketB = pathBucket(`/api/heartbeat/${secretB}`);
    expect(bucketA).toBe("/api/heartbeat/:token");
    expect(bucketB).toBe("/api/heartbeat/:token");
    expect(bucketA).not.toContain(secretA);
    expect(pathBucket(`/api/heartbeat/${secretA}/fail`)).toBe("/api/heartbeat/:token");
  });

  it("uses OBSERVE_URL when configured and falls back to BETTER_AUTH_URL and PORT", () => {
    expect(
      heartbeatBaseUrl({
        OBSERVE_URL: "https://observe.example.test/",
        BETTER_AUTH_URL: "http://localhost:8001",
        PORT: 8001,
      }),
    ).toBe("https://observe.example.test");

    expect(
      heartbeatBaseUrl({
        OBSERVE_URL: "http://localhost:8001",
        BETTER_AUTH_URL: "https://auth.example.test/",
        PORT: 8001,
      }),
    ).toBe("https://auth.example.test");

    expect(
      heartbeatBaseUrl({
        OBSERVE_URL: "http://localhost:8001",
        BETTER_AUTH_URL: "http://localhost:8001",
        PORT: 9000,
      }),
    ).toBe("http://localhost:9000");
  });

  it("records a late daily job about once a minute and writes nothing while on time", async () => {
    stopUptimeWorker();
    const startMs = new Date("2026-12-29T00:00:00.000Z").getTime();
    storedMonitors.push({
      id: "daily-1",
      projectId: "proj-a",
      name: "Daily backup",
      url: "heartbeat:",
      type: "heartbeat",
      intervalSeconds: 86_400,
      active: true,
      heartbeatTokenHash: hashHeartbeatToken("daily-secret"),
      heartbeatGraceSeconds: 300,
      lastHeartbeatAt: new Date(startMs),
      createdAt: new Date(startMs),
    });

    // On time (within 24h + 5m): worker writes nothing
    await runUptimeTick(startMs + 86_400_000);
    await runUptimeTick(startMs + 86_700_000);
    expect(recordedChecks).toHaveLength(0);

    // Past deadline: failure #1 immediately, nothing 30s later, failures #2 and #3 every 60s
    const deadlineMs = startMs + (86_400 + 300) * 1000;
    await runUptimeTick(deadlineMs + 10_000);
    expect(recordedChecks).toEqual([{ monitorId: "daily-1", success: false }]);

    await runUptimeTick(deadlineMs + 40_000);
    expect(recordedChecks).toHaveLength(1);

    await runUptimeTick(deadlineMs + 70_000);
    await runUptimeTick(deadlineMs + 130_000);
    expect(recordedChecks).toEqual([
      { monitorId: "daily-1", success: false },
      { monitorId: "daily-1", success: false },
      { monitorId: "daily-1", success: false },
    ]);

    // After a heartbeat arrives, worker writes nothing again
    if (storedMonitors[0]) storedMonitors[0].lastHeartbeatAt = new Date(deadlineMs + 140_000);
    await runUptimeTick(deadlineMs + 150_000);
    expect(recordedChecks).toHaveLength(3);
  });

  it("replaces a heartbeat address while keeping history and deadline, rejects other projects and non-heartbeat monitors", async () => {
    const app = buildTestApp();
    const initialPingAt = new Date("2026-12-29T12:00:00.000Z");

    const createRes = await app.handle(
      new Request("http://localhost/api/monitors", {
        method: "POST",
        headers: {
          authorization: "Bearer ho_project_a",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Rotate job",
          type: "heartbeat",
          interval_seconds: 600,
          grace_seconds: 120,
          project_id: "proj-a",
        }),
      }),
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as {
      monitor: { id: string };
      heartbeatUrl: string;
    };
    const oldToken = created.heartbeatUrl.split("/").pop() ?? "";
    if (storedMonitors[0]) storedMonitors[0].lastHeartbeatAt = initialPingAt;
    recordedChecks.push({ monitorId: created.monitor.id, success: true });

    // Another project cannot rotate the token and gets 404
    const otherRotate = await app.handle(
      new Request(`http://localhost/api/monitors/${created.monitor.id}/heartbeat-token`, {
        method: "POST",
        headers: { authorization: "Bearer ho_project_b" },
      }),
    );
    expect(otherRotate.status).toBe(404);
    expect(storedMonitors[0]?.heartbeatTokenHash).toBe(hashHeartbeatToken(oldToken));

    // Rotate with owning project key
    const rotateRes = await app.handle(
      new Request(`http://localhost/api/monitors/${created.monitor.id}/heartbeat-token`, {
        method: "POST",
        headers: { authorization: "Bearer ho_project_a" },
      }),
    );
    expect(rotateRes.status).toBe(200);
    const rotated = (await rotateRes.json()) as {
      monitor: Record<string, unknown>;
      heartbeatUrl: string;
    };
    const newToken = rotated.heartbeatUrl.split("/").pop() ?? "";
    expect(newToken).not.toBe("");
    expect(newToken).not.toBe(oldToken);
    expect("heartbeatTokenHash" in rotated.monitor).toBe(false);
    expect(storedMonitors[0]?.heartbeatTokenHash).toBe(hashHeartbeatToken(newToken));
    // Existing check history and current deadline (lastHeartbeatAt) are preserved
    expect(storedMonitors[0]?.lastHeartbeatAt).toEqual(initialPingAt);
    expect(recordedChecks).toHaveLength(1);

    // Old address immediately returns 404; new address returns 200 and records "up"
    const oldPing = await app.handle(new Request(`http://localhost/api/heartbeat/${oldToken}`));
    expect(oldPing.status).toBe(404);
    const newPing = await app.handle(new Request(`http://localhost/api/heartbeat/${newToken}`));
    expect(newPing.status).toBe(200);
    expect(await newPing.json()).toEqual({ ok: true });
    expect(recordedChecks).toHaveLength(2);

    // Non-heartbeat monitor returns 400
    const httpRes = await app.handle(
      new Request("http://localhost/api/monitors", {
        method: "POST",
        headers: {
          authorization: "Bearer ho_project_a",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Website",
          type: "http",
          url: "https://example.com",
          project_id: "proj-a",
        }),
      }),
    );
    const httpMon = (await httpRes.json()) as { monitor: { id: string } };
    const nonHbRotate = await app.handle(
      new Request(`http://localhost/api/monitors/${httpMon.monitor.id}/heartbeat-token`, {
        method: "POST",
        headers: { authorization: "Bearer ho_project_a" },
      }),
    );
    expect(nonHbRotate.status).toBe(400);
  });
});
