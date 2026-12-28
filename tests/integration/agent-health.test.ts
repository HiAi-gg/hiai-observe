/**
 * Agent Health against a running server and a real database: history, isolation,
 * notifications and cleanup. Run with INTEGRATION=1.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  AgentHealthEnvironment,
  AgentHealthScanDetail,
} from "../../packages/hiai-observe/src/client.js";
import type { Upload } from "../../packages/hiai-observe/src/doctor/contract.js";

const send = vi.fn(async (_url: string, _alert: { details: string }) => ({ ok: true }));
vi.mock("../../src/alerts/notifiers/webhook.js", () => ({ sendWebhookAlert: send }));

const { runEvaluationCycle } = await import("../../src/alerts/worker.js");
const { clearCooldown } = await import("../../src/alerts/dedup.js");
const { db } = await import("../../src/store/db.js");
const { agentHealthFindings, agentHealthScans, agentHealthSeries, alertHistory, alerts, projects } =
  await import("../../src/store/schema.js");

const BASE_URL = process.env.HIAI_OBSERVE_URL || "http://localhost:8001";
const ADMIN = process.env.ADMIN_API_KEY ?? "";
const START = Date.now() - 24 * 3_600_000;

interface Project {
  id: string;
  key: string;
}

async function call(key: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(key && { Authorization: `Bearer ${key}` }),
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

const environments = async (key: string) =>
  (await call(key, "/api/agent-health/environments")).data.data as AgentHealthEnvironment[];

type Problem = [hash: string, severity?: Upload["findings"][number]["severity"]];

/** `hour` is the time of the scan. A partial scan failed to read one skill. */
function summary(hour: number, problems: Problem[], options: Partial<Upload> = {}): Upload {
  const total = (severity: string) => problems.filter(([, s = "error"]) => s === severity).length;
  return {
    schemaVersion: 1,
    scanId: randomUUID(),
    scannedAt: new Date(START + hour * 3_600_000).toISOString(),
    scannerVersion: "0.3.2",
    environment: "dev-01",
    scopeId: `scope_${"a".repeat(32)}`,
    coverage: [{ client: "codex", component: "mcp", result: "checked", count: 2 }],
    summary: {
      checked: 2,
      critical: total("critical"),
      errors: total("error"),
      warnings: total("warning"),
      info: total("info"),
    },
    findings: problems.map(([hash, severity = "error"]) => ({
      code: "AH-3004",
      severity,
      client: "codex",
      component: "mcp",
      fingerprint: hash.repeat(32),
    })),
    ...options,
  };
}
const PARTIAL: Pick<Upload, "coverage"> = {
  coverage: [
    { client: "codex", component: "mcp", result: "checked", count: 2 },
    { client: "codex", component: "skill", result: "failed", reason: "unreadable", count: 1 },
  ],
};

describe.skipIf(process.env.INTEGRATION !== "1")("agent health", () => {
  const created: Project[] = [];

  async function project(name: string): Promise<Project> {
    const { data } = await call(ADMIN, "/api/projects", { name: `${name}-${randomUUID()}` });
    const result = { id: data.project.id, key: data.apiKey };
    created.push(result);
    return result;
  }
  async function store({ key }: Project, body: Upload): Promise<AgentHealthScanDetail> {
    const { status, data } = await call(key, "/api/agent-health/scans", body);
    expect(status, JSON.stringify(data)).toBe(201);
    return (await call(key, `/api/agent-health/scans/${data.id}`)).data;
  }
  const counts = ({ changes: { status, ...rest } }: AgentHealthScanDetail) => [
    status,
    rest.new,
    rest.reopened,
    rest.resolved,
    rest.unverified,
  ];

  afterAll(async () => {
    for (const { id } of created) {
      await fetch(`${BASE_URL}/api/projects/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${ADMIN}` },
      });
      const left = await db
        .select()
        .from(agentHealthScans)
        .where(eq(agentHealthScans.projectId, id));
      expect(left).toEqual([]);
    }
  });

  describe("history and notifications", () => {
    let mine: Project;
    let ruleId: string;

    beforeAll(async () => {
      mine = await project("history");
    });

    /** One worker cycle. The rule is on only here, so the server's own worker stays out. */
    async function notifications(): Promise<number> {
      send.mockClear();
      await clearCooldown(ruleId);
      await db.update(alerts).set({ isActive: true }).where(eq(alerts.id, ruleId));
      await runEvaluationCycle();
      await db.update(alerts).set({ isActive: false }).where(eq(alerts.id, ruleId));
      return send.mock.calls.length;
    }
    const openEvents = async () =>
      (await db.select().from(alertHistory).where(eq(alertHistory.alertId, ruleId))).filter(
        ({ resolvedAt }) => !resolvedAt,
      ).length;

    it("follows a problem from the baseline to a fix and back", async () => {
      expect(counts(await store(mine, summary(0, [["1"]], PARTIAL)))).toEqual([
        "no-baseline",
        0,
        0,
        0,
        0,
      ]);
      expect((await environments(mine.key))[0]?.open).toBeNull();

      expect(counts(await store(mine, summary(1, [["1"]])))).toEqual(["baseline", 0, 0, 0, 0]);

      const rules = await db.select().from(alerts).where(eq(alerts.projectId, mine.id));
      expect(rules.map(({ isActive, condition }) => [isActive, condition?.type])).toEqual([
        [false, "agent_health"],
      ]);
      ruleId = rules[0]?.id ?? "";
      const channels = [{ type: "webhook", target: "https://example.com/hook" }];
      await db.update(alerts).set({ channels }).where(eq(alerts.id, ruleId));
      expect(await notifications()).toBe(0);

      const second = await store(mine, summary(2, [["1"], ["2"], ["3", "warning"]]));
      expect(counts(second)).toEqual(["compared", 2, 0, 0, 0]);
      expect(second.findings.map(({ change }) => change)).toEqual([null, "new", "new"]);
      expect(await notifications()).toBe(1);
      expect(send.mock.calls[0]?.[1].details).toBe(
        "1 new error in the agent setup: dev-01 (AH-3004)",
      );

      expect(counts(await store(mine, summary(3, [["1"], ["2"], ["3", "warning"]])))).toEqual([
        "compared",
        0,
        0,
        0,
        0,
      ]);
      expect(await notifications()).toBe(0);

      expect(counts(await store(mine, summary(4, [["1"]], PARTIAL)))).toEqual([
        "partial",
        0,
        0,
        0,
        2,
      ]);
      expect((await environments(mine.key))[0]).toMatchObject({
        latest: { complete: false, errors: 1 },
        open: { critical: 0, errors: 2, warnings: 1, info: 0 },
      });
      expect(await notifications()).toBe(0);
      expect(await openEvents()).toBe(1);

      const fixed = await store(mine, summary(6, [["1"]]));
      expect(counts(fixed)).toEqual(["compared", 0, 0, 2, 0]);
      expect(fixed.resolvedFindings.map((f) => f.fingerprint[0]).sort()).toEqual(["2", "3"]);
      expect(await notifications()).toBe(0);
      expect(await openEvents()).toBe(0);

      // An older scan that arrives now neither reopens the problem nor becomes the latest one.
      const late = await store(mine, summary(5, [["1"], ["2"], ["4"]]));
      expect(counts(late)).toEqual(["late", 0, 0, 0, 0]);
      expect((await environments(mine.key))[0]).toMatchObject({
        latest: { id: fixed.id },
        open: { errors: 1, warnings: 0 },
      });
      expect(await notifications()).toBe(0);

      const back = await store(mine, summary(7, [["1"], ["2"]]));
      expect(counts(back)).toEqual(["compared", 0, 1, 0, 0]);
      expect(back.findings.map(({ change }) => change)).toEqual([null, "reopened"]);
      expect(await notifications()).toBe(1);
      expect(await openEvents()).toBe(1);

      // A problem from the baseline is reported only after a fix and a return.
      await store(mine, summary(8, [["2"]]));
      expect(await notifications()).toBe(0);
      await store(mine, summary(9, [["1"], ["2"]]));
      expect(await notifications()).toBe(1);

      const { data } = await call(
        mine.key,
        `/api/agent-health/environments/${back.environmentId}/scans?limit=2&offset=1&from=${new Date(
          START + 3 * 3_600_000,
        ).toISOString()}`,
      );
      expect(data.total).toBe(7);
      expect(data.data).toHaveLength(2);
      expect(data.data[0].id).not.toBe(back.id);
      expect(data.data[1].id).toBe(back.id);
      expect(data.data[0]).not.toHaveProperty("findings");
    });

    it("tries again when no channel took the notification", async () => {
      await store(mine, summary(10, [["1"], ["2"], ["5", "critical"]]));
      send.mockResolvedValueOnce({ ok: false });
      expect(await notifications()).toBe(1);
      expect(await notifications()).toBe(1);
      expect(await notifications()).toBe(0);
      await store(mine, summary(11, []));
      await notifications();
      expect(await openEvents()).toBe(0);
    });

    it("compares only the same folders and areas", async () => {
      const mcpOnly: Upload["coverage"] = [
        { client: "codex", component: "mcp", result: "checked", count: 2 },
        { component: "skill", result: "skipped", reason: "not-requested", count: 1 },
        { component: "plugin", result: "skipped", reason: "not-requested", count: 1 },
      ];
      await store(mine, summary(12, [["6"]]));
      const other = await store(mine, summary(13, [], { coverage: mcpOnly }));
      expect(counts(other)).toEqual(["baseline", 0, 0, 0, 0]);
      const folder = { scopeId: `scope_${"b".repeat(32)}` };
      expect(counts(await store(mine, summary(14, [], folder)))[0]).toBe("baseline");
      expect(counts(await store(mine, summary(15, [["6"]])))).toEqual(["compared", 0, 0, 0, 0]);
    });
  });

  it("keeps two projects with the same names and scan IDs apart", async () => {
    const [a, b] = [await project("a"), await project("b")];
    const body = summary(1, [["1"]]);
    const first = await store(a, body);
    const same = await call(a.key, "/api/agent-health/scans", { ...body, findings: body.findings });
    expect([same.status, same.data]).toEqual([200, { id: first.id, duplicate: true }]);
    const changed = { ...summary(1, []), scanId: body.scanId };
    expect((await call(a.key, "/api/agent-health/scans", changed)).status).toBe(409);

    expect(await environments(b.key)).toEqual([]);
    const second = await store(b, changed);
    expect(second.changes.status).toBe("baseline");
    expect((await environments(a.key))[0]?.latest?.errors).toBe(1);
    expect((await environments(b.key))[0]?.latest?.errors).toBe(0);

    const foreign = [
      `/api/agent-health/scans/${first.id}`,
      `/api/agent-health/environments/${first.environmentId}/scans`,
    ];
    for (const path of foreign) expect((await call(b.key, path)).status).toBe(404);
    const query = `?projectId=${a.id}`;
    expect((await call(b.key, `/api/agent-health/environments${query}`)).status).toBe(403);
    expect((await call(b.key, `/api/agent-health/scans${query}`, body)).status).toBe(403);
    expect((await call("", "/api/agent-health/scans", body)).status).toBe(401);
    expect((await call("", "/api/agent-health/environments")).status).toBe(401);
    expect((await call(ADMIN, "/api/agent-health/scans", body)).status).toBe(400);
    const none = `/api/agent-health/scans?projectId=${randomUUID()}`;
    expect((await call(ADMIN, none, body)).status).toBe(404);
  });

  it("accepts one of several equal uploads at the same moment", async () => {
    const mine = await project("parallel");
    const body = summary(1, [["1"]]);
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => call(mine.key, "/api/agent-health/scans", body)),
    );
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 200, 200, 200, 201]);
    const others = Array.from({ length: 5 }, (_, i) =>
      summary(2 + i, [["1"]], { environment: `host-${i}` }),
    );
    const more = await Promise.all(
      others.map((other) => call(mine.key, "/api/agent-health/scans", other)),
    );
    expect(more.map(({ status }) => status)).toEqual([201, 201, 201, 201, 201]);
    const rules = await db.select().from(alerts).where(eq(alerts.projectId, mine.id));
    expect(rules).toHaveLength(1);
  });

  it("removes old scans but keeps the baseline and open problems", async () => {
    const mine = await project("cleanup");
    const day = 24;
    await store(mine, summary(-60 * day, [["1"], ["2"]]));
    const last = await store(mine, summary(-59 * day, [["1"]]));
    await db
      .update(agentHealthFindings)
      .set({ resolvedAt: new Date(START - 59 * day * 3_600_000) })
      .where(
        and(
          eq(agentHealthFindings.fingerprint, "2".repeat(32)),
          eq(
            agentHealthFindings.seriesId,
            db
              .select({ id: agentHealthSeries.id })
              .from(agentHealthSeries)
              .where(eq(agentHealthSeries.environmentId, last.environmentId)),
          ),
        ),
      );
    expect((await call(ADMIN, "/api/admin/cleanup", {})).status).toBe(200);

    const [environment] = await environments(mine.key);
    expect(environment).toMatchObject({ name: "dev-01", latest: null, open: null });
    const next = await store(mine, summary(0, [["1"], ["3"]]));
    expect(counts(next)).toEqual(["compared", 1, 0, 0, 0]);
    expect(next.changes.comparedTo?.id).toBe(last.id);
    const [row] = await db.select().from(projects).where(eq(projects.id, mine.id));
    expect(row).toBeDefined();
  });
});
