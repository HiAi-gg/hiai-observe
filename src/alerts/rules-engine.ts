/**
 * Alert Rules Evaluation Engine
 *
 * Evaluates alert conditions against current data and determines
 * whether alerts should fire based on thresholds and time windows.
 */

import { and, count, eq, gte, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { castDbRows } from "../lib/db-types.js";
import { logger } from "../lib/logger.js";
import { getTokenUsage } from "../mastra/token-aggregator.js";
import { db } from "../store/db.js";
import { events, maintenanceWindows, traces } from "../store/schema.js";
import { HEARTBEAT_REPORTED_FAILURE } from "../store/uptime.js";
import { describeFindings, unreportedFindings } from "./agent-health.js";

// ─── Types ────────────────────────────────────────────────────────────────────

export type AlertConditionType =
  | "error_rate"
  | "uptime_down"
  | "uptime_missing"
  | "resource_threshold"
  | "trace_count"
  | "trace_error"
  | "token_usage"
  | "ai_cost"
  | "recovery"
  | "cert_expiry"
  | "agent_health";

export type ComparisonOperator = "gt" | "lt" | "eq" | "gte" | "lte";

// ─── Zod Schemas ──────────────────────────────────────────────────────────────

export const AlertConditionSchema = z.object({
  type: z.enum([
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
  ]),
  threshold: z.number(),
  duration: z.number().optional(),
  operator: z.enum(["gt", "lt", "eq", "gte", "lte"]),
  consecutiveFailures: z.number().int().min(1).max(1000).optional(),
  resource: z.enum(["cpu", "memory", "disk"]).optional(),
  model: z.string().optional(),
  host: z.string().optional(),
  port: z.number().optional(),
});

export const AlertChannelSchema = z.object({
  type: z.enum([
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
  ]),
  target: z.string(),
});

export const AlertSeveritySchema = z.enum(["critical", "warning", "info"]);

export type AlertCondition = z.infer<typeof AlertConditionSchema>;
export type AlertChannel = z.infer<typeof AlertChannelSchema>;
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;

export interface AlertRule {
  id: string;
  name: string;
  projectId: string;
  severity: AlertSeverity;
  condition: AlertCondition;
  channels: AlertChannel[];
  isActive: boolean;
  cooldownSeconds: number;
  escalationMinutes?: number;
  createdAt: Date;
}

export interface AlertEvaluationResult {
  triggered: boolean;
  currentValue: number;
  threshold: number;
  message: string;
  monitorId?: string;
  recovered?: boolean;
  /** Agent Health problems that this alert reports. */
  findingIds?: string[];
}

// ─── Comparison Helpers ────────────────────────────────────────────────────────

function compare(value: number, operator: ComparisonOperator, threshold: number): boolean {
  switch (operator) {
    case "gt":
      return value > threshold;
    case "lt":
      return value < threshold;
    case "eq":
      return value === threshold;
    case "gte":
      return value >= threshold;
    case "lte":
      return value <= threshold;
  }
}

// ─── Condition Evaluators ──────────────────────────────────────────────────────

async function evaluateErrorRate(
  condition: AlertCondition,
  projectId: string,
): Promise<AlertEvaluationResult> {
  const windowStart = new Date(Date.now() - (condition.duration ?? 300) * 1000);

  const [row] = await db
    .select({ cnt: count() })
    .from(events)
    .where(and(eq(events.projectId, projectId), gte(events.createdAt, windowStart)));

  const errorCount = row?.cnt ?? 0;
  const durationMinutes = (condition.duration ?? 300) / 60;
  const errorRate = errorCount / Math.max(durationMinutes, 1);
  const triggered = compare(errorRate, condition.operator, condition.threshold);

  return {
    triggered,
    currentValue: Math.round(errorRate * 100) / 100,
    threshold: condition.threshold,
    message: `Error rate: ${errorRate.toFixed(2)}/min (threshold: ${condition.operator} ${condition.threshold}/min)`,
  };
}

// Limit the indexed scan per monitor. The extra row distinguishes > and = from >=.
export async function uptimeResults(rule: AlertRule): Promise<AlertEvaluationResult[]> {
  const { condition, projectId } = rule;
  const threshold =
    condition.consecutiveFailures ?? (condition.threshold > 0 ? Math.ceil(condition.threshold) : 3);
  if (condition.type === "uptime_missing") {
    const rows = await db.execute(sql`
      SELECT m.id, m.name,
        CASE
          WHEN m.type = 'heartbeat' THEN
            CASE
              WHEN now() <= coalesce(m.last_heartbeat_at, m.created_at)
                + make_interval(secs => m.interval_seconds + coalesce(m.heartbeat_grace_seconds, 60))
              THEN 0
              ELSE 1 + floor(
                extract(epoch from (
                  now() - (
                    coalesce(m.last_heartbeat_at, m.created_at)
                    + make_interval(secs => m.interval_seconds + coalesce(m.heartbeat_grace_seconds, 60))
                  )
                )) / greatest(m.interval_seconds, 1)
              )::int
            END
          ELSE floor(extract(epoch from (now() - coalesce(c.checked_at,m.created_at))) / greatest(m.interval_seconds,1))::int
        END AS missed,
        (SELECT h.context->>'status' FROM alert_history h WHERE h.alert_id = ${rule.id}
          AND h.context->>'monitorId'=m.id::text ORDER BY h.triggered_at DESC LIMIT 1) AS previous
      FROM uptime_monitors m LEFT JOIN LATERAL
        (SELECT checked_at FROM uptime_checks WHERE monitor_id=m.id ORDER BY checked_at DESC LIMIT 1) c ON true
      WHERE m.active AND m.project_id=${projectId}`);
    return castDbRows<{ id: string; name: string; missed: number; previous: string | null }>(
      rows,
    ).map((row) => {
      const stale = compare(row.missed, condition.operator, threshold);
      const recovered = !stale && row.previous === "down";
      return {
        triggered: stale || recovered,
        recovered,
        monitorId: row.id,
        currentValue: row.missed,
        threshold,
        message: recovered
          ? `Checks resumed for "${row.name}"`
          : `No checks for "${row.name}" for ${row.missed} intervals`,
      };
    });
  }
  const recent = await db.execute(sql`
    SELECT m.id, m.name, m.type, c.success, c.status_code, c.error, c.checked_at,
      (SELECT h.context->>'status' FROM alert_history h
       WHERE h.alert_id = ${rule.id} AND h.context->>'monitorId' = m.id::text
       ORDER BY h.triggered_at DESC LIMIT 1) AS previous
    FROM uptime_monitors m
    CROSS JOIN LATERAL (
      SELECT success, status_code, error, checked_at, id FROM uptime_checks
      WHERE monitor_id = m.id
        AND (m.type <> 'heartbeat' OR m.last_heartbeat_at IS NULL OR checked_at >= m.last_heartbeat_at)
      ORDER BY checked_at DESC, id DESC
      LIMIT ${Math.min(1001, threshold + 1)}
    ) c
    WHERE m.project_id = ${projectId} AND m.active
    ORDER BY m.id, c.checked_at DESC, c.id DESC`);
  type Sample = {
    id: string;
    name: string;
    type: string;
    success: boolean;
    status_code: number | null;
    error: string | null;
    previous: string | null;
  };
  const groups = new Map<string, Sample[]>();
  for (const row of castDbRows<Sample>(recent)) {
    const group = groups.get(row.id) ?? [];
    group.push(row);
    groups.set(row.id, group);
  }
  const results: AlertEvaluationResult[] = [];
  for (const [monitorId, samples] of groups) {
    const first = samples[0];
    if (!first) continue;
    const good = samples.findIndex((s) => s.success);
    const failures = good < 0 ? samples.length : good;
    const recovered = first.success && first.previous === "down";
    // A job that reports its own failure is certain: do not wait for more failures.
    const reported =
      first.type === "heartbeat" &&
      !first.success &&
      first.status_code === HEARTBEAT_REPORTED_FAILURE;
    results.push({
      monitorId,
      recovered,
      triggered: recovered || reported || compare(failures, condition.operator, threshold),
      currentValue: failures,
      threshold,
      message: recovered
        ? `Monitor "${first.name}" recovered`
        : reported
          ? `"${first.name}" reported a failure: ${first.error}`
          : `Monitor "${first.name}": ${failures} consecutive failures (threshold: ${condition.operator} ${threshold})`,
    });
  }
  return results;
}

async function evaluateResourceThreshold(
  condition: AlertCondition,
  _projectId: string,
  resourceValues?: { cpu?: number; memory?: number; disk?: number },
): Promise<AlertEvaluationResult> {
  const resource = condition.resource ?? "cpu";
  const value = resourceValues?.[resource] ?? 0;
  const triggered = compare(value, condition.operator, condition.threshold);

  return {
    triggered,
    currentValue: Math.round(value * 100) / 100,
    threshold: condition.threshold,
    message: `Resource ${resource}: ${value.toFixed(1)}% (threshold: ${condition.operator} ${condition.threshold}%)`,
  };
}

async function evaluateTraceCount(
  condition: AlertCondition,
  projectId: string,
): Promise<AlertEvaluationResult> {
  const windowStart = new Date(Date.now() - (condition.duration ?? 300) * 1000);

  const [row] = await db
    .select({ cnt: count() })
    .from(traces)
    .where(
      and(
        eq(traces.projectId, projectId),
        condition.type === "trace_error" ? eq(traces.status, "error") : undefined,
        gte(traces.startTime, windowStart),
      ),
    );

  const errorCount = row?.cnt ?? 0;
  const triggered = compare(errorCount, condition.operator, condition.threshold);

  return {
    triggered,
    currentValue: errorCount,
    threshold: condition.threshold,
    message: `${condition.type === "trace_error" ? "Trace errors" : "Spans"} in window: ${errorCount} (threshold: ${condition.operator} ${condition.threshold})`,
  };
}

/** Tokens (`token_usage`) or estimated US dollars (`ai_cost`), optionally of one model. */
async function evaluateAiUsage(
  condition: AlertCondition,
  projectId: string,
): Promise<AlertEvaluationResult> {
  const windowStart = new Date(Date.now() - (condition.duration ?? 3600) * 1000);

  const usage = await getTokenUsage({ projectId, from: windowStart, groupBy: "model" });
  const matching = condition.model
    ? usage.filter((entry) => entry.groupKey === condition.model)
    : usage;
  const inDollars = condition.type === "ai_cost";
  const total = matching.reduce(
    (sum, entry) => sum + (inDollars ? entry.estimatedCostUsd : entry.totalTokens),
    0,
  );
  const triggered = compare(total, condition.operator, condition.threshold);

  return {
    triggered,
    currentValue: inDollars ? Math.round(total * 10_000) / 10_000 : total,
    threshold: condition.threshold,
    message: inDollars
      ? `AI cost in window: $${total.toFixed(2)} (threshold: ${condition.operator} $${condition.threshold}, estimated from list prices)`
      : `Token usage in window: ${total} (threshold: ${condition.operator} ${condition.threshold})`,
  };
}

async function evaluateCertExpiry(
  condition: AlertCondition,
  _projectId: string,
): Promise<AlertEvaluationResult> {
  const host = condition.host;
  if (!host) {
    return {
      triggered: false,
      currentValue: 0,
      threshold: condition.threshold,
      message: "cert_expiry condition requires 'host' field",
    };
  }

  try {
    const { checkCert } = await import("../monitoring/checks/cert-check.js");
    const certInfo = await checkCert(host, condition.port ?? 443);
    const triggered = compare(certInfo.daysRemaining, condition.operator, condition.threshold);

    return {
      triggered,
      currentValue: certInfo.daysRemaining,
      threshold: condition.threshold,
      message: `SSL cert for ${host} expires in ${certInfo.daysRemaining} days (threshold: ${condition.operator} ${condition.threshold} days, issuer: ${certInfo.issuer})`,
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : "Unknown error";
    return {
      triggered: false,
      currentValue: 0,
      threshold: condition.threshold,
      message: `Cert check failed for ${host}: ${errorMessage}`,
    };
  }
}

// ─── Maintenance Window Check ─────────────────────────────────────────────────

/**
 * Check if a project currently has an active maintenance window.
 * If monitorIds is empty on the window, it suppresses ALL alerts for the project.
 * If monitorIds is non-empty, it only suppresses alerts for those specific monitors.
 */
export async function isInMaintenanceWindow(
  projectId: string,
  monitorIds?: string[],
): Promise<boolean> {
  const now = new Date();

  const activeWindows = await db
    .select()
    .from(maintenanceWindows)
    .where(
      and(
        eq(maintenanceWindows.projectId, projectId),
        lte(maintenanceWindows.startsAt, now),
        gte(maintenanceWindows.endsAt, now),
      ),
    );

  if (activeWindows.length === 0) return false;

  // If any window has empty monitorIds, it covers all monitors
  const coversAll = activeWindows.some(
    (w) => !w.monitorIds || (w.monitorIds as string[]).length === 0,
  );
  if (coversAll) return true;

  // If specific monitors provided, check if any window covers them
  if (monitorIds && monitorIds.length > 0) {
    const suppressedIds = new Set<string>();
    for (const w of activeWindows) {
      for (const id of (w.monitorIds as string[]) ?? []) {
        suppressedIds.add(id);
      }
    }
    return monitorIds.some((id) => suppressedIds.has(id));
  }

  return false;
}

// ─── Main Evaluation ──────────────────────────────────────────────────────────

/**
 * Evaluate a single alert rule's condition against current data.
 */
export async function checkCondition(
  rule: AlertRule,
  resourceValues?: { cpu?: number; memory?: number; disk?: number },
): Promise<AlertEvaluationResult> {
  const { condition, projectId } = rule;

  switch (condition.type) {
    case "error_rate":
      return evaluateErrorRate(condition, projectId);
    case "uptime_missing":
    case "uptime_down":
      return (
        (await uptimeResults(rule)).sort(
          (a, b) => Number(b.triggered) - Number(a.triggered) || b.currentValue - a.currentValue,
        )[0] ?? {
          triggered: false,
          currentValue: 0,
          threshold: condition.consecutiveFailures ?? 3,
          message: "No active checks",
        }
      );
    case "resource_threshold":
      return evaluateResourceThreshold(condition, projectId, resourceValues);
    case "trace_count":
    case "trace_error":
      return evaluateTraceCount(condition, projectId);
    case "token_usage":
    case "ai_cost":
      return evaluateAiUsage(condition, projectId);
    case "recovery":
      // Uptime recovery is paired with the original rule and monitor.
      return {
        triggered: false,
        currentValue: 0,
        threshold: 0,
        message: "Recovery is paired with an uptime rule",
      };
    case "cert_expiry":
      return evaluateCertExpiry(condition, projectId);
    case "agent_health": {
      const findings = await unreportedFindings(rule.id, projectId);
      const { total, message } = describeFindings(findings);
      return {
        triggered: total > 0 && compare(total, condition.operator, condition.threshold),
        currentValue: total,
        threshold: condition.threshold,
        message,
        findingIds: findings.map(({ id }) => id),
      };
    }
    default:
      return {
        triggered: false,
        currentValue: 0,
        threshold: 0,
        message: `Unknown condition type: ${condition.type}`,
      };
  }
}

/**
 * Evaluate all active rules for a project.
 * Returns only the rules that triggered.
 */
export async function evaluateRules(
  projectId: string,
  resourceValues?: { cpu?: number; memory?: number; disk?: number },
): Promise<Array<{ rule: AlertRule; result: AlertEvaluationResult }>> {
  // Skip evaluation if project is in an active maintenance window
  const inMaintenance = await isInMaintenanceWindow(projectId);
  if (inMaintenance) {
    return [];
  }

  const rules = await db.query.alerts.findMany({
    where: (alerts, { and, eq }) => and(eq(alerts.projectId, projectId), eq(alerts.isActive, true)),
  });

  const triggered: Array<{
    rule: AlertRule;
    result: AlertEvaluationResult;
  }> = [];

  for (const rule of rules) {
    const severityResult = AlertSeveritySchema.safeParse(rule.severity);
    const baseSeverity: AlertSeverity = severityResult.success ? severityResult.data : "warning";

    const conditionResult = AlertConditionSchema.safeParse(rule.condition);
    if (!conditionResult.success) {
      logger.warn("[rules-engine] Invalid condition, skipping rule", {
        ruleId: rule.id,
        errors: conditionResult.error.flatten(),
      });
      continue;
    }

    const channelsResult = z.array(AlertChannelSchema).safeParse(rule.channels);
    if (!channelsResult.success) {
      logger.warn("[rules-engine] Invalid channels, skipping rule", {
        ruleId: rule.id,
        errors: channelsResult.error.flatten(),
      });
      continue;
    }

    const alertRule: AlertRule = {
      id: rule.id,
      name: rule.name,
      projectId: rule.projectId,
      severity: baseSeverity,
      condition: conditionResult.data,
      channels: channelsResult.data,
      isActive: rule.isActive,
      cooldownSeconds: rule.cooldownSeconds,
      escalationMinutes: rule.escalationMinutes ?? undefined,
      createdAt: rule.createdAt,
    };

    if (
      alertRule.condition.type === "uptime_down" ||
      alertRule.condition.type === "uptime_missing"
    ) {
      for (const result of await uptimeResults(alertRule)) {
        if (
          result.triggered &&
          result.monitorId &&
          !(await isInMaintenanceWindow(projectId, [result.monitorId]))
        ) {
          triggered.push({ rule: alertRule, result });
        }
      }
      continue;
    }

    // Inject resource values if available
    if (alertRule.condition.type === "resource_threshold" && resourceValues) {
      const resource = alertRule.condition.resource ?? "cpu";
      const value = resourceValues[resource] ?? 0;
      const result: AlertEvaluationResult = {
        triggered: compare(value, alertRule.condition.operator, alertRule.condition.threshold),
        currentValue: value,
        threshold: alertRule.condition.threshold,
        message: `Resource ${resource}: ${value}% (threshold: ${alertRule.condition.operator} ${alertRule.condition.threshold}%)`,
      };
      if (result.triggered) {
        // Auto-escalate: if currentValue > 2x threshold, bump to critical
        const effectiveSeverity: AlertSeverity =
          result.currentValue > result.threshold * 2 ? "critical" : baseSeverity;
        triggered.push({ rule: { ...alertRule, severity: effectiveSeverity }, result });
      }
      continue;
    }

    const result = await checkCondition(alertRule);
    if (result.triggered) {
      const effectiveSeverity: AlertSeverity =
        result.currentValue > result.threshold * 2 ? "critical" : baseSeverity;
      triggered.push({ rule: { ...alertRule, severity: effectiveSeverity }, result });
    }
  }

  return triggered;
}
