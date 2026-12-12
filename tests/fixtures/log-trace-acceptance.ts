import assert from "node:assert/strict";
import { Elysia } from "elysia";

const database = new URL(process.env.DATABASE_URL ?? "");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(database.hostname, "127.0.0.1");
assert.match(database.pathname, /^\/hiai_observe_trace_fixture_\d+$/);

const { logsPlugin } = await import("../../src/api/logs.js");
const { otlpRoutes } = await import("../../src/api/otlp.js");
const { tracesRoutes } = await import("../../src/api/traces.js");
const { db } = await import("../../src/store/db.js");
const { projects } = await import("../../src/store/schema.js");
const { insertTraces } = await import("../../src/store/traces.js");
const app = new Elysia().use(otlpRoutes).use(logsPlugin).use(tracesRoutes);
const traceId = "1020304050607080a0b0c0d0e0f01234";
const differentTraceId = "1120304050607080a0b0c0d0e0f01234";
const spanId = "1234567890abcdef";
const upperLegacyId = "0123456789ABCDEF1234567890ABCDEF";
const projectIds = ["6daf77c1-c714-49f7-bd65-bce53d201001", "6daf77c1-c714-49f7-bd65-bce53d201002"];
const keys = ["testa001-only-observe-fixture", "testb002-only-observe-fixture"];
const adminKey = process.env.ADMIN_API_KEY!;
assert.equal(adminKey, "test-only-observe-instance-credential");

await db.insert(projects).values(
  await Promise.all(
    projectIds.map(async (id, index) => ({
      id,
      name: "Synthetic " + index,
      slug: "correlation-fixture-" + index,
      apiKeyHash: await Bun.password.hash(keys[index]!, "bcrypt"),
      keyPrefix: keys[index]!.slice(0, 8),
    })),
  ),
);
await insertTraces(
  projectIds.flatMap((projectId, index) =>
    [traceId, differentTraceId].map((id) => ({
      projectId,
      traceId: id,
      spanId,
      parentSpanId: null,
      name: "fixture span " + index,
      kind: "INTERNAL",
      startTimeUnixNano: "1781950657000000000",
      endTimeUnixNano: "1781950659000000000",
      attributes: {},
      status: "ok",
      statusMessage: null,
      events: [],
    })),
  ),
);

await insertTraces([
  {
    projectId: projectIds[0]!,
    traceId: upperLegacyId,
    spanId,
    parentSpanId: null,
    name: "historical uppercase OTLP span",
    kind: "INTERNAL",
    startTimeUnixNano: "1781950657000000000",
    endTimeUnixNano: "1781950659000000000",
    attributes: {},
    status: "ok",
    statusMessage: null,
    events: [],
  },
]);

function head(key: string) {
  return { authorization: "Bearer " + key, "content-type": "application/json" };
}

for (const [index, key] of keys.entries()) {
  const response = await app.handle(
    new Request("http://localhost/v1/logs", {
      method: "POST",
      headers: head(key),
      body: JSON.stringify({
        resourceLogs: [
          {
            scopeLogs: [
              {
                logRecords: [
                  {
                    traceId: traceId.toUpperCase(),
                    spanId,
                    body: { stringValue: "fixture match " + index },
                  },
                  {
                    traceId: differentTraceId,
                    body: { stringValue: "fixture off-trace " + index },
                  },
                  { traceId: "0".repeat(32), body: { stringValue: "fixture no trace " + index } },
                  ...(index === 0
                    ? [{ traceId: upperLegacyId, body: { stringValue: "historical trace log" } }]
                    : []),
                ],
              },
            ],
          },
        ],
      }),
    }),
  );
  assert.equal(response.status, 200, await response.clone().text());
}

const tracePath = "/api/traces/" + traceId;
const workflowPath = "/api/traces/workflows/" + traceId;
async function get(path: string, key: string, status = 200) {
  const response = await app.handle(new Request("http://localhost" + path, { headers: head(key) }));
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
}

for (const [index, key] of keys.entries()) {
  const own = projectIds[index]!;
  const other = projectIds[1 - index]!;
  const logsPath = "/api/logs?traceId=" + traceId.toUpperCase();
  for (const mode of ["", "&search=fixture", "&regex=fixture", "&fuzzy=fixture"]) {
    const data = (await get(logsPath + mode, key)).data;
    assert.equal(Number(data.total), 1);
    assert.deepEqual(
      data.logs.map(
        (log: { projectId: string; traceId: string; spanId: string; message: string }) => [
          log.projectId,
          log.traceId,
          log.spanId,
          log.message,
        ],
      ),
      [[own, traceId, spanId, "fixture match " + index]],
    );
  }
  await get(logsPath + "&projectId=" + other, key, 403);
  const ownLogs = await get("/api/logs", key);
  assert.equal(
    ownLogs.data.logs.find(
      (log: { message: string }) => log.message === "fixture no trace " + index,
    ).traceId,
    null,
  );

  for (const path of [tracePath, workflowPath]) {
    const result = await get(path, key);
    assert.deepEqual(
      result.spans.map((span: { projectId: string; name: string }) => [span.projectId, span.name]),
      [[own, "fixture span " + index]],
    );
    await get(path + "?projectId=" + other, key, 403);
    const adminResult = await get(path + "?projectId=" + own, adminKey);
    assert.deepEqual(
      adminResult.spans.map((span: { projectId: string }) => span.projectId),
      [own],
    );
  }
}
await get(tracePath, adminKey, 404);
await get("/api/logs?traceId=invalid", keys[0]!, 422);
const historicLogs = await get("/api/logs?traceId=" + upperLegacyId, keys[0]!);
assert.equal(Number(historicLogs.data.total), 1);
const historicalPath = "/api/traces/" + historicLogs.data.logs[0].traceId;
const oldSpan = await get(historicalPath, keys[0]!);
assert.deepEqual(
  oldSpan.spans.map((span: { name: string }) => span.name),
  ["historical uppercase OTLP span"],
);
await get(historicalPath, keys[1]!, 404);
await get(historicalPath + "?projectId=" + projectIds[1]!, adminKey, 404);

console.log(
  "PASS OTLP JSON, correlation in all log searches, two isolated tenants, scoped trace and workflow details, and no ambiguous admin trace.",
);
process.exit(0);
