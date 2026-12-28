import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

async function query() {
  const { stdout } = await exec(
    "nvidia-smi",
    [
      "--query-gpu=index,utilization.gpu,memory.used,memory.total,temperature.gpu",
      "--format=csv,noheader,nounits",
    ],
    { timeout: 750, killSignal: "SIGKILL", maxBuffer: 64 * 1024 },
  );
  return stdout;
}

/** Never hold up host metrics, even when the driver does not respond to termination. */
export async function collectGpu(read = query, deadlineMs = 800) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const output = await Promise.race([
      read(),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve(""), deadlineMs);
      }),
    ]);
    return output.split("\n").flatMap((line) => {
      const fields = line.split(",").map((part) => part.trim());
      if (fields.length !== 5 || fields.some((v) => !v)) return [];
      const [gpuIndex, utilizationPercent, memoryUsedMb, memoryTotalMb] = fields.map(Number) as [
        number,
        number,
        number,
        number,
        number,
      ];
      const temperatureC = /^(N\/A|\[N\/A\])$/.test(fields[4] ?? "") ? null : Number(fields[4]);
      if (
        !Number.isSafeInteger(gpuIndex) ||
        gpuIndex < 0 ||
        ![utilizationPercent, memoryUsedMb, memoryTotalMb].every(Number.isFinite) ||
        utilizationPercent < 0 ||
        utilizationPercent > 100 ||
        memoryUsedMb < 0 ||
        memoryTotalMb <= 0 ||
        memoryUsedMb > memoryTotalMb ||
        (temperatureC !== null && !Number.isFinite(temperatureC))
      )
        return [];
      return [{ gpuIndex, utilizationPercent, memoryUsedMb, memoryTotalMb, temperatureC }];
    });
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
