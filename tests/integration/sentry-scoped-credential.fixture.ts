import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { Elysia } from "elysia";

const database = new URL(process.env.DATABASE_URL ?? "");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(database.hostname, "127.0.0.1");
assert.match(database.pathname, /^\/app_observe_receipt_[a-f0-9]+$/);
const projectId = crypto.randomUUID();
const foreignId = crypto.randomUUID();
const token = `osi_${randomBytes(32).toString("hex")}`;
const fingerprint = ["hiai-capacity-v1", "rus", "/", "DISK_CRITICAL"];
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
process.env.OBSERVE_SENTRY_INGEST_GRANTS = JSON.stringify([{ projectId, sha256: sha256(token) }]);

const { sentryIngestPlugin } = await import("../../src/api/sentry-ingest.js");
const { issuesPlugin } = await import("../../src/api/issues.js");
const { authGuard } = await import("../../src/middleware/auth.js");
const { tenantScopePlugin } = await import("../../src/middleware/tenant-scope.js");
const { client, db } = await import("../../src/store/db.js");
const { events, issues, projects, sentryIngestReceipts } = await import(
  "../../src/store/schema.js"
);
const app = new Elysia()
  .onBeforeHandle(authGuard)
  .use(tenantScopePlugin)
  .use(issuesPlugin)
  .use(sentryIngestPlugin);
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
const get = (path: string, key = token, headers: HeadersInit = {}) =>
  fetch(new URL(path, server.url), { headers: { authorization: `Bearer ${key}`, ...headers } });
const payload = {
  event_id: randomBytes(16).toString("hex"),
  level: "error",
  message: "Synthetic disk sample",
  fingerprint,
};
const storePath = `/api/${projectId}/store`;
const receiptPath = `${storePath}/receipts/${payload.event_id}`;
const send = (path: string, event = payload, key = token, keyed = true) =>
  fetch(new URL(path, server.url), {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      ...(keyed ? { "Idempotency-Key": event.event_id } : {}),
    },
    body: JSON.stringify(event),
  });

try {
  await db.insert(projects).values([
    { id: projectId, name: "Synthetic capacity", slug: "synthetic-capacity", apiRole: "member" },
    { id: foreignId, name: "Foreign scope", slug: "foreign-scope", apiRole: "admin" },
  ]);
  const missing = await get(receiptPath);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "Receipt not found" });
  assert.equal(missing.headers.get("cache-control"), "no-store");
  assert.equal((await get(`/api/${foreignId}/store/receipts/${payload.event_id}`)).status, 403);
  assert.equal((await send(`/api/${foreignId}/store`)).status, 403);
  assert.equal((await send(`/api/${projectId}/envelope`)).status, 403);
  assert.equal((await get(`/api/issues?projectId=${projectId}`)).status, 403);
  assert.equal((await get(receiptPath, `oir_${randomBytes(32).toString("hex")}`)).status, 403);
  assert.equal((await get(receiptPath, token, { "x-api-key": token })).status, 403);
  assert.equal((await get(`${receiptPath}?tenantId=foreign`)).status, 403);
  assert.equal((await send(storePath, payload, token, false)).status, 400);
  assert.equal(
    (await send(storePath, payload, `osi_${randomBytes(32).toString("hex")}`)).status,
    403,
  );

  const same = await Promise.all(Array.from({ length: 5 }, () => send(storePath)));
  const expected = {
    id: payload.event_id,
    payloadSha256: sha256(
      JSON.stringify({
        event_id: payload.event_id,
        fingerprint,
        level: payload.level,
        message: payload.message,
      }),
    ),
  };
  for (const response of same) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), expected);
  }
  const readback = await get(receiptPath);
  assert.equal(readback.status, 200);
  assert.deepEqual(await readback.json(), expected);
  assert.equal(
    (await send(storePath, { ...payload, message: "Different synthetic sample" })).status,
    409,
  );

  await db.update(projects).set({ apiRole: "readonly" }).where(eq(projects.id, projectId));
  assert.equal((await get(receiptPath)).status, 200);
  assert.equal(
    (await send(storePath, { ...payload, event_id: randomBytes(16).toString("hex") })).status,
    403,
  );
  const receiptRows = await db
    .select()
    .from(sentryIngestReceipts)
    .where(eq(sentryIngestReceipts.projectId, projectId));
  const eventRows = await db.select().from(events).where(eq(events.projectId, projectId));
  const issueRows = await db
    .select()
    .from(issues)
    .where(and(eq(issues.projectId, projectId), eq(issues.fingerprint, fingerprint.join("::"))));
  assert.equal(receiptRows.length, 1);
  assert.equal(eventRows.length, 1);
  assert.deepEqual(
    issueRows.map((row) => row.count),
    [1],
  );
  assert.equal(issueRows.length, 1);
  assert.ok(issueRows[0]);
  const issueId = issueRows[0].id;
  await db.update(projects).set({ apiRole: "member" }).where(eq(projects.id, projectId));
  await db.update(issues).set({ status: "resolved" }).where(eq(issues.id, issueId));
  assert.equal((await send(storePath, payload)).status, 200);
  const readStatus = async () =>
    (
      await db
        .select({ status: issues.status, count: issues.count })
        .from(issues)
        .where(eq(issues.id, issueId))
    )[0];
  assert.deepEqual(await readStatus(), { status: "resolved", count: 1 });
  const capacity = {
    ...payload,
    event_id: randomBytes(16).toString("hex"),
    tags: { service: "hiai-capacity", node: "rus", mount: "/", condition: "DISK_CRITICAL" },
  };
  assert.equal((await send(storePath, capacity)).status, 200);
  assert.deepEqual(await readStatus(), { status: "unresolved", count: 2 });
  await db.update(issues).set({ status: "ignored" }).where(eq(issues.id, issueId));
  assert.equal(
    (await send(storePath, { ...capacity, event_id: randomBytes(16).toString("hex") })).status,
    200,
  );
  assert.deepEqual(await readStatus(), { status: "ignored", count: 3 });
  console.log("Scoped intake, duplicate reconciliation and capacity recurrence PASS.");
} finally {
  await server.stop(true);
  await client.end({ timeout: 1 });
}

// The runtime pool sampler is intended to live for the duration of a server.
process.exit(0);
