// Process-local counters only. No container names or log contents leave the collector.
export const logMetrics = {
  reconnects: 0,
  duplicates: 0,
  dropped: 0,
  sampledOut: 0,
  lastDiscoveryAt: 0,
  lastWriteAt: 0,
  lastFailureAt: 0,
  lastWriteFailureAt: 0,
  pendingWrites: 0,
  lastDropAt: 0,
  discoveryFailedAt: 0,
};

export interface StreamState {
  connected: boolean;
  failedAt: number;
}

export const logStreams = new Map<string, StreamState>();

export function recordDropped(count: number) {
  logMetrics.dropped += count;
  logMetrics.lastDropAt = Date.now();
}

export function getLogHealth() {
  const now = Date.now();
  let activeStreams = 0;
  let failedStreams = 0;
  let overdue = false;
  for (const stream of logStreams.values()) {
    if (stream.connected) activeStreams++;
    if (stream.failedAt) {
      failedStreams++;
      if (now - stream.failedAt >= 60_000) overdue = true;
    }
  }
  const m = logMetrics;
  const degraded =
    overdue ||
    (m.discoveryFailedAt > 0 && now - m.discoveryFailedAt >= 60_000) ||
    (m.lastDiscoveryAt > 0 && now - m.lastDiscoveryAt > 75_000) ||
    (m.lastDropAt > 0 && now - m.lastDropAt < 60_000) ||
    m.lastWriteFailureAt > m.lastWriteAt;
  const status: "degraded" | "ok" | "unknown" = degraded
    ? "degraded"
    : m.lastDiscoveryAt
      ? "ok"
      : "unknown";
  return { ...m, status, expectedStreams: logStreams.size, activeStreams, failedStreams };
}
