/**
 * Notifications Configuration API
 *
 * CRUD for notification channel config stored in DB.
 * Falls back to .env when no DB config exists.
 */

import { and, eq } from "drizzle-orm";
import { Elysia, t } from "elysia";
import { sendDiscordAlert } from "../alerts/notifiers/discord.js";
import { sendEmailAlert } from "../alerts/notifiers/email.js";
import { sendTelegramAlert } from "../alerts/notifiers/telegram.js";
import { config } from "../lib/config.js";
import { decrypt, encrypt, hasEncryptionKey } from "../lib/crypto.js";
import { applyScope, isScope } from "../lib/project-scope.js";
import { db } from "../store/db.js";
import { notificationConfig } from "../store/schema.js";

const VALID_CHANNELS = [
  "telegram",
  "discord",
  "email",
  "slack",
  "webhook",
  "pagerduty",
  "teams",
  "ntfy",
  "gotify",
  "pushover",
] as const;

export const notificationsRoutes = new Elysia({ prefix: "/api/notifications" })

  // List all notification configs for current project
  .get(
    "/",
    async ({ query, request, set }) => {
      const scope = await applyScope({
        request,
        query: query as Record<string, unknown>,
        set,
      });
      if (!isScope(scope)) return scope;

      const conditions = [];
      if (scope.projectId) conditions.push(eq(notificationConfig.projectId, scope.projectId));
      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const rows = await db.select().from(notificationConfig).where(where);

      const masked = rows.map((r) => {
        const decrypted = decryptConfig(r.config);
        return {
          id: r.id,
          projectId: r.projectId,
          channel: r.channel,
          config: maskSensitive(decrypted),
          enabled: r.enabled,
          configured: isConfigured(decrypted, r.channel),
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        };
      });

      return { notifications: masked };
    },
    {
      query: t.Object({
        projectId: t.Optional(t.String()),
        tenantId: t.Optional(t.String()),
      }),
    },
  )

  // Get config for specific channel
  .get(
    "/:channel",
    async ({ params, query, request, set }) => {
      const scope = await applyScope({
        request,
        query: query as Record<string, unknown>,
        set,
      });
      if (!isScope(scope)) return scope;

      if (!VALID_CHANNELS.includes(params.channel as (typeof VALID_CHANNELS)[number])) {
        set.status = 400;
        return { error: `Invalid channel. Must be: ${VALID_CHANNELS.join(", ")}` };
      }

      const conditions = [eq(notificationConfig.channel, params.channel)];
      if (scope.projectId) conditions.push(eq(notificationConfig.projectId, scope.projectId));
      const where = and(...conditions);

      const [row] = await db.select().from(notificationConfig).where(where).limit(1);

      if (!row) {
        const envConfig = getEnvConfig(params.channel);
        return {
          channel: params.channel,
          config: maskSensitive(envConfig),
          configured: isConfigured(envConfig, params.channel),
          source: "env",
        };
      }

      const decrypted = decryptConfig(row.config);

      return {
        ...row,
        config: maskSensitive(decrypted),
        configured: isConfigured(decrypted, row.channel),
        source: "db",
      };
    },
    {
      params: t.Object({ channel: t.String() }),
      query: t.Object({
        projectId: t.Optional(t.String()),
        tenantId: t.Optional(t.String()),
      }),
    },
  )

  // Upsert notification config
  .put(
    "/:channel",
    async ({ params, body, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;

      if (!VALID_CHANNELS.includes(params.channel as (typeof VALID_CHANNELS)[number])) {
        set.status = 400;
        return { error: `Invalid channel. Must be: ${VALID_CHANNELS.join(", ")}` };
      }

      const recipient = body.config.to?.trim();
      if (params.channel === "email" && recipient && !EMAIL_ADDRESS.test(recipient)) {
        set.status = 400;
        return { error: "Default recipient must be an email address" };
      }

      if (!scope.admin && body.projectId !== scope.projectId) {
        set.status = 403;
        return { error: "Forbidden: cannot configure notifications for another project" };
      }
      const boundProjectId = scope.admin ? body.projectId : (scope.projectId as string);

      if (config.NODE_ENV === "production" && !hasEncryptionKey()) {
        set.status = 400;
        return {
          error: "ENCRYPTION_KEY is required to store notification secrets in production",
        };
      }

      const [existing] = await db
        .select()
        .from(notificationConfig)
        .where(
          and(
            eq(notificationConfig.projectId, boundProjectId),
            eq(notificationConfig.channel, params.channel),
          ),
        )
        .limit(1);

      if (existing) {
        const [updated] = await db
          .update(notificationConfig)
          .set({
            config: encryptConfig(body.config),
            enabled: body.enabled ?? true,
            updatedAt: new Date(),
          })
          .where(eq(notificationConfig.id, existing.id))
          .returning();
        return { id: updated?.id, channel: params.channel, updated: true };
      }

      const [created] = await db
        .insert(notificationConfig)
        .values({
          projectId: boundProjectId,
          channel: params.channel,
          config: encryptConfig(body.config),
          enabled: body.enabled ?? true,
        })
        .returning();

      set.status = 201;
      return { id: created?.id, channel: params.channel, created: true };
    },
    {
      params: t.Object({ channel: t.String() }),
      body: t.Object({
        projectId: t.String(),
        config: t.Record(t.String(), t.String()),
        enabled: t.Optional(t.Boolean()),
      }),
    },
  )

  // Delete notification config
  .delete(
    "/:channel",
    async ({ params, query, request, set }) => {
      const scope = await applyScope({
        request,
        query: query as Record<string, unknown>,
        set,
      });
      if (!isScope(scope)) return scope;

      const conditions = [eq(notificationConfig.channel, params.channel)];
      if (scope.projectId) conditions.push(eq(notificationConfig.projectId, scope.projectId));
      if (!scope.projectId) {
        set.status = 400;
        return { error: "projectId is required" };
      }
      const where = and(...conditions);

      const deleted = await db.delete(notificationConfig).where(where).returning();
      if (deleted.length === 0) {
        set.status = 404;
        return { error: "Not found" };
      }
      return { deleted: true };
    },
    {
      params: t.Object({ channel: t.String() }),
      query: t.Object({
        projectId: t.Optional(t.String()),
        tenantId: t.Optional(t.String()),
      }),
    },
  )

  // Test notification channel
  .post(
    "/:channel/test",
    async ({ params, query, request, set }) => {
      const scope = await applyScope({
        request,
        query: query as Record<string, unknown>,
        set,
      });
      if (!isScope(scope)) return scope;

      if (!VALID_CHANNELS.includes(params.channel as (typeof VALID_CHANNELS)[number])) {
        set.status = 400;
        return { error: `Invalid channel. Must be: ${VALID_CHANNELS.join(", ")}` };
      }

      // Load config from DB or fall back to env
      let dbConfig: Record<string, string> | null = null;
      const cfgProjectId = scope.projectId ?? query.projectId;
      if (cfgProjectId) {
        const [row] = await db
          .select()
          .from(notificationConfig)
          .where(
            and(
              eq(notificationConfig.projectId, cfgProjectId),
              eq(notificationConfig.channel, params.channel),
            ),
          )
          .limit(1);
        dbConfig = row ? decryptConfig(row.config) : null;
      }

      const testPayload = {
        title: "Test Alert",
        status: "warning" as const,
        details: "This is a test notification from HiAi Observe",
        currentValue: 42,
        threshold: 10,
        ruleName: "Test Rule",
        timestamp: new Date(),
      };

      let result: { ok: boolean; error?: string };

      switch (params.channel) {
        case "telegram": {
          const chatId = dbConfig?.chatId || config.TELEGRAM_CHAT_ID;
          if (!chatId) {
            set.status = 400;
            return { error: "No chat ID configured" };
          }
          result = await sendTelegramAlert(
            chatId,
            { chatId, ...testPayload },
            { botToken: dbConfig?.botToken },
          );
          break;
        }
        case "discord": {
          const webhookUrl = dbConfig?.webhookUrl || config.DISCORD_WEBHOOK_URL;
          if (!webhookUrl) {
            set.status = 400;
            return { error: "No webhook URL configured" };
          }
          result = await sendDiscordAlert(webhookUrl, testPayload, dbConfig ?? undefined);
          break;
        }
        case "email": {
          const to = dbConfig?.to || config.SMTP_USER;
          if (!to) {
            set.status = 400;
            return { error: "No recipient configured" };
          }
          result = await sendEmailAlert({ to, ...testPayload }, dbConfig ?? undefined);
          break;
        }
        case "slack": {
          const webhookUrl = dbConfig?.webhookUrl || config.SLACK_WEBHOOK_URL;
          if (!webhookUrl) {
            set.status = 400;
            return { error: "No webhook URL configured" };
          }
          const { sendSlackAlert } = await import("../alerts/notifiers/slack.js");
          result = await sendSlackAlert(webhookUrl, testPayload, dbConfig ?? undefined);
          break;
        }
        case "webhook": {
          const webhookUrl = dbConfig?.url || config.WEBHOOK_URL;
          if (!webhookUrl) {
            set.status = 400;
            return { error: "No webhook URL configured" };
          }
          const { sendWebhookAlert } = await import("../alerts/notifiers/webhook.js");
          result = await sendWebhookAlert(webhookUrl, testPayload, dbConfig ?? undefined);
          break;
        }
        case "pagerduty": {
          const routingKey = dbConfig?.routingKey || config.PAGERDUTY_ROUTING_KEY;
          if (!routingKey) {
            set.status = 400;
            return { error: "No routing key configured" };
          }
          const { sendPagerdutyAlert } = await import("../alerts/notifiers/pagerduty.js");
          result = await sendPagerdutyAlert(routingKey, testPayload, dbConfig ?? undefined);
          break;
        }
        case "teams": {
          const webhookUrl = dbConfig?.webhookUrl || config.TEAMS_WEBHOOK_URL;
          if (!webhookUrl) {
            set.status = 400;
            return { error: "No webhook URL configured" };
          }
          const { sendTeamsAlert } = await import("../alerts/notifiers/teams.js");
          result = await sendTeamsAlert(webhookUrl, testPayload, dbConfig ?? undefined);
          break;
        }
        case "ntfy": {
          const topic = dbConfig?.topic || config.NTFY_TOPIC;
          if (!topic) {
            set.status = 400;
            return { error: "No topic configured" };
          }
          const { sendNtfyAlert } = await import("../alerts/notifiers/ntfy.js");
          result = await sendNtfyAlert(topic, testPayload, dbConfig ?? undefined);
          break;
        }
        case "gotify": {
          const server = dbConfig?.server || config.GOTIFY_SERVER;
          if (!server) {
            set.status = 400;
            return { error: "No server URL configured" };
          }
          const { sendGotifyAlert } = await import("../alerts/notifiers/gotify.js");
          result = await sendGotifyAlert(server, testPayload, dbConfig ?? undefined);
          break;
        }
        case "pushover": {
          const userKey = dbConfig?.userKey || config.PUSHOVER_USER_KEY;
          if (!userKey) {
            set.status = 400;
            return { error: "No user key configured" };
          }
          const { sendPushoverAlert } = await import("../alerts/notifiers/pushover.js");
          result = await sendPushoverAlert(userKey, testPayload, dbConfig ?? undefined);
          break;
        }
        default:
          result = { ok: false, error: "Unknown channel" };
      }

      return result;
    },
    {
      params: t.Object({ channel: t.String() }),
      query: t.Object({
        projectId: t.Optional(t.String()),
        tenantId: t.Optional(t.String()),
      }),
    },
  );

// Helpers

function maskSensitive(config: Record<string, string> | null): Record<string, string> {
  if (!config) return {};
  const masked: Record<string, string> = {};
  const sensitiveKeys = ["botToken", "token", "pass", "password", "secret", "webhookUrl", "apiKey"];

  for (const [key, value] of Object.entries(config)) {
    if (!value) {
      masked[key] = "";
      continue;
    }
    if (
      SENSITIVE_KEYS.has(key) ||
      sensitiveKeys.some((k) => key.toLowerCase().includes(k.toLowerCase()))
    ) {
      masked[key] = value.length > 8 ? `${value.slice(0, 4)}••••${value.slice(-4)}` : "••••";
    } else {
      masked[key] = value;
    }
  }
  return masked;
}

function isConfigured(config: Record<string, string> | null, channel: string): boolean {
  if (!config) return false;
  switch (channel) {
    case "telegram":
      return !!(config.botToken && config.chatId);
    case "discord":
      return !!config.webhookUrl;
    case "email":
      return !!(config.host && config.from);
    case "slack":
      return !!config.webhookUrl;
    case "webhook":
      return !!config.url;
    case "pagerduty":
      return !!config.routingKey;
    case "teams":
      return !!config.webhookUrl;
    case "ntfy":
      return !!config.topic;
    case "gotify":
      return !!(config.server && config.token);
    case "pushover":
      return !!(config.userKey && config.token);
    default:
      return false;
  }
}

const SENSITIVE_KEYS = new Set([
  "botToken",
  "webhookUrl",
  "url",
  "routingKey",
  "secret",
  "token",
  "pass",
  "password",
  "userKey",
  "apiKey",
]);

const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function encryptConfig(config: Record<string, string>): Record<string, string> {
  if (!hasEncryptionKey()) return config;
  const encrypted: Record<string, string> = {};
  for (const [k, v] of Object.entries(config)) {
    encrypted[k] = SENSITIVE_KEYS.has(k) && v ? encrypt(v) : v;
  }
  return encrypted;
}

function decryptConfig(config: Record<string, string>): Record<string, string> {
  if (!hasEncryptionKey()) return config;
  const decrypted: Record<string, string> = {};
  for (const [k, v] of Object.entries(config)) {
    decrypted[k] = SENSITIVE_KEYS.has(k) && v ? decrypt(v) : v;
  }
  return decrypted;
}

function getEnvConfig(channel: string): Record<string, string> {
  switch (channel) {
    case "telegram":
      return {
        botToken: config.TELEGRAM_BOT_TOKEN || "",
        chatId: config.TELEGRAM_CHAT_ID || "",
      };
    case "discord":
      return { webhookUrl: config.DISCORD_WEBHOOK_URL || "" };
    case "email":
      return {
        host: config.SMTP_HOST || "",
        port: config.SMTP_PORT || "587",
        user: config.SMTP_USER || "",
        pass: config.SMTP_PASS || "",
        from: config.SMTP_FROM || "",
      };
    case "slack":
      return { webhookUrl: config.SLACK_WEBHOOK_URL || "" };
    case "webhook":
      return {
        url: config.WEBHOOK_URL || "",
        secret: config.WEBHOOK_SECRET || "",
      };
    case "pagerduty":
      return { routingKey: config.PAGERDUTY_ROUTING_KEY || "" };
    case "teams":
      return { webhookUrl: config.TEAMS_WEBHOOK_URL || "" };
    case "ntfy":
      return {
        topic: config.NTFY_TOPIC || "",
        server: config.NTFY_SERVER || "",
      };
    case "gotify":
      return {
        server: config.GOTIFY_SERVER || "",
        token: config.GOTIFY_TOKEN || "",
      };
    case "pushover":
      return {
        userKey: config.PUSHOVER_USER_KEY || "",
        token: config.PUSHOVER_TOKEN || "",
      };
    default:
      return {};
  }
}
