/**
 * Alerts about new Agent Health errors.
 *
 * A problem is reported once per opening: a scan that repeats it sends nothing, a
 * confirmed fix closes the event, and a problem that comes back is reported again.
 */
import { and, arrayContains, eq, gt, inArray, isNull, not, sql } from "drizzle-orm";
import { ALERT_SEVERITIES } from "../store/agent-health.js";
import { db } from "../store/db.js";
import {
  agentHealthEnvironments,
  agentHealthFindings,
  agentHealthSeries,
  alertHistory,
  alerts,
} from "../store/schema.js";

export interface FreshFinding {
  id: string;
  fingerprint: string;
  code: string;
  environment: string;
}

/** Open errors that appeared after the baseline and that the rule has not reported. */
export async function unreportedFindings(
  ruleId: string,
  projectId: string,
): Promise<FreshFinding[]> {
  return db
    .select({
      id: agentHealthFindings.id,
      fingerprint: agentHealthFindings.fingerprint,
      code: agentHealthFindings.code,
      environment: agentHealthEnvironments.name,
    })
    .from(agentHealthFindings)
    .innerJoin(agentHealthSeries, eq(agentHealthSeries.id, agentHealthFindings.seriesId))
    .innerJoin(
      agentHealthEnvironments,
      eq(agentHealthEnvironments.id, agentHealthSeries.environmentId),
    )
    .where(
      and(
        eq(agentHealthEnvironments.projectId, projectId),
        eq(agentHealthFindings.baseline, false),
        isNull(agentHealthFindings.resolvedAt),
        inArray(agentHealthFindings.severity, [...ALERT_SEVERITIES]),
        not(arrayContains(agentHealthFindings.alertedBy, [ruleId])),
      ),
    )
    .orderBy(agentHealthEnvironments.name, agentHealthFindings.code);
}

export function describeFindings(findings: FreshFinding[]): { total: number; message: string } {
  // The same problem can be open in two scans that cover different areas.
  const unique = [...new Map(findings.map((f) => [f.fingerprint, f])).values()];
  const places = Map.groupBy(unique, (f) => f.environment);
  const parts = [...places].slice(0, 5).map(([environment, list]) => {
    const codes = [...new Set(list.map((f) => f.code))];
    const more = codes.length > 5 ? ` and ${codes.length - 5} more` : "";
    return `${environment} (${codes.slice(0, 5).join(", ")}${more})`;
  });
  if (places.size > 5) parts.push(`${places.size - 5} more environments`);
  const noun = unique.length === 1 ? "error" : "errors";
  return {
    total: unique.length,
    message: `${unique.length} new ${noun} in the agent setup: ${parts.join("; ")}`,
  };
}

export async function markReported(ruleId: string, findingIds: string[]): Promise<void> {
  await db
    .update(agentHealthFindings)
    .set({ alertedBy: sql`array_append(${agentHealthFindings.alertedBy}, ${ruleId}::uuid)` })
    .where(
      and(
        inArray(agentHealthFindings.id, findingIds),
        not(arrayContains(agentHealthFindings.alertedBy, [ruleId])),
      ),
    );
}

/** Close events whose problems are all fixed, or were fixed and opened again later. */
export async function closeFixedEvents(projectId: string): Promise<void> {
  const events = await db
    .select({
      id: alertHistory.id,
      triggeredAt: alertHistory.triggeredAt,
      context: alertHistory.context,
    })
    .from(alertHistory)
    .innerJoin(alerts, eq(alerts.id, alertHistory.alertId))
    .where(
      and(
        eq(alerts.projectId, projectId),
        isNull(alertHistory.resolvedAt),
        gt(sql`jsonb_array_length(coalesce(${alertHistory.context}->'findingIds', '[]'))`, 0),
      ),
    );
  if (events.length === 0) return;

  const idsOf = (event: (typeof events)[number]) => event.context?.findingIds as string[];
  const open = await db
    .select({ id: agentHealthFindings.id, openedAt: agentHealthFindings.openedAt })
    .from(agentHealthFindings)
    .where(
      and(
        inArray(agentHealthFindings.id, [...new Set(events.flatMap(idsOf))]),
        isNull(agentHealthFindings.resolvedAt),
      ),
    );
  const openedAt = new Map(open.map((finding) => [finding.id, finding.openedAt]));
  const fixed = events.filter((event) =>
    idsOf(event).every((id) => {
      const opened = openedAt.get(id);
      return !opened || opened > event.triggeredAt;
    }),
  );
  if (fixed.length === 0) return;
  await db
    .update(alertHistory)
    .set({ resolvedAt: new Date() })
    .where(
      inArray(
        alertHistory.id,
        fixed.map((event) => event.id),
      ),
    );
}
