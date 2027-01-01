import { createHash, randomBytes } from "node:crypto";
import { Elysia, t } from "elysia";
import { config } from "../lib/config.js";
import { applyScope, assertResourceProject, isScope } from "../lib/project-scope.js";
import { denyIfCannotDelete } from "../lib/rbac.js";
import { DEFAULT_HEARTBEAT_GRACE_SECONDS } from "../monitoring/checks/heartbeat-check.js";
import {
  createMonitor,
  deleteMonitor,
  getChecks,
  getLatestChecks,
  getMonitor,
  getMonitorGroups,
  getMonitors,
  getUptimePercentage,
  getUptimePercentages,
  recordHeartbeat,
  updateMonitor,
} from "../store/uptime.js";

export function hashHeartbeatToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function sanitizeMonitor<T extends Record<string, unknown>>(
  monitor: T,
): Omit<T, "heartbeatTokenHash"> {
  const { heartbeatTokenHash: _, ...rest } = monitor;
  return rest;
}

const DEFAULT_LOCAL_URL = "http://localhost:8001";

export function heartbeatBaseUrl(
  cfg: Pick<typeof config, "OBSERVE_URL" | "BETTER_AUTH_URL" | "PORT"> = config,
): string {
  if (cfg.OBSERVE_URL !== DEFAULT_LOCAL_URL) {
    return cfg.OBSERVE_URL.replace(/\/+$/, "");
  }
  if (cfg.BETTER_AUTH_URL !== DEFAULT_LOCAL_URL) {
    return cfg.BETTER_AUTH_URL.replace(/\/+$/, "");
  }
  return `http://localhost:${cfg.PORT}`;
}

export const monitorsPlugin = new Elysia({ prefix: "/api/monitors" })
  .get(
    "/",
    async ({ query, request, set }) => {
      const scope = await applyScope({
        request,
        query: query as Record<string, unknown>,
        set,
      });
      if (!isScope(scope)) return scope;

      const monitors = await getMonitors(scope.projectId ?? query.project_id, query.group);

      const ids = monitors.map((m) => m.id);
      const hours = query.hours ?? 24;
      const [uptimeMap, latest] = await Promise.all([
        getUptimePercentages(ids, hours),
        getLatestChecks(ids),
      ]);

      const withUptime = monitors.map((m) => ({
        ...sanitizeMonitor(m),
        uptime24h: uptimeMap.get(m.id) ?? 100,
        latestCheck: latest.get(m.id) ?? null,
      }));

      return { monitors: withUptime };
    },
    {
      query: t.Object({
        project_id: t.Optional(t.String()),
        // tenantId is accepted as an alias for project_id. tenantScopePlugin
        // resolves it to the bound project UUID before the handler runs.
        tenantId: t.Optional(t.String()),
        group: t.Optional(t.String()),
        hours: t.Optional(t.Number({ minimum: 1, maximum: 8760 })),
      }),
    },
  )

  .get(
    "/groups",
    async ({ query, request, set }) => {
      const scope = await applyScope({
        request,
        query: query as Record<string, unknown>,
        set,
      });
      if (!isScope(scope)) return scope;

      const groups = await getMonitorGroups(scope.projectId ?? query.project_id);
      return { groups };
    },
    {
      query: t.Object({
        project_id: t.Optional(t.String()),
        // tenantId is accepted as an alias for project_id. tenantScopePlugin
        // resolves it to the bound project UUID before the handler runs.
        tenantId: t.Optional(t.String()),
      }),
    },
  )

  .get("/:id", async ({ params: { id }, request, set }) => {
    const scope = await applyScope({
      request,
      set,
    });
    if (!isScope(scope)) return scope;

    const monitor = await getMonitor(id);
    if (!monitor || !assertResourceProject(monitor.projectId, scope.projectId, scope.admin)) {
      set.status = 404;
      return { error: "Monitor not found" };
    }

    const uptime24h = await getUptimePercentage(id, 24);
    return { monitor: { ...sanitizeMonitor(monitor), uptime24h } };
  })

  .post(
    "/",
    async ({ body, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;

      if (!scope.admin && body.project_id !== scope.projectId) {
        set.status = 403;
        return { error: "Forbidden: cannot create monitors for another project" };
      }
      const boundProjectId = scope.admin ? body.project_id : (scope.projectId as string);
      const isHeartbeat = body.type === "heartbeat";

      if (!isHeartbeat) {
        if (!body.url) {
          set.status = 400;
          return { error: "url is required" };
        }
        try {
          new URL(body.url);
        } catch {
          set.status = 400;
          return { error: "url must be a valid URI" };
        }
      }

      const rawToken = isHeartbeat ? randomBytes(24).toString("base64url") : null;

      try {
        const monitor = await createMonitor({
          name: body.name,
          url: isHeartbeat ? "heartbeat:" : (body.url as string),
          intervalSeconds: body.interval_seconds ?? 60,
          projectId: boundProjectId,
          type: body.type,
          monitorGroup: body.group,
          method: body.method,
          headers: body.headers as Record<string, string> | undefined,
          body: body.body,
          authType: body.auth_type,
          authValue: body.auth_value,
          ignoreSsl: body.ignore_ssl,
          maxRedirects: body.max_redirects,
          keyword: body.keyword,
          keywordNot: body.keyword_not,
          dnsRecordType: body.dns_record_type,
          dnsExpectedValue: body.dns_expected_value,
          dnsResolver: body.dns_resolver,
          heartbeatTokenHash: rawToken ? hashHeartbeatToken(rawToken) : undefined,
          heartbeatGraceSeconds: isHeartbeat
            ? (body.grace_seconds ?? DEFAULT_HEARTBEAT_GRACE_SECONDS)
            : undefined,
        });
        const safe = monitor ? sanitizeMonitor(monitor) : monitor;
        if (rawToken) {
          return {
            monitor: safe,
            heartbeatUrl: `${heartbeatBaseUrl()}/api/heartbeat/${rawToken}`,
          };
        }
        return { monitor: safe };
      } catch (err: unknown) {
        set.status = 400;
        return { error: err instanceof Error ? err.message : "Unknown error" };
      }
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1 }),
        url: t.Optional(t.String()),
        type: t.Optional(t.String()),
        group: t.Optional(t.String()),
        interval_seconds: t.Optional(t.Number({ minimum: 10 })),
        grace_seconds: t.Optional(t.Number({ minimum: 0 })),
        project_id: t.String(),
        method: t.Optional(t.String()),
        headers: t.Optional(t.Record(t.String(), t.String())),
        body: t.Optional(t.String()),
        auth_type: t.Optional(t.String()),
        auth_value: t.Optional(t.String()),
        ignore_ssl: t.Optional(t.Boolean()),
        max_redirects: t.Optional(t.Number({ minimum: 0, maximum: 20 })),
        keyword: t.Optional(t.String()),
        keyword_not: t.Optional(t.String()),
        dns_record_type: t.Optional(t.String()),
        dns_expected_value: t.Optional(t.String()),
        dns_resolver: t.Optional(t.String()),
      }),
    },
  )

  .put(
    "/:id",
    async ({ params: { id }, body, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;

      const existing = await getMonitor(id);
      if (!existing || !assertResourceProject(existing.projectId, scope.projectId, scope.admin)) {
        set.status = 404;
        return { error: "Monitor not found" };
      }

      const resumedHeartbeat =
        existing.type === "heartbeat" && !existing.active && body.active === true;

      const monitor = await updateMonitor(id, {
        name: body.name,
        url: body.url,
        intervalSeconds: body.interval_seconds,
        active: body.active,
        method: body.method,
        headers: body.headers as Record<string, string> | undefined,
        body: body.body,
        authType: body.auth_type,
        authValue: body.auth_value,
        ignoreSsl: body.ignore_ssl,
        maxRedirects: body.max_redirects,
        keyword: body.keyword,
        keywordNot: body.keyword_not,
        dnsRecordType: body.dns_record_type,
        dnsExpectedValue: body.dns_expected_value,
        dnsResolver: body.dns_resolver,
        heartbeatGraceSeconds: body.grace_seconds,
        ...(resumedHeartbeat ? { lastHeartbeatAt: new Date() } : {}),
      });
      return { monitor: monitor ? sanitizeMonitor(monitor) : monitor };
    },
    {
      body: t.Object({
        name: t.Optional(t.String({ minLength: 1 })),
        url: t.Optional(t.String({ format: "uri" })),
        interval_seconds: t.Optional(t.Number({ minimum: 10 })),
        grace_seconds: t.Optional(t.Number({ minimum: 0 })),
        active: t.Optional(t.Boolean()),
        method: t.Optional(t.String()),
        headers: t.Optional(t.Record(t.String(), t.String())),
        body: t.Optional(t.String()),
        auth_type: t.Optional(t.String()),
        auth_value: t.Optional(t.String()),
        ignore_ssl: t.Optional(t.Boolean()),
        max_redirects: t.Optional(t.Number({ minimum: 0, maximum: 20 })),
        keyword: t.Optional(t.String()),
        keyword_not: t.Optional(t.String()),
        dns_record_type: t.Optional(t.String()),
        dns_expected_value: t.Optional(t.String()),
        dns_resolver: t.Optional(t.String()),
      }),
    },
  )

  .delete("/:id", async ({ params: { id }, request, set }) => {
    const scope = await applyScope({
      request,
      set,
    });
    if (!isScope(scope)) return scope;
    const denied = await denyIfCannotDelete(scope, set);
    if (denied) return denied;

    const existing = await getMonitor(id);
    if (!existing || !assertResourceProject(existing.projectId, scope.projectId, scope.admin)) {
      set.status = 404;
      return { error: "Monitor not found" };
    }

    await deleteMonitor(id);
    return { deleted: true };
  })

  .get(
    "/:id/checks",
    async ({ params: { id }, query, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;

      const existing = await getMonitor(id);
      if (!existing || !assertResourceProject(existing.projectId, scope.projectId, scope.admin)) {
        set.status = 404;
        return { error: "Monitor not found" };
      }

      const result = await getChecks(id, {
        limit: query.limit,
        offset: query.offset,
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
      });
      return result;
    },
    {
      query: t.Object({
        limit: t.Optional(t.Number({ minimum: 1, maximum: 200 })),
        offset: t.Optional(t.Number({ minimum: 0 })),
        from: t.Optional(t.String({ format: "date-time" })),
        to: t.Optional(t.String({ format: "date-time" })),
      }),
    },
  )

  .post("/:id/heartbeat-token", async ({ params: { id }, request, set }) => {
    const scope = await applyScope({
      request,
      set,
    });
    if (!isScope(scope)) return scope;

    const existing = await getMonitor(id);
    if (!existing || !assertResourceProject(existing.projectId, scope.projectId, scope.admin)) {
      set.status = 404;
      return { error: "Monitor not found" };
    }

    if (existing.type !== "heartbeat") {
      set.status = 400;
      return { error: "Only heartbeat monitors have a secret address" };
    }

    const rawToken = randomBytes(24).toString("base64url");
    const monitor = await updateMonitor(id, {
      heartbeatTokenHash: hashHeartbeatToken(rawToken),
    });

    return {
      monitor: monitor ? sanitizeMonitor(monitor) : monitor,
      heartbeatUrl: `${heartbeatBaseUrl()}/api/heartbeat/${rawToken}`,
    };
  });

const MAX_FAILURE_MESSAGE = 500;

function failureMessage(value: unknown): string {
  const text = typeof value === "string" ? value.trim().slice(0, MAX_FAILURE_MESSAGE) : "";
  return text || "The job reported a failure";
}

async function handleHeartbeatPing(
  token: string,
  set: { status?: number | string },
  failure: string | null = null,
) {
  const recorded = await recordHeartbeat(hashHeartbeatToken(token), new Date(), failure);
  if (!recorded) {
    set.status = 404;
    return { error: "Not found" };
  }
  return { ok: true };
}

export const heartbeatPlugin = new Elysia({ prefix: "/api/heartbeat" })
  .get("/:token", ({ params: { token }, set }) => handleHeartbeatPing(token, set))
  .post("/:token", ({ params: { token }, set }) => handleHeartbeatPing(token, set))
  .get("/:token/fail", ({ params: { token }, query, set }) =>
    handleHeartbeatPing(token, set, failureMessage(query.message)),
  )
  .post(
    "/:token/fail",
    ({ params: { token }, query, body, set }) =>
      handleHeartbeatPing(token, set, failureMessage(query.message ?? body)),
    { parse: "text" },
  );
