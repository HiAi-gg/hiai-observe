import { createHash } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import { Elysia } from "elysia";
import { beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({
  NODE_ENV: "test",
  ADMIN_API_KEY: "legacy-admin-fixture",
  OBSERVE_ISSUE_READ_GRANTS: "[]",
}));
const select = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/config.js", () => ({ config }));
vi.mock("../../src/store/db.js", () => ({ db: { select } }));

const { issuesPlugin } = await import("../../src/api/issues.js");
const { authGuard, resolveProjectId } = await import("../../src/middleware/auth.js");
const { tenantScopePlugin } = await import("../../src/middleware/tenant-scope.js");
const { hashApiKey, lookupProject } = await import("../../src/lib/auth.js");
const { requireAdminKey } = await import("../../src/lib/admin-auth.js");

const projectId = "550e8400-e29b-41d4-a716-446655440000";
const otherId = "660e8400-e29b-41d4-a716-446655440001";
const issueKey = `oir_${"2".repeat(64)}`;
const traceKey = `otr_${"1".repeat(64)}`;
const digest = createHash("sha256").update(issueKey).digest("hex");
const write = vi.fn();
const trace = vi.fn(() => ({ allowed: true }));
const dialect = new PgDialect();
const app = new Elysia()
  .derive(async ({ request }) => ({ projectId: await resolveProjectId(request) }))
  .onBeforeHandle(authGuard)
  .use(tenantScopePlugin)
  .use(issuesPlugin)
  .get("/api/traces", trace)
  .post("/api/admin/fixture", write)
  .post("/v1/traces", write);

function send(
  path: string,
  method = "GET",
  headers: HeadersInit = { authorization: `Bearer ${issueKey}` },
) {
  if (method === "PATCH") {
    const jsonHeaders = new Headers(headers);
    jsonHeaders.set("content-type", "application/json");
    return app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: jsonHeaders,
        body: JSON.stringify({ status: "resolved" }),
      }),
    );
  }
  return app.handle(new Request(`http://localhost${path}`, { method, headers }));
}

beforeEach(() => {
  select.mockReset();
  write.mockReset();
  trace.mockClear();
  config.ADMIN_API_KEY = "legacy-admin-fixture";
  config.OBSERVE_ISSUE_READ_GRANTS = JSON.stringify([{ projectId, sha256: digest }]);
});

describe("project-bound issue-list credential", () => {
  it("uses the shared filtered, bounded query and selects only issue summaries", async () => {
    const row = {
      id: otherId,
      projectId,
      status: "unresolved",
      count: 2,
      lastSeen: "2026-12-01T10:00:00Z",
      fingerprint: "fixture",
    };
    select.mockImplementation((projection) => {
      expect(Object.keys(projection)).not.toContain("metadata");
      const count = Object.hasOwn(projection, "value");
      if (!count)
        expect(Object.keys(projection)).toEqual([
          "id",
          "projectId",
          "status",
          "count",
          "lastSeen",
          "fingerprint",
        ]);
      return {
        from: () => ({
          where: (where: Parameters<typeof dialect.sqlToQuery>[0]) => {
            const sql = dialect.sqlToQuery(where);
            expect(sql.sql).toContain('"issues"."project_id"');
            expect(sql.params).toEqual([projectId, "unresolved"]);
            return count
              ? Promise.resolve([{ value: 1 }])
              : {
                  orderBy: () => ({
                    limit: (limit: number) => {
                      expect(limit).toBe(20);
                      return {
                        offset: (offset: number) => {
                          expect(offset).toBe(0);
                          return Promise.resolve([row]);
                        },
                      };
                    },
                  }),
                };
          },
        }),
      };
    });
    const r = await send(`/api/issues?projectId=${projectId}&status=unresolved&limit=20&offset=0`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(await r.json()).toEqual({ data: [row], total: 1, limit: 20, offset: 0 });
    expect(select).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["", 400],
    [`?projectId=${projectId}&projectId=${projectId}`, 400],
    ["?tenantId=would-look-up-a-tenant", 400],
    [`?project_id=${projectId}`, 400],
    [`?projectId=${projectId}&tenantId=alternate`, 400],
    [`?projectId=${projectId}&limit=0`, 400],
    [`?projectId=${projectId}&limit=101`, 400],
    [`?projectId=${projectId}&offset=10001`, 400],
    [`?projectId=${projectId}&offset=1&offset=2`, 400],
    [`?projectId=${projectId}&search=${"a".repeat(201)}`, 400],
    [`?projectId=${projectId}&level=unknown%20shape`, 400],
    [`?projectId=${projectId}&status=any`, 400],
    [`?projectId=${projectId}&traceId=ignored`, 400],
    [`?projectId=${otherId}`, 403],
  ])("rejects %s before any project or issue read", async (query, expected) => {
    const r = await send(`/api/issues${query}`);
    expect(r.status).toBe(expected);
    expect(select).not.toHaveBeenCalled();
  });

  it.each([
    "[]",
    "invalid",
    JSON.stringify([
      { projectId, sha256: digest },
      { projectId: otherId, sha256: digest },
    ]),
  ])("rejects missing, invalid or ambiguous grant configuration before SELECT", async (grants) => {
    config.OBSERVE_ISSUE_READ_GRANTS = grants;
    expect((await send(`/api/issues?projectId=${projectId}`)).status).toBe(403);
    expect(select).not.toHaveBeenCalled();
  });

  it("rejects cross-family, alternate credential forms, and both public and protected writes", async () => {
    for (const [path, method] of [
      ["/api/issues/", "GET"],
      [`/api/issues/${otherId}`, "GET"],
      ["/api/traces", "GET"],
      ["/api/issues", "HEAD"],
      [`/api/issues/${otherId}`, "PATCH"],
      ["/api/admin/fixture", "POST"],
      ["/v1/traces", "POST"],
    ])
      expect((await send(path, method)).status).toBe(403);
    for (const headers of [
      { authorization: `Bearer ${traceKey}` },
      { "x-api-key": issueKey },
      { authorization: `Basic ${Buffer.from(`${issueKey}:fixture`).toString("base64")}` },
      { authorization: `Bearer ${issueKey}`, "x-api-key": "legacy-admin-fixture" },
    ])
      expect(
        (await send(`/api/issues?projectId=${projectId}`, "GET", headers as HeadersInit)).status,
      ).toBe(403);
    expect(write).not.toHaveBeenCalled();
    expect(trace).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it.each([issueKey, traceKey, "oir_invalid", "otr_invalid"])(
    "keeps scoped key families out of normal API key stores",
    async (key) => {
      config.ADMIN_API_KEY = key;
      expect(requireAdminKey({ authorization: `Bearer ${key}` }).ok).toBe(false);
      expect(requireAdminKey({ "x-api-key": key }).ok).toBe(false);
      expect(await lookupProject(key)).toBeNull();
      await expect(hashApiKey(key)).rejects.toThrow("Scoped read keys");
      expect(select).not.toHaveBeenCalled();
    },
  );
});
