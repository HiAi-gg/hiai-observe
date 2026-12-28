import { beforeEach, expect, it, vi } from "vitest";

const sink = vi.hoisted(() => ({
  values: vi.fn().mockResolvedValue(undefined),
  publish: vi.fn().mockResolvedValue(1),
  lpush: vi.fn().mockResolvedValue(1),
  ltrim: vi.fn().mockResolvedValue("OK"),
  lrange: vi.fn().mockResolvedValue([]),
}));

vi.mock("../../src/store/db.js", () => ({ db: { insert: () => ({ values: sink.values }) } }));
vi.mock("../../src/store/redis.js", () => ({ redis: sink }));

import { parseOTLPLogs } from "../../src/ingestion/otlp-parser.js";
import { getRecentLogs, publishLog } from "../../src/store/log-pubsub.js";
import { insertLogs } from "../../src/store/logs.js";

beforeEach(() => vi.clearAllMocks());

it("redacts the OTLP body, resource and attributes before the Postgres insert", async () => {
  const cases = parseOTLPLogs(
    [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "fixture-service" } },
            { key: "process.env", value: { stringValue: '{"HOME":"private-home"}' } },
          ],
        },
        scopeLogs: [
          {
            logRecords: [
              {
                timeUnixNano: "1700000000000000000",
                body: { stringValue: '{"status":502,"password":"private-message"}' },
                attributes: [
                  {
                    key: "http.request.header.authorization",
                    value: { stringValue: "private-header" },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    "550e8400-e29b-41d4-a716-446655440000",
  );
  await insertLogs(cases);
  const stored = JSON.stringify(sink.values.mock.calls);
  expect(stored).not.toContain("private-");
  expect(stored).toContain("fixture-service");
  expect(stored).toContain("502");
});

it("redacts the Redis publication and retained entries before delivery", async () => {
  const entry = {
    id: "fixture",
    container_id: "docker-id",
    container_name: "hiai-kit",
    stream: "stderr" as const,
    timestamp: "2026-12-11T21:59:54Z",
    message: '{"upstreamStatus":401,"authorization":"private-token","env":{"private-field":123}}',
  };
  await publishLog(entry);
  expect(JSON.stringify([...sink.publish.mock.calls, ...sink.lpush.mock.calls])).not.toContain(
    "private-",
  );
  expect(JSON.stringify(sink.publish.mock.calls)).toContain("401");
  sink.lrange.mockResolvedValueOnce([JSON.stringify(entry)]);
  const recent = await getRecentLogs("docker-id");
  expect(JSON.stringify(recent)).not.toContain("private-");
  expect(JSON.parse(recent[0]?.message ?? "")).toHaveProperty("upstreamStatus", 401);
});
