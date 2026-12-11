import { afterEach, beforeEach, expect, it, vi } from "vitest";

const docker = vi.hoisted(() => ({
  list: vi.fn(),
  sync: vi.fn(),
  stop: vi.fn(),
}));

vi.mock("../../src/monitoring/log-streamer.js", () => ({
  listContainers: docker.list,
  startLogStreamer: () => ({ syncContainers: docker.sync, stop: docker.stop }),
}));
vi.mock("../../src/store/logs.js", () => ({ insertLogs: vi.fn() }));
vi.mock("../../src/store/log-pubsub.js", () => ({ publishLog: vi.fn() }));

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
