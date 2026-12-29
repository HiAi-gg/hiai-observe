/**
 * Alert Dispatcher
 *
 * Routes triggered alerts to configured notification channels.
 * Loads channel config from DB first, falls back to .env.
 */

import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { logger } from "../lib/logger.js";
import { decryptConfig } from "../lib/notification-config.js";
import { db } from "../store/db.js";
import { alertHistory, notificationConfig } from "../store/schema.js";
import { sendDiscordAlert } from "./notifiers/discord.js";
import { sendEmailAlert } from "./notifiers/email.js";
import { sendGotifyAlert } from "./notifiers/gotify.js";
import { sendNtfyAlert } from "./notifiers/ntfy.js";
import { sendPagerdutyAlert } from "./notifiers/pagerduty.js";
import { sendPushoverAlert } from "./notifiers/pushover.js";
import { sendSlackAlert } from "./notifiers/slack.js";
import { sendTeamsAlert } from "./notifiers/teams.js";
import { sendTelegramAlert } from "./notifiers/telegram.js";
import { sendWebhookAlert } from "./notifiers/webhook.js";
import type { AlertChannel, AlertEvaluationResult, AlertRule } from "./rules-engine.js";

export interface DispatchResult {
  alertId: string;
  delivery: "journal" | "delivered" | "partial" | "failed";
  channels: Array<{ type: string; target: string; ok: boolean; error?: string }>;
}

const SEVERITY_EMOJI: Record<string, string> = {
  critical: "\u{1F534}", // red circle
  warning: "\u{1F7E1}", // yellow circle
  info: "\u{1F535}", // blue circle
  recovered: "\u{1F7E2}", // green circle
};

export async function dispatchAlert(
  rule: AlertRule,
  result: AlertEvaluationResult,
  overrideStatus?: "critical" | "warning" | "recovered" | "test",
): Promise<DispatchResult> {
  const timestamp = new Date();
  const id = randomUUID();
  const status =
    overrideStatus === "recovered"
      ? "recovered"
      : rule.severity === "critical" || overrideStatus === "critical"
        ? "critical"
        : "warning";
  const context = {
    ruleName: rule.name,
    condition: rule.condition,
    status:
      overrideStatus === "test"
        ? "test"
        : status === "recovered"
          ? "recovered"
          : result.monitorId
            ? "down"
            : "triggered",
    monitorId: result.monitorId,
    findingIds: result.findingIds,
    result,
  };
  // Persist the observation before contacting any external service. No targets,
  // credentials, or raw provider errors are stored in the shared history.
  await db.insert(alertHistory).values({
    id,
    alertId: rule.id,
    triggeredAt: timestamp,
    context: { ...context, delivery: "pending", channelResults: [] },
  });
  const channels: DispatchResult["channels"] = [];
  let configFailed = false;
  try {
    const rows = await db
      .select()
      .from(notificationConfig)
      .where(eq(notificationConfig.projectId, rule.projectId));
    const settings = new Map(rows.map((row) => [row.channel, row]));
    const targets = rule.channels.length
      ? rule.channels
      : rows
          .filter((row) => row.enabled !== false)
          .map((row) => ({ type: row.channel as AlertChannel["type"], target: "" }));
    for (const channel of targets) {
      const row = settings.get(channel.type);
      if (row?.enabled === false) continue;
      try {
        const config = row ? decryptConfig(row.config) : null;
        const target = channel.target || extractTarget(channel.type, config);
        if (!target) continue;
        const payload: DeliveryPayload = {
          title: `${SEVERITY_EMOJI[status]} ${rule.name}`,
          status,
          details: result.message,
          currentValue: result.currentValue,
          threshold: result.threshold,
          ruleName: rule.name,
          timestamp,
        };
        const send = async () => {
          try {
            return await deliverToChannel({ type: channel.type, target }, payload, config);
          } catch {
            return { ok: false, error: "Delivery failed" };
          }
        };
        let delivery = await send();
        // Retry explicit transient rejections only. A timeout may already have delivered.
        if (!delivery.ok && /\b(429|502|503|504)\b/.test(delivery.error ?? "")) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          delivery = await send();
        }
        channels.push({
          type: channel.type,
          target: "",
          ok: delivery.ok,
          ...(delivery.ok ? {} : { error: "Delivery failed" }),
        });
      } catch {
        channels.push({
          type: channel.type,
          target: "",
          ok: false,
          error: "Invalid channel configuration",
        });
      }
    }
  } catch {
    configFailed = true;
  }
  const successes = channels.filter((c) => c.ok).length;
  const delivery = configFailed
    ? "failed"
    : !channels.length
      ? "journal"
      : successes === channels.length
        ? "delivered"
        : successes
          ? "partial"
          : "failed";
  await db
    .update(alertHistory)
    .set({
      context: {
        ...context,
        delivery,
        channelResults: channels.map(({ type, ok }) => ({ type, ok })),
      },
    })
    .where(and(eq(alertHistory.id, id), eq(alertHistory.alertId, rule.id)));
  logger.info("[Alert Dispatcher] recorded", {
    alertId: rule.id,
    delivery,
    channels: channels.length,
  });
  return { alertId: rule.id, delivery, channels };
}

interface DeliveryPayload {
  title: string;
  status: "critical" | "warning" | "recovered";
  details: string;
  currentValue: number;
  threshold: number;
  ruleName: string;
  timestamp: Date;
}

async function deliverToChannel(
  channel: AlertChannel,
  payload: DeliveryPayload,
  dbConfig: Record<string, string> | null,
): Promise<{ ok: boolean; error?: string }> {
  try {
    switch (channel.type) {
      case "telegram":
        return sendTelegramAlert(
          channel.target,
          {
            chatId: channel.target,
            ...payload,
          },
          { botToken: dbConfig?.botToken },
        );

      case "discord":
        return sendDiscordAlert(channel.target, payload, dbConfig ?? undefined);

      case "email":
        return sendEmailAlert({ to: channel.target, ...payload }, dbConfig ?? undefined);

      case "slack":
        return sendSlackAlert(channel.target, payload, dbConfig ?? undefined);

      case "webhook":
        return sendWebhookAlert(channel.target, payload, dbConfig ?? undefined);

      case "pagerduty":
        return sendPagerdutyAlert(channel.target, payload, dbConfig ?? undefined);

      case "teams":
        return sendTeamsAlert(channel.target, payload, dbConfig ?? undefined);

      case "ntfy":
        return sendNtfyAlert(channel.target, payload, dbConfig ?? undefined);

      case "gotify":
        return sendGotifyAlert(channel.target, payload, dbConfig ?? undefined);

      case "pushover":
        return sendPushoverAlert(channel.target, payload, dbConfig ?? undefined);

      default:
        return {
          ok: false,
          error: `Unknown channel type: ${(channel as AlertChannel).type}`,
        };
    }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : "Unknown error";
    return { ok: false, error: `Delivery failed: ${errorMessage}` };
  }
}

function extractTarget(channel: string, config: Record<string, string> | null): string {
  if (!config) return "";
  switch (channel) {
    case "telegram":
      return config.chatId ?? "";
    case "discord":
      return config.webhookUrl ?? "";
    case "email":
      return config.to ?? "";
    case "slack":
      return config.webhookUrl ?? "";
    case "webhook":
      return config.url ?? "";
    case "pagerduty":
      return config.routingKey ?? "";
    case "teams":
      return config.webhookUrl ?? "";
    case "ntfy":
      return config.topic ?? "";
    case "gotify":
      return config.server ?? "";
    case "pushover":
      return config.userKey ?? "";
    default:
      return "";
  }
}

export async function testAlert(rule: AlertRule): Promise<DispatchResult> {
  const result: AlertEvaluationResult = {
    triggered: true,
    currentValue: 0,
    threshold: 0,
    message: "This is a test alert from HiAi Observe",
  };

  return dispatchAlert(rule, result, "test");
}
