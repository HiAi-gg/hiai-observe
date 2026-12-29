import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Upload } from "../../packages/hiai-observe/src/doctor/contract.js";

const MARKER = "MARKER-7f3a";
const scope = vi.fn();
const store = {
  storeScan: vi.fn(),
  listEnvironments: vi.fn(async () => ({ data: [], total: 0 })),
  environmentProject: vi.fn(),
  listScans: vi.fn(async () => ({ data: [], total: 0 })),
  getScan: vi.fn(),
};
const logged: unknown[] = [];
const log = (...args: unknown[]) => logged.push(args);
vi.mock("../../src/store/agent-health.js", () => store);
vi.mock("../../src/lib/logger.js", () => ({
  logger: { info: log, warn: log, error: log, debug: log },
}));
vi.mock("../../src/lib/project-scope.js", () => ({
  applyScope: scope,
  isScope: (value: object) => !("error" in value),
  assertResourceProject: (row: string | undefined, mine: string | undefined, admin: boolean) =>
    (admin && !mine) || (!!row && row === mine),
}));

const { agentHealthRoutes } = await import("../../src/api/agent-health.js");

const ID = "11111111-1111-4111-8111-111111111111";
const summary = (): Upload => ({
  schemaVersion: 1,
  scanId: ID,
  scannedAt: "2026-12-28T12:00:00.000Z",
  scannerVersion: "0.3.2",
  environment: "dev-01",
  scopeId: `scope_${"a".repeat(32)}`,
  coverage: [{ client: "codex", component: "mcp", result: "checked", count: 1 }],
  summary: { checked: 1, critical: 0, errors: 1, warnings: 0, info: 0 },
  findings: [
    {
      code: "AH-3004",
      severity: "error",
      client: "codex",
      component: "mcp",
      fingerprint: "b".repeat(32),
    },
  ],
});

const call = (path: string, init?: RequestInit) =>
  agentHealthRoutes.handle(new Request(`http://localhost/api/agent-health${path}`, init));
const post = (body: string | Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) =>
  call("/scans", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });

beforeEach(() => {
  vi.clearAllMocks();
  logged.length = 0;
  scope.mockResolvedValue({ projectId: "p1", admin: false });
  store.storeScan.mockResolvedValue({ status: "created", id: ID });
});

describe("POST /api/agent-health/scans", () => {
  it("stores a summary in the project of the key", async () => {
    const res = await post(JSON.stringify(summary()));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: ID, duplicate: false });
    expect(store.storeScan).toHaveBeenCalledWith("p1", summary());
    const packed = await post(gzipSync(JSON.stringify(summary())), { "content-encoding": "gzip" });
    expect(packed.status).toBe(201);
  });

  it("answers a repeat, a conflict and a missing project", async () => {
    store.storeScan.mockResolvedValueOnce({ status: "duplicate", id: ID });
    const repeat = await post(JSON.stringify(summary()));
    expect([repeat.status, await repeat.json()]).toEqual([200, { id: ID, duplicate: true }]);
    store.storeScan.mockResolvedValueOnce({ status: "conflict" });
    expect((await post(JSON.stringify(summary()))).status).toBe(409);
    store.storeScan.mockResolvedValueOnce({ status: "no-project" });
    expect((await post(JSON.stringify(summary()))).status).toBe(404);
  });

  it("needs a project when an admin sends it", async () => {
    scope.mockResolvedValue({ projectId: undefined, admin: true });
    expect((await post(JSON.stringify(summary()))).status).toBe(400);
    expect(store.storeScan).not.toHaveBeenCalled();
  });

  it("rejects anything outside the contract without repeating it", async () => {
    const [finding] = summary().findings;
    const bad: Array<[string, object, string]> = [
      ["unknown field", { ...summary(), [MARKER]: MARKER }, "body"],
      ["unknown nested field", { findings: [{ ...finding, path: MARKER }] }, "findings.0"],
      ["free text code", { findings: [{ ...finding, code: MARKER }] }, "findings.0.code"],
      [
        "readable hash",
        { findings: [{ ...finding, fingerprint: MARKER }] },
        "findings.0.fingerprint",
      ],
      ["path as environment", { environment: `/home/${MARKER}` }, "environment"],
      ["path as scope", { scopeId: `/home/${MARKER}` }, "scopeId"],
      ["text as version", { scannerVersion: `0.3.2-${MARKER}` }, "scannerVersion"],
      ["wrong type", { scanId: 5 }, "scanId"],
      ["other schema", { schemaVersion: 2 }, "schemaVersion"],
      ["wrong error count", { summary: { ...summary().summary, errors: 0 } }, "summary.errors"],
      ["wrong check count", { summary: { ...summary().summary, checked: 9 } }, "summary.checked"],
      ["same finding twice", { findings: [finding, finding] }, "findings"],
      ["future", { scannedAt: "2999-01-01T00:00:00Z" }, "scannedAt"],
      ["too many", { findings: Array.from({ length: 1001 }, () => finding) }, "findings"],
    ];
    for (const [name, change, at] of bad) {
      const res = await post(JSON.stringify({ ...summary(), ...change }));
      const text = await res.text();
      expect(res.status, name).toBe(400);
      expect(JSON.parse(text).at, name).toContain(at);
      expect(text, name).not.toContain(MARKER);
    }
    for (const [body, headers, status] of [
      [`{"${MARKER}`, {}, 400],
      [`"${MARKER.repeat(30_000)}"`, {}, 413],
      ["x", { "content-encoding": MARKER }, 415],
    ] as const) {
      const res = await post(body, headers);
      expect(res.status).toBe(status);
      expect(await res.text()).not.toContain(MARKER);
    }
    expect(store.storeScan).not.toHaveBeenCalled();
    expect(JSON.stringify(logged)).not.toContain(MARKER);
  });

  it("does not log the query values of a database error", async () => {
    store.storeScan.mockRejectedValue(
      new Error(`Failed query: insert ... params: ${MARKER}`, {
        cause: Object.assign(new Error(MARKER), { code: "ECONNREFUSED" }),
      }),
    );
    const res = await post(JSON.stringify(summary()));
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain(MARKER);
    expect(JSON.stringify(logged)).toContain("ECONNREFUSED");
    expect(JSON.stringify(logged)).not.toContain(MARKER);
  });
});

describe("reading Agent Health", () => {
  it("limits the list to the project", async () => {
    expect((await call("/environments?limit=9999")).status).toBe(200);
    expect(store.listEnvironments).toHaveBeenCalledWith("p1", 200, 0);
  });

  it("hides environments and scans of another project", async () => {
    store.environmentProject.mockResolvedValue("p2");
    store.getScan.mockResolvedValue({ id: ID, projectId: "p2" });
    expect((await call(`/environments/${ID}/scans`)).status).toBe(404);
    expect((await call(`/scans/${ID}`)).status).toBe(404);
    expect(store.listScans).not.toHaveBeenCalled();
  });

  it("passes the time range on", async () => {
    store.environmentProject.mockResolvedValue("p1");
    const res = await call(`/environments/${ID}/scans?from=2026-12-01T00:00:00Z&limit=5&offset=10`);
    expect(await res.json()).toEqual({ data: [], total: 0, limit: 5, offset: 10 });
    expect(store.listScans).toHaveBeenCalledWith(ID, {
      from: new Date("2026-12-01T00:00:00Z"),
      to: undefined,
      limit: 5,
      offset: 10,
    });
    store.environmentProject.mockResolvedValue(undefined);
    expect((await call(`/environments/${ID}/scans`)).status).toBe(404);
  });

  it("returns the scope error", async () => {
    scope.mockImplementation(async ({ set }: { set: { status: number } }) => {
      set.status = 401;
      return { error: "Unauthorized" };
    });
    for (const path of ["/environments", `/environments/${ID}/scans`, `/scans/${ID}`]) {
      expect((await call(path)).status).toBe(401);
    }
    expect((await post("{}")).status).toBe(401);
  });
});
