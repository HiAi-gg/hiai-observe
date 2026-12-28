import { expect, test } from "vitest";
import { collectGpu } from "../packages/hiai-observe/src/agent-gpu.js";

test("reports each usable NVIDIA device and nullable temperatures", async () => {
  const base = { utilizationPercent: 19, memoryUsedMb: 1024, memoryTotalMb: 2048 };
  expect(
    await collectGpu(
      async () =>
        "0, 19, 1024, 2048, 41\r\n1,19,1024,2048,N/A\n2,19,1024,2048,[N/A]\n3,broken,400,700,34\n",
    ),
  ).toEqual([
    { ...base, gpuIndex: 0, temperatureC: 41 },
    { ...base, gpuIndex: 1, temperatureC: null },
    { ...base, gpuIndex: 2, temperatureC: null },
  ]);
});

test("missing and hanging drivers do not block the rest of the snapshot", async () => {
  expect(
    await collectGpu(async () => {
      throw new Error("ENOENT");
    }),
  ).toEqual([]);
  expect(await collectGpu(() => new Promise<string>(() => {}), 10)).toEqual([]);
}, 1000);
