import { and, count, desc, eq, gte, ilike } from "drizzle-orm";
import { Elysia, t } from "elysia";
import { testAlert } from "../alerts/dispatcher.js";
import type {
  AlertChannel,
  AlertCondition,
  AlertRule,
  AlertSeverity,
} from "../alerts/rules-engine.js";
import { config } from "../lib/config.js";
import { parseLimit, parseOffset } from "../lib/pagination.js";
import { applyScope, assertResourceProject, isScope } from "../lib/project-scope.js";
import { denyIfCannotDelete } from "../lib/rbac.js";
import { db } from "../store/db.js";
import { alertHistory, alerts } from "../store/schema.js";

export const alertsRoutes = new Elysia({ prefix: "/api/alerts" })

  .get(
    "/",
    async ({ query, request, set }) => {
      const scope = await applyScope({
        request,
        query: query as Record<string, unknown>,
        set,
      });
      if (!isScope(scope)) return scope;

      const { search, limit = "50", offset = "0" } = query;
      const lim = parseLimit(limit);
      const off = parseOffset(offset);
      const conditions = [];
      if (scope.projectId) conditions.push(eq(alerts.projectId, scope.projectId));
      if (search) {
        const escaped = search.replace(/[%_]/g, "\\$&");
        conditions.push(ilike(alerts.name, `%${escaped}%`));
      }
      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [items, totalResult] = await Promise.all([
        db
          .select()
          .from(alerts)
          .where(where)
          .orderBy(desc(alerts.createdAt))
          .limit(lim)
          .offset(off),
        db.select({ total: count() }).from(alerts).where(where),
      ]);

      return {
        items,
        total: totalResult[0]?.total ?? 0,
        limit: lim,
        offset: off,
      };
    },
    {
      query: t.Object({
        projectId: t.Optional(t.String()),
        // tenantId is accepted as an alias for projectId. tenantScopePlugin
        // resolves it to the bound project UUID before the handler runs.
        tenantId: t.Optional(t.String()),
        search: t.Optional(t.String()),
        limit: t.Optional(t.String()),
        offset: t.Optional(t.String()),
      }),
    },
  )

  .get(
    "/:id",
    async ({ params, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;

      const [alert] = await db.select().from(alerts).where(eq(alerts.id, params.id)).limit(1);
      if (!alert || !assertResourceProject(alert.projectId, scope.projectId, scope.admin)) {
        set.status = 404;
        return { error: "Alert not found" };
      }

      const history = await db
        .select()
        .from(alertHistory)
        .where(eq(alertHistory.alertId, params.id))
        .orderBy(desc(alertHistory.triggeredAt))
        .limit(20);

      return { ...alert, history };
    },
    { params: t.Object({ id: t.String() }) },
  )

  .post(
    "/",
    async ({ body, request, set }) => {
      // Defense-in-depth: re-validate the condition type at runtime in case
      // the Elysia schema is ever loosened. The DB column is jsonb with no
      // CHECK constraint, so this is the only place we can reject invalid
      // condition types before they reach storage.
      if (
        body.condition.type.startsWith("uptime_") &&
        (!Number.isInteger(body.condition.threshold) ||
          body.condition.threshold < 1 ||
          body.condition.threshold > 1000)
      ) {
        set.status = 400;
        return { error: "Uptime thresholds must be between 1 and 1000 checks" };
      }
      const ALLOWED_CONDITION_TYPES = [
        "error_rate",
        "uptime_down",
        "uptime_missing",
        "resource_threshold",
        "trace_count",
        "trace_error",
        "token_usage",
        "ai_cost",
        "recovery",
        "cert_expiry",
        "agent_health",
      ] as const;
      if (
        !ALLOWED_CONDITION_TYPES.includes(
          body.condition.type as (typeof ALLOWED_CONDITION_TYPES)[number],
        )
      ) {
        set.status = 400;
        return {
          error: `Invalid condition type: ${body.condition.type}`,
          allowed: ALLOWED_CONDITION_TYPES,
        };
      }

      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;

      if (!scope.admin && body.projectId !== scope.projectId) {
        set.status = 403;
        return { error: "Forbidden: cannot create alerts for another project" };
      }
      const boundProjectId = scope.admin ? body.projectId : (scope.projectId as string);

      const [created] = await db
        .insert(alerts)
        .values({
          name: body.name,
          projectId: boundProjectId,
          severity: body.severity ?? "warning",
          condition: body.condition as AlertCondition,
          channels: body.channels as Array<{ type: string; target: string }>,
          cooldownSeconds: body.cooldownSeconds ?? 300,
        })
        .returning();
      return created;
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1 }),
        projectId: t.String(),
        severity: t.Optional(
          t.Union([t.Literal("critical"), t.Literal("warning"), t.Literal("info")]),
        ),
        condition: t.Object({
          type: t.Union([
            t.Literal("error_rate"),
            t.Literal("uptime_down"),
            t.Literal("uptime_missing"),
            t.Literal("resource_threshold"),
            t.Literal("trace_count"),
            t.Literal("trace_error"),
            t.Literal("token_usage"),
            t.Literal("ai_cost"),
            t.Literal("recovery"),
            t.Literal("cert_expiry"),
            t.Literal("agent_health"),
          ]),
          threshold: t.Number(),
          duration: t.Optional(t.Number()),
          operator: t.Union([
            t.Literal("gt"),
            t.Literal("lt"),
            t.Literal("eq"),
            t.Literal("gte"),
            t.Literal("lte"),
          ]),
          consecutiveFailures: t.Optional(t.Integer({ minimum: 1, maximum: 1000 })),
          resource: t.Optional(t.Union([t.Literal("cpu"), t.Literal("memory"), t.Literal("disk")])),
          model: t.Optional(t.String()),
          host: t.Optional(t.String()),
          port: t.Optional(t.Number()),
        }),
        channels: t.Array(
          t.Object({
            type: t.Union([
              t.Literal("telegram"),
              t.Literal("discord"),
              t.Literal("email"),
              t.Literal("slack"),
              t.Literal("webhook"),
              t.Literal("pagerduty"),
              t.Literal("teams"),
              t.Literal("ntfy"),
              t.Literal("gotify"),
              t.Literal("pushover"),
            ]),
            target: t.String(),
          }),
        ),
        cooldownSeconds: t.Optional(t.Number({ minimum: 60 })),
      }),
    },
  )

  .put(
    "/:id",
    async ({ params, body, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;

      const [existing] = await db
        .select({ id: alerts.id, projectId: alerts.projectId })
        .from(alerts)
        .where(eq(alerts.id, params.id))
        .limit(1);
      if (!existing || !assertResourceProject(existing.projectId, scope.projectId, scope.admin)) {
        set.status = 404;
        return { error: "Alert not found" };
      }

      const updateData: Record<string, unknown> = {};
      if (body.name !== undefined) updateData.name = body.name;
      if (body.severity !== undefined) updateData.severity = body.severity;
      if (body.condition !== undefined) {
        // Validate condition structure matches the POST schema
        const cond = body.condition as AlertCondition;
        if (!cond.type || !Number.isFinite(cond.threshold)) {
          set.status = 400;
          return { error: "Invalid condition: type and threshold are required" };
        }
        if (
          cond.type.startsWith("uptime_") &&
          (!Number.isInteger(cond.threshold) || cond.threshold < 1 || cond.threshold > 1000)
        ) {
          set.status = 400;
          return { error: "Uptime thresholds must be between 1 and 1000 checks" };
        }
        updateData.condition = cond;
      }
      if (body.channels !== undefined)
        updateData.channels = body.channels as Array<{
          type: string;
          target: string;
        }>;
      if (body.isActive !== undefined) updateData.isActive = body.isActive;
      if (body.cooldownSeconds !== undefined) updateData.cooldownSeconds = body.cooldownSeconds;

      const [updated] = await db
        .update(alerts)
        .set(updateData)
        .where(eq(alerts.id, params.id))
        .returning();
      return updated;
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        name: t.Optional(t.String({ minLength: 1 })),
        severity: t.Optional(
          t.Union([t.Literal("critical"), t.Literal("warning"), t.Literal("info")]),
        ),
        condition: t.Optional(
          t.Object({
            type: t.Union([
              t.Literal("error_rate"),
              t.Literal("uptime_down"),
              t.Literal("uptime_missing"),
              t.Literal("resource_threshold"),
              t.Literal("trace_count"),
              t.Literal("trace_error"),
              t.Literal("token_usage"),
              t.Literal("ai_cost"),
              t.Literal("recovery"),
              t.Literal("cert_expiry"),
              t.Literal("agent_health"),
            ]),
            threshold: t.Number(),
            operator: t.Optional(
              t.Union([
                t.Literal("gt"),
                t.Literal("lt"),
                t.Literal("eq"),
                t.Literal("gte"),
                t.Literal("lte"),
              ]),
            ),
            duration: t.Optional(t.Number()),
            consecutiveFailures: t.Optional(t.Integer({ minimum: 1, maximum: 1000 })),
            resource: t.Optional(
              t.Union([t.Literal("cpu"), t.Literal("memory"), t.Literal("disk")]),
            ),
            model: t.Optional(t.String()),
            host: t.Optional(t.String()),
            port: t.Optional(t.Number()),
          }),
        ),
        channels: t.Optional(
          t.Array(
            t.Object({
              type: t.Union([
                t.Literal("telegram"),
                t.Literal("discord"),
                t.Literal("email"),
                t.Literal("slack"),
                t.Literal("webhook"),
                t.Literal("pagerduty"),
                t.Literal("teams"),
                t.Literal("ntfy"),
                t.Literal("gotify"),
                t.Literal("pushover"),
              ]),
              target: t.String(),
            }),
          ),
        ),
        isActive: t.Optional(t.Boolean()),
        cooldownSeconds: t.Optional(t.Number({ minimum: 60 })),
      }),
    },
  )

  .delete(
    "/:id",
    async ({ params, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;
      const denied = await denyIfCannotDelete(scope, set);
      if (denied) return denied;

      const [existing] = await db
        .select({ id: alerts.id, projectId: alerts.projectId })
        .from(alerts)
        .where(eq(alerts.id, params.id))
        .limit(1);
      if (!existing || !assertResourceProject(existing.projectId, scope.projectId, scope.admin)) {
        set.status = 404;
        return { error: "Alert not found" };
      }

      await db.transaction(async (tx) => {
        await tx.delete(alertHistory).where(eq(alertHistory.alertId, params.id));
        await tx.delete(alerts).where(eq(alerts.id, params.id));
      });
      return { deleted: true };
    },
    { params: t.Object({ id: t.String() }) },
  )

  .post(
    "/:id/test",
    async ({ params, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;

      const [alert] = await db.select().from(alerts).where(eq(alerts.id, params.id)).limit(1);
      if (!alert || !assertResourceProject(alert.projectId, scope.projectId, scope.admin)) {
        set.status = 404;
        return { error: "Alert not found" };
      }

      const rule: AlertRule = {
        id: alert.id,
        name: alert.name,
        projectId: alert.projectId,
        severity: (alert.severity as AlertSeverity) ?? "warning",
        condition: alert.condition as AlertCondition,
        channels: (alert.channels ?? []) as unknown as AlertChannel[],
        isActive: alert.isActive,
        cooldownSeconds: alert.cooldownSeconds,
        createdAt: alert.createdAt,
      };

      return testAlert(rule);
    },
    { params: t.Object({ id: t.String() }) },
  )

  .get(
    "/history",
    async ({ query, request, set }) => {
      const scope = await applyScope({
        request,
        query: query as Record<string, unknown>,
        set,
      });
      if (!isScope(scope)) return scope;

      const { alertId, limit = "50", offset = "0" } = query;
      const lim = parseLimit(limit);
      const off = parseOffset(offset);
      const conditions = [];
      if (query.from) {
        const start = new Date(query.from);
        if (!Number.isFinite(start.getTime())) {
          set.status = 400;
          return { error: "Invalid start date" };
        }
        conditions.push(gte(alertHistory.triggeredAt, start));
      }
      if (alertId) conditions.push(eq(alertHistory.alertId, alertId));
      if (scope.projectId) conditions.push(eq(alerts.projectId, scope.projectId));
      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [items, totalResult] = await Promise.all([
        scope.projectId
          ? db
              .select({
                id: alertHistory.id,
                alertId: alertHistory.alertId,
                triggeredAt: alertHistory.triggeredAt,
                resolvedAt: alertHistory.resolvedAt,
                context: alertHistory.context,
              })
              .from(alertHistory)
              .innerJoin(alerts, eq(alertHistory.alertId, alerts.id))
              .where(where)
              .orderBy(desc(alertHistory.triggeredAt))
              .limit(lim)
              .offset(off)
          : db
              .select()
              .from(alertHistory)
              .where(where)
              .orderBy(desc(alertHistory.triggeredAt))
              .limit(lim)
              .offset(off),
        scope.projectId
          ? db
              .select({ total: count() })
              .from(alertHistory)
              .innerJoin(alerts, eq(alertHistory.alertId, alerts.id))
              .where(where)
          : db.select({ total: count() }).from(alertHistory).where(where),
      ]);

      return {
        items,
        total: totalResult[0]?.total ?? 0,
        limit: lim,
        offset: off,
      };
    },
    {
      query: t.Object({
        alertId: t.Optional(t.String()),
        from: t.Optional(t.String()),
        projectId: t.Optional(t.String()),
        tenantId: t.Optional(t.String()),
        limit: t.Optional(t.String()),
        offset: t.Optional(t.String()),
      }),
    },
  )

  // ── Test all active alerts ─────────────────────────────────────────────
  .post("/test-all", async ({ request, set, query }) => {
    const scope = await applyScope({ query, request, set });
    if (!isScope(scope)) return scope;

    try {
      const activeConditions = [eq(alerts.isActive, true)];
      if (scope.projectId) activeConditions.push(eq(alerts.projectId, scope.projectId));
      const activeAlerts = await db
        .select()
        .from(alerts)
        .where(and(...activeConditions));

      if (activeAlerts.length === 0) {
        return { message: "No active alerts to test", results: [] };
      }

      const results = [];
      for (const alert of activeAlerts) {
        const rule: AlertRule = {
          id: alert.id,
          name: alert.name,
          projectId: alert.projectId,
          severity: (alert.severity as AlertSeverity) ?? "warning",
          condition: alert.condition as AlertCondition,
          channels: (alert.channels ?? []) as unknown as AlertChannel[],
          isActive: alert.isActive,
          cooldownSeconds: alert.cooldownSeconds,
          createdAt: alert.createdAt,
        };

        const result = await testAlert(rule);
        results.push({ id: alert.id, name: alert.name, ...result });
      }

      return {
        message: `Tested ${results.length} alert(s)`,
        results,
      };
    } catch (err) {
      set.status = 500;
      return {
        error: "Failed to test alerts",
        detail: config.NODE_ENV === "development" ? String(err) : "Internal error",
      };
    }
  })

  // ── List available notification channels ───────────────────────────────
  .get("/channels", () => {
    return {
      channels: [
        {
          type: "telegram",
          name: "Telegram",
          description: "Send alerts via Telegram Bot API",
          configFields: [
            {
              key: "botToken",
              label: "Bot Token",
              envVar: "TELEGRAM_BOT_TOKEN",
              required: true,
            },
            {
              key: "chatId",
              label: "Chat ID",
              envVar: "TELEGRAM_CHAT_ID",
              required: true,
            },
          ],
          configured: !!(config.TELEGRAM_BOT_TOKEN && config.TELEGRAM_CHAT_ID),
        },
        {
          type: "discord",
          name: "Discord",
          description: "Send alerts via Discord webhook",
          configFields: [
            {
              key: "webhookUrl",
              label: "Webhook URL",
              envVar: "DISCORD_WEBHOOK_URL",
              required: true,
            },
          ],
          configured: !!config.DISCORD_WEBHOOK_URL,
        },
        {
          type: "email",
          name: "Email (SMTP)",
          description: "Send alerts via SMTP email",
          configFields: [
            {
              key: "host",
              label: "SMTP Host",
              envVar: "SMTP_HOST",
              required: true,
            },
            {
              key: "port",
              label: "SMTP Port",
              envVar: "SMTP_PORT",
              required: true,
            },
            {
              key: "user",
              label: "SMTP User",
              envVar: "SMTP_USER",
              required: false,
            },
            {
              key: "pass",
              label: "SMTP Password",
              envVar: "SMTP_PASS",
              required: false,
            },
            {
              key: "from",
              label: "From Address",
              envVar: "SMTP_FROM",
              required: true,
            },
            {
              key: "to",
              label: "Default recipient",
              envVar: "",
              required: false,
            },
          ],
          configured: !!(config.SMTP_HOST && config.SMTP_FROM),
        },
        {
          type: "slack",
          name: "Slack",
          description: "Send alerts via Slack incoming webhook",
          configFields: [
            {
              key: "webhookUrl",
              label: "Webhook URL",
              envVar: "SLACK_WEBHOOK_URL",
              required: true,
            },
          ],
          configured: !!config.SLACK_WEBHOOK_URL,
        },
        {
          type: "webhook",
          name: "Generic Webhook",
          description: "POST alert JSON to any URL",
          configFields: [
            {
              key: "url",
              label: "Webhook URL",
              envVar: "WEBHOOK_URL",
              required: true,
            },
          ],
          configured: !!config.WEBHOOK_URL,
        },
        {
          type: "pagerduty",
          name: "PagerDuty",
          description: "Trigger PagerDuty incidents via Events API v2",
          configFields: [
            {
              key: "routingKey",
              label: "Routing Key",
              envVar: "PAGERDUTY_ROUTING_KEY",
              required: true,
            },
          ],
          configured: !!config.PAGERDUTY_ROUTING_KEY,
        },
        {
          type: "teams",
          name: "Microsoft Teams",
          description: "Send alerts via Teams incoming webhook",
          configFields: [
            {
              key: "webhookUrl",
              label: "Webhook URL",
              envVar: "TEAMS_WEBHOOK_URL",
              required: true,
            },
          ],
          configured: !!config.TEAMS_WEBHOOK_URL,
        },
        {
          type: "ntfy",
          name: "ntfy.sh",
          description: "Push notifications via ntfy.sh",
          configFields: [
            {
              key: "topic",
              label: "Topic",
              envVar: "NTFY_TOPIC",
              required: true,
            },
          ],
          configured: !!config.NTFY_TOPIC,
        },
        {
          type: "gotify",
          name: "Gotify",
          description: "Self-hosted push notifications via Gotify",
          configFields: [
            {
              key: "server",
              label: "Server URL",
              envVar: "GOTIFY_SERVER",
              required: true,
            },
            {
              key: "token",
              label: "App Token",
              envVar: "GOTIFY_TOKEN",
              required: true,
            },
          ],
          configured: !!(config.GOTIFY_SERVER && config.GOTIFY_TOKEN),
        },
        {
          type: "pushover",
          name: "Pushover",
          description: "Mobile push notifications via Pushover",
          configFields: [
            {
              key: "userKey",
              label: "User Key",
              envVar: "PUSHOVER_USER_KEY",
              required: true,
            },
            {
              key: "token",
              label: "App Token",
              envVar: "PUSHOVER_TOKEN",
              required: true,
            },
          ],
          configured: !!(config.PUSHOVER_USER_KEY && config.PUSHOVER_TOKEN),
        },
      ],
    };
  });
