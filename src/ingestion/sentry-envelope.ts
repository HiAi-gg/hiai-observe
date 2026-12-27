/**
 * Sentry envelope format: a JSON header line, then items. Each item is a JSON
 * header line followed by a payload that is either `length` bytes long or runs
 * to the next newline. Payloads may contain newlines and binary data, so this
 * works on bytes rather than on split text.
 * https://develop.sentry.dev/sdk/data-model/envelopes/
 */

import type { insertLogs } from "../store/logs.js";
import type { insertTraces } from "../store/traces.js";
import { type ParsedEvent, parseSentryEvent, type SentryEvent } from "./sentry-parser.js";

type SpanRow = Parameters<typeof insertTraces>[0][number];
type LogRow = Parameters<typeof insertLogs>[0][number];
type Json = Record<string, unknown>;

export interface EnvelopeItem {
  type: string;
  payload: unknown;
}

const NEWLINE = 10;
const MAX_SPANS = 1000;
const MAX_LOGS = 1000;

function parseJson(bytes: Uint8Array): Json | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return value !== null && typeof value === "object" ? (value as Json) : null;
  } catch {
    return null;
  }
}

/** Returns null when the body is not an envelope at all. */
export function readEnvelope(body: Uint8Array): { header: Json; items: EnvelopeItem[] } | null {
  let offset = 0;
  const line = (): Uint8Array => {
    const end = body.indexOf(NEWLINE, offset);
    const stop = end === -1 ? body.length : end;
    const out = body.subarray(offset, stop);
    offset = stop + 1;
    return out;
  };

  const header = parseJson(line());
  if (!header) return null;

  const items: EnvelopeItem[] = [];
  while (offset < body.length) {
    const headerLine = line();
    if (headerLine.length === 0) continue;
    const itemHeader = parseJson(headerLine);
    if (!itemHeader || typeof itemHeader.type !== "string") return null;

    let payload: Uint8Array;
    if (typeof itemHeader.length === "number") {
      const end = offset + itemHeader.length;
      if (!Number.isInteger(itemHeader.length) || itemHeader.length < 0 || end > body.length) {
        return null;
      }
      payload = body.subarray(offset, end);
      offset = end + 1;
    } else {
      payload = line();
    }
    items.push({ type: itemHeader.type, payload: parseJson(payload) });
  }
  return { header, items };
}

const str = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/** Sentry timestamps are Unix seconds (float) or ISO 8601 strings. */
function toNanos(value: unknown): string | null {
  const ms = typeof value === "number" ? value * 1000 : Date.parse(String(value ?? ""));
  return Number.isFinite(ms) ? `${Math.round(ms)}000000` : null;
}

function spanStatus(value: unknown): string {
  const status = str(value);
  if (!status || status === "unset") return "unset";
  return status === "ok" ? "ok" : "error";
}

function flatten(out: Record<string, string>, values: unknown): void {
  if (!values || typeof values !== "object" || Array.isArray(values)) return;
  for (const [key, raw] of Object.entries(values)) {
    // Streamed spans wrap each attribute as { type, value }.
    const wrapped = raw && typeof raw === "object" && "value" in raw && "type" in raw;
    const value: unknown = wrapped ? (raw as { value: unknown }).value : raw;
    if (value === null || value === undefined) continue;
    out[key] = typeof value === "object" ? JSON.stringify(value) : String(value);
  }
}

function toRow(projectId: string, span: Json, base: Record<string, string>): SpanRow | null {
  const traceId = str(span.trace_id);
  const spanId = str(span.span_id);
  const start = toNanos(span.start_timestamp);
  const end = toNanos(span.timestamp ?? span.end_timestamp);
  if (!traceId || !spanId || !start || !end) return null;

  const attributes: Record<string, string> = { ...base };
  flatten(attributes, span.data);
  flatten(attributes, span.attributes);
  const op = str(span.op) ?? attributes["sentry.op"];
  if (op) attributes["sentry.op"] = op;

  return {
    projectId,
    traceId,
    spanId,
    parentSpanId: str(span.parent_span_id),
    name: str(span.name) ?? str(span.description) ?? op ?? "span",
    kind: op?.startsWith("http.server")
      ? "SERVER"
      : op?.startsWith("http.client") || op?.startsWith("db")
        ? "CLIENT"
        : "INTERNAL",
    startTimeUnixNano: start,
    endTimeUnixNano: end,
    attributes,
    status: spanStatus(span.status),
    statusMessage: null,
    events: [],
  };
}

/** A Sentry transaction is a root span with its children inlined. */
export function transactionToSpans(projectId: string, transaction: Json): SpanRow[] {
  const base: Record<string, string> = { "telemetry.source": "sentry" };
  for (const key of ["environment", "release", "platform", "server_name"]) {
    const value = str(transaction[key]);
    if (value) base[key] = value;
  }
  const contexts = (transaction.contexts ?? {}) as Json;
  const trace = (contexts.trace ?? {}) as Json;
  const root = toRow(
    projectId,
    {
      ...trace,
      name: transaction.transaction,
      start_timestamp: transaction.start_timestamp,
      timestamp: transaction.timestamp,
    },
    base,
  );
  if (!root) return [];
  const children = Array.isArray(transaction.spans) ? transaction.spans.slice(0, MAX_SPANS) : [];
  return [
    root,
    ...children
      .map((span: Json) => toRow(projectId, { trace_id: trace.trace_id, ...span }, base))
      .filter((row): row is SpanRow => row !== null),
  ];
}

/** A Sentry structured log, stored next to OTLP logs. */
function toLog(projectId: string, log: Json): LogRow | null {
  const message = str(log.body);
  const nanos = toNanos(log.timestamp);
  if (!message || !nanos) return null;
  const attributes: Record<string, string> = {};
  flatten(attributes, log.attributes);
  const service = attributes["service.name"] ?? attributes["server.address"] ?? "sentry";
  return {
    projectId,
    containerId: "sentry",
    containerName: service.slice(0, 256),
    stream: "sentry",
    message,
    level: str(log.level)?.toUpperCase(),
    timestamp: new Date(Number(BigInt(nanos) / 1_000_000n)),
    traceId: str(log.trace_id)?.toLowerCase(),
    spanId: str(log.span_id)?.toLowerCase(),
    raw: { attributes },
  };
}

/** Split an envelope into error events, spans and logs. Other item types are accepted and dropped. */
export function parseEnvelopeItems(
  projectId: string,
  envelope: { header: Json; items: EnvelopeItem[] },
): { events: ParsedEvent[]; spans: SpanRow[]; logs: LogRow[] } {
  const events: ParsedEvent[] = [];
  const spans: SpanRow[] = [];
  const logs: LogRow[] = [];
  for (const { type, payload } of envelope.items) {
    if (!payload) continue;
    if (type === "event") {
      const event = payload as SentryEvent;
      event.event_id ??= str(envelope.header.event_id) ?? undefined;
      events.push(parseSentryEvent(event));
    } else if (type === "transaction") {
      spans.push(...transactionToSpans(projectId, payload as Json));
    } else if (type === "span") {
      const batch = (payload as { items?: unknown }).items;
      for (const span of (Array.isArray(batch) ? batch : [payload]).slice(0, MAX_SPANS)) {
        const row = toRow(projectId, span as Json, { "telemetry.source": "sentry" });
        if (row) spans.push(row);
      }
    } else if (type === "log") {
      const batch = (payload as { items?: unknown }).items;
      for (const log of (Array.isArray(batch) ? batch : []).slice(0, MAX_LOGS)) {
        const row = toLog(projectId, log as Json);
        if (row) logs.push(row);
      }
    }
  }
  return { events, spans, logs };
}
