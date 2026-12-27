export interface StackFrame {
  filename: string;
  function: string;
  lineno?: number;
  colno?: number;
  absPath?: string;
  contextLine?: string;
  preContext?: string[];
  postContext?: string[];
  inApp: boolean;
}

export interface SentryEvent {
  event_id?: string;
  message?: string;
  logentry?: { message?: string; formatted?: string };
  exception?: {
    values?: Array<{
      type?: string;
      value?: string;
      stacktrace?: {
        frames?: Array<{
          filename?: string;
          function?: string;
          lineno?: number;
          colno?: number;
          abs_path?: string;
          context_line?: string;
          pre_context?: string[];
          post_context?: string[];
          in_app?: boolean;
        }>;
      };
    }>;
  };
  breadcrumbs?:
    | {
        values?: Array<{
          type?: string;
          category?: string;
          message?: string;
          data?: Record<string, unknown>;
          timestamp?: number;
        }>;
      }
    | Array<{
        type?: string;
        category?: string;
        message?: string;
        data?: Record<string, unknown>;
        timestamp?: number;
      }>;
  user?: {
    id?: string;
    email?: string;
    username?: string;
    ip_address?: string;
  };
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
  contexts?: Record<string, unknown>;
  sdk?: {
    name?: string;
    version?: string;
  };
  release?: string;
  environment?: string;
  timestamp?: number;
  level?: string;
  logger?: string;
  platform?: string;
  server_name?: string;
}

export interface ExceptionChainEntry {
  type: string;
  value: string;
  stacktrace: StackFrame[];
  mechanism?: string;
}

export interface ParsedEvent {
  eventId: string;
  message: string | null;
  type: string;
  exception: {
    type: string;
    value: string;
    stacktrace: StackFrame[];
  } | null;
  exceptionChain: ExceptionChainEntry[];
  fingerprint: string[] | null;
  breadcrumbs: Array<{
    type: string;
    category: string;
    message: string;
    data: Record<string, unknown> | null;
    timestamp: number | null;
  }>;
  user: {
    id: string | null;
    email: string | null;
    username: string | null;
    ipAddress: string | null;
  } | null;
  tags: Record<string, string>;
  sdk: { name: string; version: string } | null;
  release: string | null;
  environment: string | null;
  /** Trace the error happened in, as 32 lowercase hex digits. */
  traceId?: string | null;
  rawPayload: SentryEvent;
}

function parseTraceId(event: SentryEvent): string | null {
  const trace = event.contexts?.trace as { trace_id?: unknown } | undefined;
  const id = trace?.trace_id;
  return typeof id === "string" && /^[0-9a-f]{32}$/i.test(id) ? id.toLowerCase() : null;
}

function mapFrames(frames: Array<Record<string, unknown>>): StackFrame[] {
  return frames.map((f) => ({
    filename: (f.filename as string) ?? "<unknown>",
    function: (f.function as string) ?? "<unknown>",
    lineno: f.lineno as number | undefined,
    colno: f.colno as number | undefined,
    absPath: f.abs_path as string | undefined,
    contextLine: f.context_line as string | undefined,
    preContext: f.pre_context as string[] | undefined,
    postContext: f.post_context as string[] | undefined,
    inApp: (f.in_app as boolean) ?? false,
  }));
}

function parseExceptionChain(event: SentryEvent): ExceptionChainEntry[] {
  const values = event.exception?.values ?? [];
  return values.map((exc) => ({
    type: exc.type ?? "Error",
    value: exc.value ?? "",
    stacktrace: exc.stacktrace?.frames ? mapFrames(exc.stacktrace.frames) : [],
    mechanism: undefined,
  }));
}

function parseException(event: SentryEvent): ParsedEvent["exception"] {
  const values = event.exception?.values ?? [];
  if (values.length === 0) return null;
  // Pick the LAST exception as primary (outermost, most relevant)
  const exc = values[values.length - 1]!;
  return {
    type: exc.type ?? "Error",
    value: exc.value ?? "",
    stacktrace: exc.stacktrace?.frames ? mapFrames(exc.stacktrace.frames) : [],
  };
}

type RawBreadcrumb = {
  type?: string;
  category?: string;
  message?: string;
  data?: Record<string, unknown>;
  timestamp?: number;
};

/** Sentry sends `{ values: [...] }`; some clients (and our e2e helper) send a raw array. */
export function extractBreadcrumbs(
  breadcrumbs: SentryEvent["breadcrumbs"] | unknown,
): RawBreadcrumb[] {
  if (Array.isArray(breadcrumbs)) return breadcrumbs;
  if (
    breadcrumbs &&
    typeof breadcrumbs === "object" &&
    Array.isArray((breadcrumbs as { values?: unknown }).values)
  ) {
    return (breadcrumbs as { values: RawBreadcrumb[] }).values;
  }
  return [];
}

function parseBreadcrumbs(event: SentryEvent): ParsedEvent["breadcrumbs"] {
  return extractBreadcrumbs(event.breadcrumbs).map((c) => ({
    type: c.type ?? "default",
    category: c.category ?? "",
    message: c.message ?? "",
    data: (c.data as Record<string, unknown>) ?? null,
    timestamp: c.timestamp ?? null,
  }));
}

function buildMessage(event: SentryEvent): string | null {
  if (event.message) return event.message;
  const entry = event.logentry?.formatted ?? event.logentry?.message;
  if (entry) return entry;
  const exc = event.exception?.values?.[0];
  if (exc?.type && exc?.value) return `${exc.type}: ${exc.value}`;
  return null;
}

export function parseSentryEvent(raw: SentryEvent): ParsedEvent {
  const eventId = raw.event_id ?? crypto.randomUUID().replace(/-/g, "");
  return {
    eventId,
    message: buildMessage(raw),
    type: raw.exception?.values ? "exception" : "message",
    exception: parseException(raw),
    exceptionChain: parseExceptionChain(raw),
    fingerprint: ((raw as Record<string, unknown>).fingerprint as string[]) ?? null,
    breadcrumbs: parseBreadcrumbs(raw),
    user: raw.user
      ? {
          id: raw.user.id ?? null,
          email: raw.user.email ?? null,
          username: raw.user.username ?? null,
          ipAddress: raw.user.ip_address ?? null,
        }
      : null,
    tags: raw.tags ?? {},
    sdk: raw.sdk?.name ? { name: raw.sdk.name, version: raw.sdk.version ?? "unknown" } : null,
    release: raw.release ?? null,
    environment: raw.environment ?? null,
    traceId: parseTraceId(raw),
    rawPayload: raw,
  };
}
