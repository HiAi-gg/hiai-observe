import { expect, it, vi } from "vitest";
import { startMaintenanceWorker, stopMaintenanceWorker } from "../../src/workers/maintenance.js";

const state = vi.hoisted(() => ({ execute: vi.fn(), failure: vi.fn(), ok: vi.fn() }));
vi.mock("../../src/store/db.js", () => ({ db: { execute: state.execute } }));
vi.mock("../../src/workers/health.js", () => ({
  recordWorkerFailure: state.failure,
  recordWorkerRun: state.ok,
}));
vi.mock("../../src/lib/logger.js", () => ({
  logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));
it("reports partial ANALYZE failures, retries and cancels pending work on shutdown", async () => {
  vi.useFakeTimers();
  try {
    state.execute.mockRejectedValueOnce(new Error("unavailable"));
    startMaintenanceWorker();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.failure).toHaveBeenCalledWith("maintenance");
    expect(state.ok).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(900_000);
    expect(state.ok).toHaveBeenCalledWith("maintenance");
    stopMaintenanceWorker();
    startMaintenanceWorker();
    stopMaintenanceWorker();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.ok).toHaveBeenCalledTimes(1);
  } finally {
    stopMaintenanceWorker();
    vi.useRealTimers();
  }
});
