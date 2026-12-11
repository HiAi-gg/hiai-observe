import { describe, expect, it, vi } from "vitest";
import type { OTLPSpan } from "../../src/api/otlp.js";
import { parseOTLPTraces } from "../../src/ingestion/otlp-parser.js";

const projectId = "550e8400-e29b-41d4-a716-446655440000";

function spans(kinds: Array<number | string>, attributes: Record<string, string>) {
  const values: OTLPSpan[] = kinds.map((kind, i) => ({
    traceId: "trace",
    spanId: String(i),
    name: "test",
    kind,
    startTimeUnixNano: "10000000",
    endTimeUnixNano: "20000000",
    attributes: Object.entries(attributes).map(([key, stringValue]) => ({
      key,
      value: { stringValue },
    })),
  }));
  return parseOTLPTraces([{ scopeSpans: [{ spans: values }] }], projectId);
}

describe("dependency evidence", () => {
  it("uses the OTLP enum values and accepts named compat encodings", () => {
    expect(
      spans([0, 1, 2, 3, 4, 5, "SPAN_KIND_CLIENT", "3", "CLIENT"], {}).map((x) => x.kind),
    ).toEqual([
      "INTERNAL",
      "INTERNAL",
      "SERVER",
      "CLIENT",
      "PRODUCER",
      "CONSUMER",
      "CLIENT",
      "CLIENT",
      "CLIENT",
    ]);
  });

  it("counts explicit signals only and keeps zero-traffic coverage distinct", async () => {
    vi.resetModules();
    const {
      appendDependencyMetrics,
      recordDependencyClientSpans,
      recordHiAiDockerLog,
      recordObserveRedisFailure,
    } = await import("../../src/monitoring/dependency-signals.js");
    const initial: string[] = [];
    appendDependencyMetrics(initial);
    expect(initial).toContain('hiai_observe_dependency_samples_total{source="otlp_client_span"} 0');
    recordDependencyClientSpans(spans([2, 3], { "http.response.status_code": "401" }));
    recordDependencyClientSpans(spans(["SPAN_KIND_CLIENT"], { "http.status_code": "502" }));
    recordDependencyClientSpans(spans([3], { "db.system.name": "redis", "error.type": "NOPERM" }));
    recordDependencyClientSpans(
      spans([3], { "db.system.name": "postgresql", "error.type": "NOPERM" }),
    );
    recordHiAiDockerLog("[ioredis] Unhandled error event: ReplyError: NOPERM forbidden INFO");
    recordHiAiDockerLog('{"upstreamStatus":502,"url":"https://private.test/SECRET"}');
    recordHiAiDockerLog('{"httpStatus":401,"authorization":"SECRET"}');
    recordHiAiDockerLog('{"content":"user mention of 401 502 NOPERM SECRET"}');
    recordObserveRedisFailure(new Error("NOPERM INFO SECRET"));
    recordObserveRedisFailure(new Error("timeout"));
    const lines: string[] = [];
    appendDependencyMetrics(lines);
    expect(lines).toContain('hiai_observe_dependency_samples_total{source="otlp_client_span"} 4');
    expect(lines).toContain('hiai_observe_dependency_samples_total{source="hiai_docker_log"} 4');
    expect(lines).toContain(
      'hiai_observe_dependency_failures_total{source="otlp_client_span",signal="http_401"} 1',
    );
    expect(lines).toContain(
      'hiai_observe_dependency_failures_total{source="otlp_client_span",signal="http_502"} 1',
    );
    expect(lines).toContain(
      'hiai_observe_dependency_failures_total{source="otlp_client_span",signal="redis_noperm"} 1',
    );
    expect(lines).toContain(
      'hiai_observe_dependency_failures_total{source="hiai_docker_log",signal="http_401"} 1',
    );
    expect(lines).toContain(
      'hiai_observe_dependency_failures_total{source="hiai_docker_log",signal="http_502"} 1',
    );
    expect(lines).toContain(
      'hiai_observe_dependency_failures_total{source="hiai_docker_log",signal="redis_noperm"} 1',
    );
    expect(lines).toContain(
      'hiai_observe_dependency_failures_total{source="observe_rate_limiter",signal="redis_noperm"} 1',
    );
    expect(lines.join("\n")).not.toContain("SECRET");
  });
});
