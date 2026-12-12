import { describe, expect, it } from "vitest";
import { parseOTLPLogs } from "../../src/ingestion/otlp-parser.js";

function parse(logRecords: Array<Record<string, unknown>>) {
  return parseOTLPLogs([{ scopeLogs: [{ logRecords }] }], "fixture-project");
}

describe("OTLP log correlation IDs", () => {
  it("uses the same canonical IDs for JSON hex strings and decoded protobuf bytes", () => {
    const traceId = "11223344556677889900aabbccddeeff";
    const spanId = "11223344aabbccdd";
    const [json, decoded] = parse([
      { traceId: traceId.toUpperCase(), spanId: spanId.toUpperCase() },
      { traceId: Buffer.from(traceId, "hex"), spanId: Buffer.from(spanId, "hex") },
    ]);
    for (const row of [json, decoded]) {
      expect(row).toMatchObject({ traceId, spanId });
    }
  });

  it("leaves absent or malformed correlation unindexed and preserves existing raw fields", () => {
    const [missing, zero, invalid] = parse([
      {},
      { traceId: "0".repeat(32), spanId: "0".repeat(16) },
      { traceId: "invalid-trace", spanId: "invalid-span" },
    ]);
    for (const row of [missing, zero, invalid]) {
      expect(row?.traceId).toBeUndefined();
      expect(row?.spanId).toBeUndefined();
    }
    expect(invalid?.raw).toMatchObject({ traceId: "invalid-trace", spanId: "invalid-span" });
  });
});
