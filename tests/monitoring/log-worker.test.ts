import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getLogHealth } from "../../src/monitoring/log-health.js";
import type { LogEntry } from "../../src/monitoring/log-streamer.js";

const docker = vi.hoisted(() => ({
  list: vi.fn(),
  insert: vi.fn(),
  onBatch: vi.fn(),
  sync: vi.fn(),
  stop: vi.fn(),
}));

vi.mock("../../src/monitoring/log-streamer.js", () => ({
  listContainers: docker.list,
  startLogStreamer: (onBatch: (entries: LogEntry[]) => void) => {
    docker.onBatch.mockImplementation(onBatch);
    return { syncContainers: docker.sync, stop: docker.stop };
  },
}));
vi.mock("../../src/store/logs.js", () => ({ insertLogs: docker.insert }));
vi.mock("../../src/store/log-pubsub.js", () => ({
  publishLog: vi.fn().mockResolvedValue(undefined),
}));

import { startLogWorker, stopLogWorker } from "../../src/monitoring/log-worker.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-11T21:06:44Z"));
  docker.list.mockReset();
  docker.sync.mockReset();
  docker.stop.mockReset();
});
afterEach(() => {
  stopLogWorker();
  vi.useRealTimers();
});

it("rediscovers changed container IDs and retains streams on an unavailable Docker listing", async () => {
  const started = Date.now();
  const old = [{ id: "before", name: "hiai-admin" }];
  const current = [{ id: "after", name: "hiai-admin" }];
  docker.list
    .mockResolvedValueOnce(old)
    .mockRejectedValueOnce(new Error("Docker offline"))
    .mockResolvedValueOnce(current);

  await startLogWorker();
  expect(docker.sync).toHaveBeenNthCalledWith(1, old, undefined);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(docker.sync).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(docker.sync).toHaveBeenNthCalledWith(2, current, started);

  stopLogWorker();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(docker.list).toHaveBeenCalledTimes(3);
  expect(docker.stop).toHaveBeenCalledTimes(1);
});
it("distinguishes discovery from committed writes and counts failed batches exactly once", async () => {
  const entry = {
    id: "sample",
    container_id: "1",
    container_name: "unit",
    stream: "stdout",
    timestamp: new Date().toISOString(),
    message: "sample",
  };
  docker.list.mockResolvedValue([]);
  docker.insert
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(undefined);
  await startLogWorker();
  const before = getLogHealth();
  docker.onBatch([entry, entry]);
  expect(getLogHealth().pendingWrites).toBe(2);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(getLogHealth()).toMatchObject({
    lastWriteAt: before.lastWriteAt,
    status: "degraded",
    dropped: before.dropped + 2,
    pendingWrites: 0,
    lastDiscoveryAt: Date.now(),
  });
  docker.onBatch([entry]);
  await vi.advanceTimersByTimeAsync(1);
  expect(getLogHealth().lastWriteAt).toBe(Date.now() - 1);
  await vi.advanceTimersByTimeAsync(31_000);
  expect(getLogHealth().status).toBe("ok");
  expect(docker.insert).toHaveBeenCalledTimes(3);
});
