export interface HeartbeatCheckInput {
  lastHeartbeatAt: Date | null;
  createdAt: Date;
  intervalSeconds: number;
  graceSeconds: number;
  now?: number;
}

export interface HeartbeatCheckResult {
  status: "up" | "down";
  deadlineMs: number;
  overdueSeconds: number;
  error: string | null;
}

export const DEFAULT_HEARTBEAT_GRACE_SECONDS = 60;

/**
 * Evaluates whether a push-based heartbeat monitor has reported within its
 * expected interval plus grace period. Before the first heartbeat arrives,
 * the grace window is measured from `createdAt`.
 */
export function evaluateHeartbeat(input: HeartbeatCheckInput): HeartbeatCheckResult {
  const now = input.now ?? Date.now();
  const interval = Math.max(1, input.intervalSeconds);
  const grace = Math.max(0, input.graceSeconds);
  const referenceMs = (input.lastHeartbeatAt ?? input.createdAt).getTime();
  const deadlineMs = referenceMs + (interval + grace) * 1000;

  if (now <= deadlineMs) {
    return {
      status: "up",
      deadlineMs,
      overdueSeconds: 0,
      error: null,
    };
  }

  const overdueSeconds = Math.max(1, Math.floor((now - deadlineMs) / 1000));
  return {
    status: "down",
    deadlineMs,
    overdueSeconds,
    error: input.lastHeartbeatAt
      ? `Heartbeat overdue by ${overdueSeconds}s`
      : `No heartbeat received within ${interval + grace}s`,
  };
}
