import { logger } from "../lib/logger.js";
import { getMonitors, insertCheck } from "../store/uptime.js";
import { recordWorkerFailure, recordWorkerRun } from "../workers/health.js";
import { checkCert } from "./checks/cert-check.js";
import { runDnsCheck } from "./checks/dns-check.js";
import { runGrpcCheck } from "./checks/grpc-check.js";
import { DEFAULT_HEARTBEAT_GRACE_SECONDS, evaluateHeartbeat } from "./checks/heartbeat-check.js";
import { type HttpCheckConfig, runHttpCheck } from "./checks/http-check.js";
import { runPingCheck } from "./checks/ping-check.js";
import { parseTcpTarget, runTcpCheck } from "./checks/tcp-check.js";

const CHECK_TIMEOUT_MS = 10_000;
const TCP_TIMEOUT_MS = 5_000;
const TICK_INTERVAL_MS = 10_000;
const HEARTBEAT_FAILURE_INTERVAL_MS = 60_000;

// Track next check time per monitor
const nextCheckAt = new Map<string, { nextAt: number; intervalSeconds: number }>();

// Track when a failed check was last recorded for an overdue heartbeat monitor
const lastHeartbeatFailureAt = new Map<string, number>();

const inFlight = new Set<string>();

// ── Main Tick ──────────────────────────────────────────────────────────────
export async function runUptimeTick(now = Date.now()) {
  try {
    const monitors = await getMonitors();
    const activeMonitors = monitors.filter((m: { active: boolean }) => m.active);
    const activeIds = new Set(activeMonitors.map((m: { id: string }) => m.id));

    // Clean up removed or paused monitors. Snapshot the keys first to avoid mutating
    // the Map while iterating it (caused "Map iterator should not be mutated"
    // when a check is in-flight and a monitor is removed mid-tick).
    for (const id of Array.from(nextCheckAt.keys())) {
      if (!activeIds.has(id)) {
        nextCheckAt.delete(id);
      }
    }
    for (const id of Array.from(lastHeartbeatFailureAt.keys())) {
      if (!activeIds.has(id)) {
        lastHeartbeatFailureAt.delete(id);
      }
    }

    const heartbeatMonitors = activeMonitors.filter(
      (m: { type: string }) => m.type === "heartbeat",
    );
    const pollMonitors = activeMonitors.filter((m: { type: string }) => m.type !== "heartbeat");

    // Evaluate heartbeat monitors on every tick: write nothing while on time,
    // and record a failed check about once a minute once overdue.
    const heartbeatOutcomes = await Promise.allSettled(
      heartbeatMonitors.map(
        async (monitor: {
          id: string;
          intervalSeconds: number;
          heartbeatGraceSeconds: number | null;
          lastHeartbeatAt: Date | null;
          createdAt: Date;
        }) => {
          const hb = evaluateHeartbeat({
            lastHeartbeatAt: monitor.lastHeartbeatAt,
            createdAt: monitor.createdAt,
            intervalSeconds: monitor.intervalSeconds,
            graceSeconds: monitor.heartbeatGraceSeconds ?? DEFAULT_HEARTBEAT_GRACE_SECONDS,
            now,
          });
          if (hb.status === "up") {
            lastHeartbeatFailureAt.delete(monitor.id);
            return;
          }
          const lastFail = lastHeartbeatFailureAt.get(monitor.id);
          if (lastFail !== undefined && now - lastFail < HEARTBEAT_FAILURE_INTERVAL_MS) {
            return;
          }
          await insertCheck({
            monitorId: monitor.id,
            statusCode: null,
            responseTimeMs: 0,
            error: hb.error,
            success: false,
            certExpiry: null,
          });
          lastHeartbeatFailureAt.set(monitor.id, now);
        },
      ),
    );

    // Add new poll monitors or update intervals
    for (const monitor of pollMonitors) {
      const existing = nextCheckAt.get(monitor.id);
      if (!existing) {
        nextCheckAt.set(monitor.id, { nextAt: now, intervalSeconds: monitor.intervalSeconds });
      } else if (existing.intervalSeconds !== monitor.intervalSeconds) {
        existing.intervalSeconds = monitor.intervalSeconds;
      }
    }

    // Find poll monitors due for check
    const dueMonitors = pollMonitors.filter((m: { id: string }) => {
      const schedule = nextCheckAt.get(m.id);
      return schedule && now >= schedule.nextAt && !inFlight.has(m.id);
    });

    const outcomes =
      dueMonitors.length === 0
        ? []
        : await Promise.allSettled(
            dueMonitors.map(
              async (monitor: {
                id: string;
                url: string;
                type: string;
                intervalSeconds: number;
                method: string | null;
                headers: Record<string, string> | null;
                body: string | null;
                authType: string | null;
                authValue: string | null;
                ignoreSsl: boolean | null;
                maxRedirects: number | null;
                keyword: string | null;
                keywordNot: string | null;
                dnsRecordType: string | null;
                dnsExpectedValue: string | null;
                dnsResolver: string | null;
                host: string | null;
                port: number | null;
                tls: boolean | null;
                serviceName: string | null;
              }) => {
                inFlight.add(monitor.id);
                try {
                  let result: {
                    statusCode: number | null;
                    responseTimeMs: number;
                    error: string | null;
                    success: boolean;
                    certExpiry: Date | null;
                  };

                  if (monitor.type === "dns") {
                    let hostname: string;
                    try {
                      hostname = new URL(monitor.url).hostname;
                    } catch {
                      hostname = monitor.url;
                    }
                    const dnsResult = await runDnsCheck({
                      host: hostname,
                      recordType: monitor.dnsRecordType ?? "A",
                      expectedValue: monitor.dnsExpectedValue ?? undefined,
                      resolver: monitor.dnsResolver ?? undefined,
                    });
                    result = {
                      statusCode: null,
                      responseTimeMs: dnsResult.responseTimeMs,
                      error: dnsResult.error ?? null,
                      success: dnsResult.status === "up",
                      certExpiry: null,
                    };
                  } else if (monitor.type === "ping") {
                    let hostname: string;
                    try {
                      hostname = new URL(monitor.url).hostname;
                    } catch {
                      hostname = monitor.url;
                    }
                    const pingResult = await runPingCheck({
                      host: hostname,
                      timeoutMs: CHECK_TIMEOUT_MS,
                    });
                    result = {
                      statusCode: null,
                      responseTimeMs: pingResult.responseTimeMs,
                      error: pingResult.error ?? null,
                      success: pingResult.status === "up",
                      certExpiry: null,
                    };
                  } else if (monitor.type === "tcp") {
                    // Accept tcp://host:port, bare host:port, or { host, port } on the
                    // monitor record. Fall back to port 0 → immediately DOWN rather
                    // than crashing the worker.
                    let tcpHost: string | null = null;
                    let tcpPort = 0;
                    const parsed = parseTcpTarget(monitor.url);
                    if (parsed) {
                      tcpHost = parsed.host;
                      tcpPort = parsed.port;
                    } else if (monitor.host && monitor.port) {
                      tcpHost = monitor.host;
                      tcpPort = monitor.port;
                    }
                    if (!tcpHost || tcpPort <= 0) {
                      result = {
                        statusCode: null,
                        responseTimeMs: 0,
                        error: `Invalid TCP target: "${monitor.url}" (expected tcp://host:port or host:port)`,
                        success: false,
                        certExpiry: null,
                      };
                    } else {
                      const tcpResult = await runTcpCheck({
                        host: tcpHost,
                        port: tcpPort,
                        timeoutMs: TCP_TIMEOUT_MS,
                      });
                      result = {
                        statusCode: null,
                        responseTimeMs: tcpResult.responseTimeMs,
                        error: tcpResult.error ?? null,
                        success: tcpResult.isUp,
                        certExpiry: null,
                      };
                    }
                  } else if (monitor.type === "grpc") {
                    const grpcResult = await runGrpcCheck({
                      host: monitor.host ?? new URL(monitor.url).hostname,
                      port: monitor.port ?? 50051,
                      timeout: CHECK_TIMEOUT_MS,
                      serviceName: monitor.serviceName ?? "",
                      tls: monitor.tls ?? false,
                    });
                    result = {
                      statusCode: null,
                      responseTimeMs: grpcResult.responseTime,
                      error: grpcResult.error ?? null,
                      success: grpcResult.isUp,
                      certExpiry: null,
                    };
                  } else {
                    result = await runHttpCheck(monitor.url, {
                      method: (monitor.method ?? "GET") as HttpCheckConfig["method"],
                      headers: monitor.headers ?? undefined,
                      body: monitor.body ?? undefined,
                      authType: (monitor.authType ?? undefined) as HttpCheckConfig["authType"],
                      authValue: monitor.authValue ?? undefined,
                      maxRedirects: monitor.maxRedirects ?? undefined,
                      keyword: monitor.keyword ?? undefined,
                      keywordNot: monitor.keywordNot ?? undefined,
                    });
                  }

                  await insertCheck({
                    monitorId: monitor.id,
                    statusCode: result.statusCode,
                    responseTimeMs: result.responseTimeMs,
                    error: result.error,
                    success: result.success,
                    certExpiry: result.certExpiry,
                  });
                } finally {
                  inFlight.delete(monitor.id);
                  const schedule = nextCheckAt.get(monitor.id);
                  if (schedule) {
                    schedule.nextAt = now + schedule.intervalSeconds * 1000;
                  }
                }
              },
            ),
          );

    const failures = [...heartbeatOutcomes, ...outcomes].filter(
      (o) => o.status === "rejected",
    ).length;
    if (failures) throw new Error(`${failures} monitor checks could not be stored`);
    recordWorkerRun("uptime");
  } catch (err) {
    recordWorkerFailure("uptime");
    logger.error("Uptime tick error", { error: String(err) });
  }
}

let running = false;
let timer: ReturnType<typeof setInterval> | null = null;

export function startUptimeWorker() {
  if (running) return;
  running = true;
  runUptimeTick().catch((err) =>
    logger.error("Uptime tick error on startup", { error: String(err) }),
  );
  timer = setInterval(() => {
    runUptimeTick().catch((err) => logger.error("Uptime tick error", { error: String(err) }));
  }, TICK_INTERVAL_MS);
  logger.info("Uptime worker started", { tickIntervalMs: TICK_INTERVAL_MS });
}

export function stopUptimeWorker() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  nextCheckAt.clear();
  lastHeartbeatFailureAt.clear();

  running = false;
  logger.info("Uptime worker stopped");
}
