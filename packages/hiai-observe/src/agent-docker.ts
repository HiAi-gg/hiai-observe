type DockerRead = (path: string, signal: AbortSignal) => Promise<unknown>;
type Stats = {
  cpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage: number; online_cpus?: number };
  precpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage: number };
  memory_stats: { usage: number; limit?: number };
};

async function readDocker(path: string, signal: AbortSignal) {
  const res = await fetch("http://localhost" + path, {
    unix: "/var/run/docker.sock",
    redirect: "error",
    signal,
  });
  if (!res.ok) throw Error("Docker unavailable");
  return res.json();
}

function snapshot(id: string, name: string, status: string, stats: Stats) {
  const { cpu_stats: now, precpu_stats: prev, memory_stats: mem } = stats;
  const delta = now.cpu_usage.total_usage - prev.cpu_usage.total_usage;
  const total = now.system_cpu_usage - prev.system_cpu_usage;
  const cpu =
    total > 0 && delta > 0 ? Math.round((delta / total) * (now.online_cpus || 1) * 10000) / 100 : 0;
  if (!Number.isFinite(mem.usage) || mem.usage < 0 || !Number.isFinite(cpu))
    throw Error("Invalid stats");
  return {
    id,
    name,
    status,
    cpu,
    memory: mem.usage / 1048576,
    ...(mem.limit && mem.limit > 0
      ? { memoryLimit: mem.limit / 1048576, memoryPercent: (mem.usage / mem.limit) * 100 }
      : {}),
  };
}

// Never block the host report on a missing socket or an unresponsive daemon.
export async function collectContainers(read: DockerRead = readDocker, budgetMs = 8000) {
  const signal = AbortSignal.timeout(budgetMs);
  const items: ReturnType<typeof snapshot>[] = [];
  try {
    const list = await read("/containers/json", signal);
    if (!Array.isArray(list)) return items;
    let index = 0;
    const worker = async () => {
      while (!signal.aborted && index < list.length) {
        const row = list[index++];
        if (
          row?.State !== "running" ||
          typeof row.Id !== "string" ||
          !/^[a-f0-9]{12,64}$/.test(row.Id)
        )
          continue;
        try {
          const stats = await read(`/containers/${row.Id}/stats?stream=false`, signal);
          const name =
            typeof row.Names?.[0] === "string" ? row.Names[0].replace(/^\//, "") : row.Id;
          items.push(snapshot(row.Id, name, row.State, stats as Stats));
        } catch {
          // A container may have stopped since discovery.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(12, list.length) }, worker));
  } catch {
    // Agent installations do not require Docker privileges.
  }
  return items;
}
