/** Bytes captured from the OpenTelemetry Node SDK, so the schema itself is under test. */
import { describe, expect, it } from "vitest";
import {
  parseOTLPLogs,
  parseOTLPMetrics,
  parseOTLPTraces,
} from "../../src/ingestion/otlp-parser.js";
import {
  decodeLogsRequestProto,
  decodeMetricsRequestProto,
  decodeTraceRequestProto,
} from "../../src/ingestion/otlp-proto.js";
import payload from "../fixtures/otlp-node-sdk.json";

const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, "base64"));

describe("OTLP protobuf from the OpenTelemetry Node SDK", () => {
  it("reads spans with their times and typed attributes", () => {
    const [span] = parseOTLPTraces(decodeTraceRequestProto(bytes(payload.traces)), "p");
    expect(span).toMatchObject({
      name: "chat",
      kind: "CLIENT",
      startTimeUnixNano: "1798300800000000000",
      endTimeUnixNano: "1798300800250000000",
      status: "error",
      attributes: {
        "service.name": "checkout",
        "gen_ai.usage.input_tokens": "1200",
        temperature: "0.5",
        cached: "false",
        tags: '["a","b"]',
      },
      events: [
        { name: "retry", timeUnixNano: "1798300800100000000", attributes: { attempt: "2" } },
      ],
    });
  });

  it("reads counters, gauges and histograms", () => {
    const rows = parseOTLPMetrics(decodeMetricsRequestProto(bytes(payload.metrics)), "p");
    expect(rows.map((row) => [row.name, row.attributes.metric_value])).toEqual([
      ["orders", "3"],
      ["load", "0.75"],
      ["latency", "40"],
    ]);
    expect(rows[0]?.attributes.region).toBe("eu");
    expect(rows[2]?.attributes.metric_count).toBe("2");
  });

  it("reads log records", () => {
    const [log] = parseOTLPLogs(decodeLogsRequestProto(bytes(payload.logs)), "p");
    expect(log).toMatchObject({
      containerName: "checkout",
      level: "ERROR",
      message: "payment declined",
    });
    expect(new Date(log?.timestamp ?? 0).toISOString()).toBe("2026-12-26T16:00:00.000Z");
    expect(log?.raw).toMatchObject({ attributes: { amount: "42" } });
  });
});
