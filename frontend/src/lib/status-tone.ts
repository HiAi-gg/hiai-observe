export type StatusTone = "success" | "warning" | "destructive" | "muted";

const TONES: Record<string, StatusTone> = {
  operational: "success",
  up: "success",
  ok: "success",
  success: "success",
  resolved: "success",
  active: "success",
  completed: "success",
  degraded: "warning",
  warning: "warning",
  pending: "warning",
  running: "warning",
  down: "destructive",
  error: "destructive",
  failed: "destructive",
  unresolved: "destructive",
  ignored: "muted",
  cancelled: "muted",
};

/** Colour group for an Observe status; unknown values stay neutral. */
export function statusTone(status: string): StatusTone {
  return TONES[status.toLowerCase()] ?? "muted";
}
