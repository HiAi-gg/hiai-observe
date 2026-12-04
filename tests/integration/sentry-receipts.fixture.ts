import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { and, eq, sql } from "drizzle-orm";
import { Elysia } from "elysia";
import { eventsPlugin } from "../../src/api/events.js";
import { sentryIngestPlugin } from "../../src/api/sentry-ingest.js";
import { authGuard } from "../../src/middleware/auth.js";
import { client, db } from "../../src/store/db.js";
import { events, issues, projects, sentryIngestReceipts } from "../../src/store/schema.js";

const database = new URL(process.env.DATABASE_URL ?? "");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(database.hostname, "127.0.0.1");
assert.match(database.pathname, /^\/app_observe_receipt_[a-f0-9]+$/);
const holdPath = process.env.OBSERVE_RECEIPT_FIXTURE_DESCRIPTOR;
const stopFile = holdPath && `${holdPath}.stop`;
const key = `receipt-key-${crypto.randomUUID()}`;
const otherKey = `other-project-${crypto.randomUUID()}`;
async function project(slug: string, apiKey: string) {
  const [row] = await db
    .insert(projects)
    .values({
      name: slug,
      slug,
      keyPrefix: apiKey.slice(0, 8),
      apiKeyHash: await Bun.password.hash(apiKey, { algorithm: "bcrypt", cost: 4 }),
    })
    .returning({ id: projects.id });
  assert(row);
  return row.id;
}
const auth = (apiKey = key) => ({ authorization: `Bearer ${apiKey}` });
const fixture = new Elysia().onBeforeHandle(authGuard).use(sentryIngestPlugin).use(eventsPlugin);
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: fixture.fetch });
try {
  const projectId = await project("receipt-project", key);
  const foreign = await project("different-project", otherKey);
  const store = (id = projectId) => new URL(`/api/${id}/store`, server.url);
  const receipt = (id: string, scope = projectId, apiKey = key) =>
    fetch(`${store(scope).href}/receipts/${id}`, { headers: auth(apiKey) });
  const put = (body: Record<string, unknown>, id?: string, scope = projectId, apiKey = key) =>
    fetch(store(scope), {
      method: "POST",
      headers: {
        ...auth(apiKey),
        "content-type": "application/json",
        ...(id ? { "Idempotency-Key": id } : {}),
      },
      body: JSON.stringify(body),
    });
  const count = async (id: string) => {
    const row = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(events)
      .where(and(eq(events.projectId, projectId), eq(events.fingerprint, id)));
    return row[0]?.count;
  };
  const observedLevels = async (id: string) => {
    const response = await fetch(new URL("/api/events", server.url), { headers: auth() });
    assert.equal(response.status, 200);
    const { data } = (await response.json()) as { data: { fingerprint: string; level: string }[] };
    return data.filter((event) => event.fingerprint === id).map((event) => event.level);
  };
  const id = "a".repeat(32);
  const payload = {
    event_id: id,
    message: "Local receipt concurrency",
    level: "error",
    fingerprint: ["receipt", "fixture"],
    tags: { z: "end", a: "begin" },
  };
  const absent = await receipt(id);
  assert.equal(absent.status, 404);
  assert.equal(absent.headers.get("cache-control"), "no-store");
  assert.deepEqual(await absent.json(), { error: "Receipt not found" });
  assert.equal((await receipt(id, projectId, "bad-key")).status, 401);
  assert.equal((await receipt(id, foreign)).status, 403);
  assert.equal((await receipt("bad-id")).status, 400);
  assert.equal((await put(payload, "c".repeat(32))).status, 400);
  assert.equal((await put(payload, id, foreign)).status, 403);
  const original = await put(payload, id);
  assert.equal(original.status, 200);
  const acknowledged = await original.json();
  const normalized = JSON.stringify({
    event_id: id,
    fingerprint: payload.fingerprint,
    level: payload.level,
    message: payload.message,
    tags: { a: "begin", z: "end" },
  });
  assert.equal(acknowledged.payloadSha256, createHash("sha256").update(normalized).digest("hex"));
  assert.deepEqual(await observedLevels(id), ["error"]);
  assert.equal(acknowledged.id, id);
  assert.deepEqual(await (await receipt(id)).json(), acknowledged);
  const repeats = await Promise.all(
    Array.from({ length: 5 }, () =>
      put(
        {
          tags: { a: "begin", z: "end" },
          fingerprint: payload.fingerprint,
          message: payload.message,
          level: payload.level,
          event_id: id,
        },
        id,
      ),
    ),
  );
  for (const response of repeats) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), acknowledged);
  }
  assert.equal((await put({ ...payload, message: "Changed after acceptance" }, id)).status, 409);
  assert.equal(await count(id), 1);
  const raceId = "b".repeat(32);
  const race = await Promise.all(
    Array.from({ length: 6 }, () => put({ ...payload, event_id: raceId }, raceId)),
  );
  for (const response of race) assert.equal(response.status, 200);
  assert.equal(await count(raceId), 1);
  const issueRows = () =>
    db
      .select({ count: issues.count })
      .from(issues)
      .where(and(eq(issues.projectId, projectId), eq(issues.fingerprint, "receipt::fixture")));
  assert.deepEqual(await issueRows(), [{ count: 2 }]);
  assert.equal((await receipt(id, foreign, otherKey)).status, 404);
  assert.equal((await put(payload, id, foreign, otherKey)).status, 200);

  // Deliberately fail the event INSERT after the receipt claim and issue grouping.
  await client.unsafe(
    "alter table events add constraint fixture_reject_event check (message is distinct from 'Fixture rollback')",
  );
  const failingId = "c".repeat(32);
  const failure = await put(
    { ...payload, event_id: failingId, message: "Fixture rollback" },
    failingId,
  );
  assert.equal(failure.status, 500);
  assert.equal((await receipt(failingId)).status, 404);
  assert.equal(await count(failingId), 0);
  assert.deepEqual(await issueRows(), [{ count: 2 }]);
  assert.equal(
    (await put({ ...payload, event_id: failingId, level: "unsupported" }, failingId)).status,
    200,
  );
  assert.deepEqual(await observedLevels(failingId), ["info"]);
  assert.deepEqual(await issueRows(), [{ count: 3 }]);

  const legacy = "d".repeat(32);
  const body = { event_id: legacy, message: "Legacy SDK still works", level: "error" };
  assert.deepEqual(await (await put(body)).json(), { id: legacy });
  assert.equal((await receipt(legacy)).status, 404);
  assert.deepEqual(await (await put(body)).json(), { id: legacy });
  assert.equal(await count(legacy), 2);
  assert.deepEqual(await observedLevels(legacy), ["info", "info"]);

  const envelopeId = "e".repeat(32);
  const envelope = await fetch(new URL(`/api/${projectId}/envelope`, server.url), {
    method: "POST",
    headers: { ...auth(), "content-type": "text/plain" },
    body: [
      JSON.stringify({ event_id: envelopeId }),
      JSON.stringify({ type: "event" }),
      JSON.stringify({ ...body, event_id: envelopeId }),
    ].join("\n"),
  });
  assert.equal(envelope.status, 200);
  assert.deepEqual(await envelope.json(), { id: envelopeId });
  assert.deepEqual(await observedLevels(envelopeId), ["info"]);
  assert.equal((await receipt(envelopeId)).status, 404);
  assert.equal(
    (
      await db
        .select()
        .from(sentryIngestReceipts)
        .where(eq(sentryIngestReceipts.projectId, projectId))
    ).length,
    3,
  );

  console.log(
    "Native Sentry local HTTP: bound ack, foreign denied, same-body replay, changed-body 409, concurrent keys, atomic rollback, explicit event severity and legacy PASS",
  );
  if (holdPath && stopFile) {
    assert(!existsSync(stopFile));
    writeFileSync(
      holdPath,
      JSON.stringify({ origin: server.url.origin, projectId, projectKey: key }),
      { mode: 0o600, flag: "wx" },
    );
    try {
      console.log("Sender integration descriptor ready (0600)");
      const until = Date.now() + 180_000;
      while (!existsSync(stopFile) && Date.now() < until) await Bun.sleep(200);
    } finally {
      unlinkSync(holdPath);
      if (existsSync(stopFile)) unlinkSync(stopFile);
    }
  }
} finally {
  server.stop(true);
  await client.end({ timeout: 5 });
}

// The production pool sampler owns a process-lifetime timer.
process.exit(0);
