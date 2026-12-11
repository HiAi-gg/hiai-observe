const signals = ["http_401", "http_502", "redis_noperm"] as const;
type Signal = (typeof signals)[number];
type Source = "otlp_client_span" | "hiai_docker_log" | "observe_rate_limiter";

const samples: Record<Source, number> = {
  otlp_client_span: 0,
  hiai_docker_log: 0,
  observe_rate_limiter: 0,
};
const counts: Record<Source, Record<Signal, number>> = {
  otlp_client_span: { http_401: 0, http_502: 0, redis_noperm: 0 },
  hiai_docker_log: { http_401: 0, http_502: 0, redis_noperm: 0 },
  observe_rate_limiter: { http_401: 0, http_502: 0, redis_noperm: 0 },
};

function httpSignal(status: unknown): Signal | undefined {
  if (status === 401 || status === "401") return "http_401";
  if (status === 502 || status === "502") return "http_502";
  return undefined;
}

export function isRedisAclDenied(error: unknown): boolean {
  const message = error instanceof Error ? error.message : error;
  return typeof message === "string" && /^(?:ReplyError:\s*)?NOPERM(?:\s|$)/.test(message);
}

export function recordObserveRedisFailure(error: unknown): void {
  samples.observe_rate_limiter++;
  if (isRedisAclDenied(error)) counts.observe_rate_limiter.redis_noperm++;
}

export function recordDependencyClientSpans(
  spans: readonly { kind: string; attributes: Readonly<Record<string, string>> }[],
): void {
  for (const { kind, attributes } of spans) {
    if (kind !== "CLIENT") continue;
    samples.otlp_client_span++;
    const db = attributes["db.system.name"] ?? attributes["db.system"];
    const status = attributes["http.response.status_code"] ?? attributes["http.status_code"];
    if (
      db?.toLowerCase() === "redis" &&
      (isRedisAclDenied(attributes["db.response.status_code"]) ||
        isRedisAclDenied(attributes["error.type"]))
    ) {
      counts.otlp_client_span.redis_noperm++;
    } else {
      const http = httpSignal(status);
      if (http) counts.otlp_client_span[http]++;
    }
  }
}

function fromStructuredLog(message: string): Signal | undefined {
  if (!message.startsWith("{")) return;
  try {
    const row = JSON.parse(message) as {
      upstreamStatus?: unknown;
      httpStatus?: unknown;
      err?: { name?: unknown; code?: unknown; message?: unknown; httpStatus?: unknown };
    } | null;
    if (
      row?.err?.name === "ReplyError" &&
      (isRedisAclDenied(row.err.code) || isRedisAclDenied(row.err.message))
    )
      return "redis_noperm";

    return httpSignal(row?.upstreamStatus ?? row?.httpStatus ?? row?.err?.httpStatus);
  } catch {
    return undefined;
  }
}

export function recordHiAiDockerLog(message: string): void {
  samples.hiai_docker_log++;
  // Only explicit client/protocol fields and the ioredis error shape are used.
  // Container log text and provider payloads never become metric labels.
  if (
    message.length > 16_384 ||
    (!message.includes("NOPERM") && !message.includes("401") && !message.includes("502"))
  )
    return;
  const signal = /^\[ioredis\] Unhandled error event:\s*ReplyError:\s*NOPERM(?:\s|$)/.test(message)
    ? "redis_noperm"
    : fromStructuredLog(message);
  if (signal) counts.hiai_docker_log[signal]++;
}

export function appendDependencyMetrics(lines: string[]): void {
  lines.push(
    "# HELP hiai_observe_dependency_samples_total Accepted telemetry observations by source",
  );
  lines.push("# TYPE hiai_observe_dependency_samples_total counter");
  lines.push(
    "# HELP hiai_observe_dependency_failures_total Explicit failure observations by source and signal",
  );
  lines.push("# TYPE hiai_observe_dependency_failures_total counter");

  for (const source of Object.keys(samples) as Source[]) {
    lines.push(`hiai_observe_dependency_samples_total{source="${source}"} ${samples[source]}`);
    for (const signal of signals) {
      if (source !== "observe_rate_limiter" || signal === "redis_noperm") {
        lines.push(
          `hiai_observe_dependency_failures_total{source="${source}",signal="${signal}"} ${counts[source][signal]}`,
        );
      }
    }
  }
}
