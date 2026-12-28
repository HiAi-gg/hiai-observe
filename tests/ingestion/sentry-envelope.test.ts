import { describe, expect, it } from "vitest";
import { parseEnvelopeItems, readEnvelope } from "../../src/ingestion/sentry-envelope.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const trace = { trace_id: "a".repeat(32), span_id: "b".repeat(16) };

function envelope(...items: Array<[string, unknown]>) {
  const lines = [JSON.stringify({ event_id: "c".repeat(32) })];
  for (const [type, payload] of items) {
    lines.push(JSON.stringify({ type }), JSON.stringify(payload));
  }
  const value = readEnvelope(bytes(lines.join("\n")));
  if (!value) throw new Error("Expected an envelope");
  return value;
}

describe("readEnvelope", () => {
  it("honours the length of a payload that contains newlines", () => {
    const attachment = "line one\n\n{not json}\n";
    const event = JSON.stringify({ message: "after" });
    const body = [
      "{}",
      `{"type":"attachment","length":${attachment.length}}`,
      attachment,
      '{"type":"event"}',
      event,
      "",
    ].join("\n");
    const parsed = readEnvelope(bytes(body));
    expect(parsed?.items.map((i) => i.type)).toEqual(["attachment", "event"]);
    expect(parsed?.items[1]?.payload).toEqual({ message: "after" });
  });

  it.each([
    ["not json", "hello"],
    ["a bad item header", "{}\nnope\n{}"],
    ["a length past the end", '{}\n{"type":"event","length":999}\n{}'],
  ])("rejects %s", (_name, body) => {
    expect(readEnvelope(bytes(body))).toBeNull();
  });
});

describe("parseEnvelopeItems", () => {
  it("takes the event id from the envelope header", () => {
    const { events } = parseEnvelopeItems("p", envelope(["event", { message: "hi" }]));
    expect(events[0]).toMatchObject({ eventId: "c".repeat(32), message: "hi" });
  });

  it("reads Python logging messages from logentry", () => {
    const { events } = parseEnvelopeItems("p", envelope(["event", { logentry: { message: "x" } }]));
    expect(events[0]?.message).toBe("x");
  });

  it("stores a transaction as spans, not as an error", () => {
    const { events, spans } = parseEnvelopeItems(
      "p",
      envelope([
        "transaction",
        {
          transaction: "GET /cart",
          start_timestamp: 1_700_000_000.25,
          timestamp: "2023-11-14T22:13:21.250Z",
          release: "1.0",
          contexts: { trace: { ...trace, op: "http.server", status: "ok" } },
          spans: [
            {
              span_id: "d".repeat(16),
              parent_span_id: trace.span_id,
              description: "SELECT 1",
              op: "db",
              start_timestamp: 1_700_000_000.3,
              timestamp: 1_700_000_000.4,
              status: "internal_error",
              data: { "db.rows": 3 },
            },
          ],
        },
      ]),
    );
    expect(events).toHaveLength(0);
    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({
      name: "GET /cart",
      kind: "SERVER",
      status: "ok",
      startTimeUnixNano: "1700000000250000000",
      endTimeUnixNano: "1700000001250000000",
      attributes: { release: "1.0", "sentry.op": "http.server" },
    });
    expect(spans[1]).toMatchObject({
      traceId: trace.trace_id,
      name: "SELECT 1",
      kind: "CLIENT",
      status: "error",
      attributes: { "db.rows": "3" },
    });
  });

  it("reads streamed spans with typed attributes", () => {
    const { spans } = parseEnvelopeItems(
      "p",
      envelope([
        "span",
        {
          items: [
            {
              ...trace,
              name: "task",
              start_timestamp: 1,
              end_timestamp: 2,
              status: "ok",
              attributes: { "sentry.op": { type: "string", value: "task" } },
            },
          ],
        },
      ]),
    );
    expect(spans[0]).toMatchObject({ name: "task", attributes: { "sentry.op": "task" } });
  });

  it("reads structured logs", () => {
    const { logs } = parseEnvelopeItems(
      "p",
      envelope([
        "log",
        {
          items: [
            { timestamp: 1_700_000_000, level: "warn", body: "slow", trace_id: "A".repeat(32) },
            { timestamp: 1_700_000_000, level: "warn" },
          ],
        },
      ]),
    );
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ message: "slow", level: "WARN", traceId: "a".repeat(32) });
    expect(logs[0]?.timestamp.toISOString()).toBe("2023-11-14T22:13:20.000Z");
  });

  it("ignores sessions and client reports", () => {
    expect(
      parseEnvelopeItems("p", envelope(["session", { sid: "1" }], ["client_report", {}])),
    ).toEqual({ events: [], spans: [], logs: [] });
  });
});
