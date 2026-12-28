import { getMonitoringConfig } from "../lib/config.js";
import { logger } from "../lib/logger.js";
import { publishLog } from "../store/log-pubsub.js";
import { insertLogs } from "../store/logs.js";
import { recordWorkerRun } from "../workers/health.js";
import { getLogHealth, logMetrics, recordDropped } from "./log-health.js";
import type { LogContainer, LogEntry } from "./log-streamer.js";
import { listContainers, startLogStreamer } from "./log-streamer.js";

let cleanup: (() => void) | null = null;
const DISCOVERY_INTERVAL_MS = 30_000;

function filterContainers(
  containers: LogContainer[],
  filter: { include: string[]; exclude: string[] },
): LogContainer[] {
  let result = containers;

  if (filter.include.length > 0) {
    result = result.filter((c) => filter.include.some((name) => c.name.includes(name)));
  }

  if (filter.exclude.length > 0) {
    result = result.filter((c) => !filter.exclude.some((name) => c.name.includes(name)));
  }

  return result;
}

const LEVEL_PATTERNS: Array<{ pattern: RegExp; level: string }> = [
  { pattern: /\bFATAL\b/i, level: "error" },
  { pattern: /\b(?:ERROR|ERR)\b/i, level: "error" },
  { pattern: /\[error\]/i, level: "error" },
  { pattern: /Error:/i, level: "error" },
  { pattern: /\bWARN(?:ING)?\b/i, level: "warn" },
  { pattern: /\[warn\]/i, level: "warn" },
  { pattern: /\bINFO\b/i, level: "info" },
  { pattern: /\[info\]/i, level: "info" },
  { pattern: /\bDEBUG\b/i, level: "debug" },
  { pattern: /\[debug\]/i, level: "debug" },
  { pattern: /\bTRACE\b/i, level: "debug" },
];

function detectLevel(message: string, stream: string): string {
  for (const { pattern, level } of LEVEL_PATTERNS) {
    if (pattern.test(message)) return level;
  }
  return stream === "stderr" ? "error" : "info";
}

let inFlightInserts = 0;

async function insertWithSemaphore(
  entries: Array<{
    containerId: string;
    containerName: string;
    stream: string;
    message: string;
    timestamp: Date;
    level?: string;
  }>,
): Promise<void> {
  const config = getMonitoringConfig();
  const max = config.logMaxConcurrentInserts;

  logMetrics.pendingWrites += entries.length;
  if (max > 0) {
    while (inFlightInserts >= max) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  inFlightInserts++;
  try {
    try {
      await insertLogs(entries);
    } catch (error) {
      logMetrics.lastFailureAt = Date.now();
      logger.warn("[log-worker] DB insert failed, retrying", { error: String(error) });
      await new Promise((resolve) => setTimeout(resolve, 100));
      await insertLogs(entries);
    }
    logMetrics.lastWriteAt = Date.now();
    recordWorkerRun("log");
  } catch (error) {
    logMetrics.lastWriteFailureAt = logMetrics.lastFailureAt = Date.now();
    recordDropped(entries.length);
    logger.error("[log-worker] DB insert retry failed", {
      error: String(error),
      dropped: entries.length,
    });
  } finally {
    inFlightInserts--;
    logMetrics.pendingWrites -= entries.length;
  }
}

function onBatch(entries: LogEntry[]): void {
  if (entries.length === 0) return;

  const levels = entries.map((e) => detectLevel(e.message, e.stream));

  void insertWithSemaphore(
    entries.map((e, i) => ({
      containerId: e.container_id,
      containerName: e.container_name,
      stream: e.stream,
      message: e.message,
      timestamp: new Date(e.timestamp),
      level: levels[i],
    })),
  );

  for (const [i, entry] of entries.entries()) {
    publishLog({ ...entry, level: levels[i] }).catch(() => {});
  }
}

export async function startLogWorker(): Promise<void> {
  if (cleanup) return;
  const stream = startLogStreamer(onBatch);
  let discoveredAt: number | undefined;
  let discovering = false;
  let stopped = false;

  const refresh = async () => {
    if (stopped || discovering) return;
    discovering = true;
    const started = Date.now();
    try {
      const containers = await listContainers();
      if (stopped) return;
      const filtered = filterContainers(containers, getMonitoringConfig().logContainerFilter);
      stream.syncContainers(filtered, discoveredAt);
      discoveredAt = started;
      logMetrics.lastDiscoveryAt = Date.now();
      logMetrics.discoveryFailedAt = 0;
      // A quiet stream is healthy. A blocked or failed insert must not be
      // reported as a successful write just because discovery worked.
      if (!logMetrics.pendingWrites && getLogHealth().status === "ok") recordWorkerRun("log");
    } catch (error) {
      if (stopped) return;
      logMetrics.discoveryFailedAt ||= Date.now();
      logMetrics.lastFailureAt = Date.now();
      logger.warn("[log-worker] Docker discovery failed; existing streams retained", {
        error: error instanceof Error ? error.message : "unknown",
      });
    } finally {
      discovering = false;
    }
  };

  const interval = setInterval(() => void refresh(), DISCOVERY_INTERVAL_MS);
  cleanup = () => {
    stopped = true;
    clearInterval(interval);
    stream.stop();
  };
  await refresh();
}

export function stopLogWorker(): void {
  if (cleanup) {
    cleanup();
    cleanup = null;
    logger.info("[log-worker] Stopped");
  }
}
