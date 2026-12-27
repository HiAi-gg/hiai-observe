/**
 * Protocol-level checks against a running server and a real database, using
 * the exact shapes the Sentry, OpenTelemetry and Mastra clients send.
 * Run with INTEGRATION=1.
 */

import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTokenUsage } from "../../src/mastra/token-aggregator.js";
import { cleanupTestData, createTestProject, TEST_API_KEY, TEST_BASE_URL } from "./helpers.js";

const auth = () => ({ Authorization: `Bearer ${TEST_API_KEY}` });
const id = (char: string, length: number) => char.repeat(length);

async function api(path: string) {
  const res = await fetch(`${TEST_BASE_URL}${path}`, { headers: auth() });
  expect(res.status, path).toBe(200);
  return res.json();
}

function attributes(values: Record<string, string | number>) {
  return Object.entries(values).map(([key, value]) => ({
    key,
    value: typeof value === "number" ? { intValue: value } : { stringValue: value },
  }));
}

describe.skipIf(process.env.INTEGRATION !== "1")("telemetry clients", () => {
  let projectId: string;

  beforeAll(async () => {
    projectId = await createTestProject("telemetry-clients");
    const span = (spanId: string, values: Record<string, string | number>) => ({
      traceId: id("a", 32),
      spanId,
      name: spanId,
      startTimeUnixNano: "1700000000000000000",
      endTimeUnixNano: "1700000001000000000",
      attributes: attributes(values),
      status: { code: 1 },
    });
    const usage = { "gen_ai.usage.input_tokens": 1000, "gen_ai.usage.output_tokens": 100 };
    const res = await fetch(`${TEST_BASE_URL}/v1/traces`, {
      method: "POST",
      headers: { ...auth(), "content-type": "application/json", "content-encoding": "gzip" },
      body: gzipSync(
        JSON.stringify({
          resourceSpans: [
            {
              scopeSpans: [
                {
                  spans: [
                    span("workflow", { "mastra.workflow": "checkout" }),
                    span("gen-1", { ...usage, "gen_ai.request.model": "gpt-6.2-sol" }),
                    span("gen-2", { ...usage, "gen_ai.request.model": "gpt-6-luna" }),
                    span("bad", { "gen_ai.usage.input_tokens": "not a number" }),
                  ],
                },
              ],
            },
          ],
        }),
      ),
    });
    expect(res.status).toBe(200);
  });

  afterAll(cleanupTestData);

  it("prices each model of a workflow separately", async () => {
    const byModel = await getTokenUsage({ projectId, groupBy: "model" });
    expect(byModel.map((row) => row.groupKey).sort()).toEqual(["gpt-6-luna", "gpt-6.2-sol"]);
    expect(byModel[0]).toMatchObject({
      promptTokens: 1000,
      completionTokens: 100,
      totalTokens: 1100,
    });

    const byWorkflow = await getTokenUsage({ projectId, groupBy: "workflow" });
    expect(byWorkflow).toHaveLength(1);
    expect(byWorkflow[0]).toMatchObject({
      groupKey: "checkout",
      totalTokens: 2200,
      requestCount: 2,
    });
    expect(byWorkflow[0]?.estimatedCostUsd).toBeCloseTo(
      byModel.reduce((sum, row) => sum + row.estimatedCostUsd, 0),
    );
  });

  it("serves AI cost and workflow latency over the API", async () => {
    const from = new Date(Date.now() - 3_600_000).toISOString();
    const stats = await api(`/api/traces/stats?projectId=${projectId}&groupBy=model&from=${from}`);
    expect(stats.tokenUsage).toHaveLength(2);
    expect(stats.latency).toHaveLength(1);
  });

  it("accepts a compressed Sentry envelope addressed to a numeric project", async () => {
    const lines = [
      {},
      { type: "event" },
      { event_id: id("e", 32), level: "warning", message: "numeric dsn" },
      { type: "session" },
      { sid: "1" },
      { type: "transaction" },
      {
        transaction: "GET /cart",
        start_timestamp: 1_700_000_000,
        timestamp: 1_700_000_001,
        contexts: { trace: { trace_id: id("b", 32), span_id: id("b", 16), status: "ok" } },
      },
      { type: "log" },
      { items: [{ timestamp: Date.now() / 1000, level: "error", body: "sentry log line" }] },
    ];
    const res = await fetch(`${TEST_BASE_URL}/api/1/envelope/`, {
      method: "POST",
      headers: {
        "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${TEST_API_KEY}`,
        "content-type": "application/x-sentry-envelope",
        "content-encoding": "gzip",
      },
      body: gzipSync(lines.map((line) => JSON.stringify(line)).join("\n")),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: id("e", 32) });

    const issues = await api("/api/issues");
    expect(issues.data.map((issue: { title: string }) => issue.title)).toEqual(["numeric dsn"]);
    expect((await api(`/api/traces/${id("b", 32)}`)).spans[0].name).toBe("GET /cart");
    expect((await api("/api/logs?search=sentry%20log")).data.logs).toHaveLength(1);
  });

  it("keeps a key bound to its own project", async () => {
    const post = (path: string) =>
      fetch(`${TEST_BASE_URL}${path}`, { method: "POST", body: '{}\n{"type":"event"}\n{}' });
    const other = "00000000-0000-4000-8000-000000000000";
    expect((await post(`/api/${other}/envelope/?sentry_key=${TEST_API_KEY}`)).status).toBe(403);
    expect((await post("/api/1/envelope/")).status).toBe(401);
    const read = await fetch(`${TEST_BASE_URL}/api/issues?sentry_key=${TEST_API_KEY}`);
    expect(read.status).toBe(401);
  });
});
