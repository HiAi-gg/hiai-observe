import { expect, test } from "vitest";
import { collectContainers } from "../packages/hiai-observe/src/agent-docker.js";

test("host reporting survives missing or denied Docker access", async () => {
  expect(
    await collectContainers(async () => {
      throw Error("EACCES");
    }),
  ).toEqual([]);
  expect(await collectContainers(async () => null)).toEqual([]);
});

test("collects running snapshots, skipping stopped, malformed and disappeared containers", async () => {
  const id = "a".repeat(64);
  const row = { Id: id, Names: ["/shop"], State: "running" };
  const calls: string[] = [];
  const data = await collectContainers(async (path) => {
    calls.push(path);
    if (path === "/containers/json")
      return [
        row,
        { ...row, State: "exited" },
        { ...row, Id: "../info" },
        { ...row, Id: "b".repeat(64) },
      ];
    if (!path.includes(id)) throw Error("gone");
    return {
      cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 1300, online_cpus: 2 },
      precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 300 },
      memory_stats: { usage: 5242880, limit: 10485760 },
    };
  });
  expect(calls).toHaveLength(3);
  expect(data).toEqual([
    { id, name: "shop", status: "running", memory: 5, memoryLimit: 10, memoryPercent: 50, cpu: 20 },
  ]);
});
