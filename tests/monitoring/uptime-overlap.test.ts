import { expect, it, vi } from "vitest";

const check = vi.hoisted(() =>
  vi.fn(
    () =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ success: true, statusCode: 200, responseTimeMs: 15000 }), 15000),
      ),
  ),
);
vi.mock("../../src/monitoring/checks/http-check.js", () => ({ runHttpCheck: check }));
vi.mock("../../src/store/uptime.js", () => ({
  getMonitors: async () => [
    { id: "slow", active: true, type: "http", url: "http://localhost", intervalSeconds: 60 },
  ],
  insertCheck: vi.fn(),
}));

import { startUptimeWorker, stopUptimeWorker } from "../../src/monitoring/uptime-worker.js";

it("keeps a single check in flight across scheduler ticks", async () => {
  vi.useFakeTimers();
  try {
    startUptimeWorker();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(check).toHaveBeenCalledTimes(2);
  } finally {
    stopUptimeWorker();
    vi.useRealTimers();
  }
});
