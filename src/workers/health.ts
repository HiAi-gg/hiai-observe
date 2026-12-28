/**
 * Worker health tracking.
 *
 * Each worker calls `recordWorkerRun(name)` after every cycle.
 * The health endpoint reads status via `getWorkerHealth()`.
 */

import { config } from "../lib/config.js";

export interface WorkerStatus {
  lastRunAt: number; // epoch ms
  status: "ok" | "stale" | "unknown";
}

const failures = new Set<string>();
const startedAt = Date.now();
const heartbeats = new Map<string, number>();

/** Interval thresholds per worker (ms). A worker is "stale" if overdue by 2x. */
const INTERVALS: Record<string, number> = {
  uptime: 10_000, // TICK_INTERVAL_MS in uptime-worker
  alert: 60_000, // EVALUATION_INTERVAL_MS in alerts/worker
  infra: Math.max(30_000, config.COLLECTION_INTERVAL_MS), // default COLLECTION_INTERVAL_MS
  log: 30_000, // container discovery cadence
  retention: 86_400_000, // 24h
  maintenance: 691_200_000, // 8 days (7-day cycle + 1 day grace)
};

/** Record that a worker completed a cycle. */
export function recordWorkerRun(name: string, lastRunAt = Date.now()): void {
  failures.delete(name);
  heartbeats.set(name, lastRunAt);
}

export function recordWorkerFailure(name: string): void {
  failures.add(name);
}

export function workersReady(workers: Record<string, WorkerStatus>, logDisabled = false): boolean {
  return Object.entries(workers).every(([name, worker]) => {
    if (name === "log" && logDisabled) return true;
    if (worker.status === "unknown")
      return Date.now() - startedAt < (name === "maintenance" ? 180_000 : 120_000);
    return worker.status === "ok";
  });
}

/** Read current health for all known workers. */
export function getWorkerHealth(): Record<string, WorkerStatus> {
  const now = Date.now();
  const result: Record<string, WorkerStatus> = {};

  for (const [name, interval] of Object.entries(INTERVALS)) {
    const lastRunAt = heartbeats.get(name);
    if (failures.has(name)) result[name] = { lastRunAt: lastRunAt ?? 0, status: "stale" };
    else if (lastRunAt === undefined) {
      result[name] = { lastRunAt: 0, status: "unknown" };
    } else {
      const age = now - lastRunAt;
      result[name] = {
        lastRunAt,
        status: age <= interval * 2 ? "ok" : "stale",
      };
    }
  }

  return result;
}
