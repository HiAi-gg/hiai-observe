/**
 * Infrastructure monitoring API — Elysia plugin.
 * Supports multi-host filtering via ?hostId=xxx query parameter.
 */

import { Elysia, t } from "elysia";
import { applyScope, isScope } from "../lib/project-scope.js";
import { collectDockerStats } from "../monitoring/docker-collector.js";
import { collectHostStats } from "../monitoring/host-collector.js";
import {
  getContainerLogCounts,
  getContainerStatsByContainer,
  getGpuStatsHistory,
  getHostStatsHistory,
  getLatestContainerStats,
  getLatestGpuStats,
  getLatestHostStats,
  type HostSelection,
  listHosts,
} from "../store/infra.js";

/** A stored row in the shape the local collector returns. */
function toContainer(row: Awaited<ReturnType<typeof getLatestContainerStats>>[number]) {
  return {
    id: row.containerId,
    name: row.name,
    image: row.image,
    status: row.status,
    health_status: row.healthStatus,
    cpu_percent: row.cpuPercent,
    memory_usage_mb: row.memoryUsageMb,
    memory_limit_mb: row.memoryLimitMb,
    memory_percent: row.memoryPercent,
    network_rx_bytes: row.networkRxBytes,
    network_tx_bytes: row.networkTxBytes,
    network_rx_rate: row.networkRxRate,
    network_tx_rate: row.networkTxRate,
    block_read_bytes: row.blockReadBytes,
    block_write_bytes: row.blockWriteBytes,
    restart_count: row.restartCount,
    uptime_seconds: row.uptimeSeconds,
    log_count_24h: 0,
  };
}

/**
 * An admin reads any host. A project key reads the server's own host and the
 * hosts that project pushes, which are stored as `<projectId>:<name>`; the bare
 * name works too.
 */
async function selectHosts(
  request: Request,
  set: { status?: number | string },
  hostId: string | undefined,
): Promise<HostSelection | { error: string }> {
  const scope = await applyScope({ request, set });
  if (!isScope(scope)) return scope;
  if (scope.admin || !scope.projectId) return { hostId };
  const own = `${scope.projectId}:`;
  const named = !hostId || hostId === "local" || hostId.startsWith(own) ? hostId : own + hostId;
  return { hostId: named, projectId: scope.projectId };
}

export const infrastructureRoutes = new Elysia({ prefix: "/api/infrastructure" })

  .get(
    "/containers",
    async ({ set, query, request }) => {
      try {
        const selection = await selectHosts(request, set, query.hostId);
        if ("error" in selection) return selection;
        const { hostId } = selection;
        if (hostId && hostId !== "local") {
          const remote = (await getLatestContainerStats(selection)).map(toContainer);
          return { containers: remote, count: remote.length, hostId };
        }
        const [stats, logCounts] = await Promise.all([
          collectDockerStats(),
          getContainerLogCounts().catch(() => new Map()),
        ]);
        const containersWithLogs = stats.map((s) => ({
          ...s,
          log_count_24h: logCounts.get(s.id) ?? 0,
        }));
        return { containers: containersWithLogs, count: stats.length, hostId: hostId ?? "local" };
      } catch (err) {
        set.status = 503;
        return { error: "Docker unavailable" };
      }
    },
    {
      query: t.Object({
        hostId: t.Optional(t.String()),
      }),
    },
  )

  .get(
    "/containers/:id",
    async ({ params, query, request, set }) => {
      const from = query.from ? new Date(query.from) : new Date(Date.now() - 3600_000);
      const to = query.to ? new Date(query.to) : new Date();
      const selection = await selectHosts(request, set, query.hostId);
      if ("error" in selection) return selection;
      const stats = await getContainerStatsByContainer(params.id, from, to, selection);
      return { containerId: params.id, data: stats, count: stats.length };
    },
    {
      query: t.Object({
        from: t.Optional(t.String()),
        to: t.Optional(t.String()),
        hostId: t.Optional(t.String()),
      }),
    },
  )

  .get(
    "/host",
    async ({ set, query, request }) => {
      try {
        const selection = await selectHosts(request, set, query.hostId);
        if ("error" in selection) return selection;
        const { hostId } = selection;
        // If hostId is specified and not "local", return from DB
        if (hostId && hostId !== "local") {
          const latest = await getLatestHostStats(selection);
          if (!latest) {
            set.status = 404;
            return { error: "Host not found", hostId };
          }
          return latest;
        }
        const stats = await collectHostStats();
        return stats;
      } catch (err) {
        set.status = 503;
        return { error: "Host stats unavailable", detail: String(err) };
      }
    },
    {
      query: t.Object({
        hostId: t.Optional(t.String()),
      }),
    },
  )

  .get(
    "/host/history",
    async ({ query, request, set }) => {
      const from = query.from ? new Date(query.from) : new Date(Date.now() - 3600_000);
      const to = query.to ? new Date(query.to) : new Date();
      const selection = await selectHosts(request, set, query.hostId);
      if ("error" in selection) return selection;
      // One series, so one host: mixing servers would draw a meaningless line.
      const stats = await getHostStatsHistory(from, to, {
        ...selection,
        hostId: selection.hostId ?? "local",
      });
      return { data: stats, count: stats.length };
    },
    {
      query: t.Object({
        from: t.Optional(t.String()),
        to: t.Optional(t.String()),
        hostId: t.Optional(t.String()),
      }),
    },
  )

  .get(
    "/overview",
    async ({ set, query, request }) => {
      try {
        const selection = await selectHosts(request, set, query.hostId);
        if ("error" in selection) return selection;
        const { hostId } = selection;
        const [containers, host, latestContainers, latestHost] = await Promise.all([
          collectDockerStats().catch(() => []),
          collectHostStats().catch(() => null),
          getLatestContainerStats(selection).catch(() => []),
          getLatestHostStats(selection).catch(() => null),
        ]);

        return {
          containers: {
            current: containers,
            count: containers.length,
            historical: latestContainers.length,
          },
          host: {
            current: host,
            historical: latestHost,
          },
          hostId: hostId ?? "local",
        };
      } catch (err) {
        set.status = 503;
        return { error: "Overview unavailable", detail: String(err) };
      }
    },
    {
      query: t.Object({
        hostId: t.Optional(t.String()),
      }),
    },
  )

  // List all known hosts
  .get("/hosts", async ({ request, set }) => {
    const selection = await selectHosts(request, set, undefined);
    if ("error" in selection) return selection;
    const hosts = await listHosts(selection);
    return { hosts, count: hosts.length };
  })

  // GPU stats — latest per host
  .get(
    "/gpu",
    async ({ query, request, set }) => {
      const selection = await selectHosts(request, set, query.hostId);
      if ("error" in selection) return selection;
      const stats = await getLatestGpuStats(selection);
      return { gpus: stats, count: stats.length };
    },
    {
      query: t.Object({
        hostId: t.Optional(t.String()),
      }),
    },
  )

  // GPU stats history
  .get(
    "/gpu/history",
    async ({ query, request, set }) => {
      const from = query.from ? new Date(query.from) : new Date(Date.now() - 3600_000);
      const to = query.to ? new Date(query.to) : new Date();
      const selection = await selectHosts(request, set, query.hostId);
      if ("error" in selection) return selection;
      const stats = await getGpuStatsHistory(from, to, selection);
      return { data: stats, count: stats.length };
    },
    {
      query: t.Object({
        from: t.Optional(t.String()),
        to: t.Optional(t.String()),
        hostId: t.Optional(t.String()),
      }),
    },
  );
