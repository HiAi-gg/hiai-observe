/**
 * Agent Health storage: saves summaries of `hiai-observe doctor` and keeps the
 * state of every problem, so that a scan can say what is new, back or fixed.
 */
import { createHash } from "node:crypto";
import { and, count, desc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import type {
  AgentHealthChanges,
  AgentHealthCounts,
  AgentHealthEnvironment,
  AgentHealthScan,
  AgentHealthScanDetail,
} from "../../packages/hiai-observe/src/client.js";
import type { Upload, UploadFinding } from "../../packages/hiai-observe/src/doctor/contract.js";
import type { Reason } from "../../packages/hiai-observe/src/doctor/types.js";
import { db } from "./db.js";
import {
  type AgentHealthChangedFindings,
  agentHealthEnvironments,
  agentHealthFindings,
  agentHealthScans,
  agentHealthSeries,
  alerts,
  projects,
} from "./schema.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Series = typeof agentHealthSeries.$inferSelect;

/** Problems at these levels can raise an alert. */
export const ALERT_SEVERITIES = ["critical", "error"] as const;

const AREAS = ["mcp", "plugin", "skill"] as const;
/** Gaps that belong to the source or to the request, not to a failed check. */
const EXPECTED = new Set<Reason | "not-requested">([
  "native-format",
  "client-managed",
  "not-requested",
]);

/** The server decides this itself, so a scanner cannot close problems by mistake. */
export const isCompleteCoverage = (coverage: Upload["coverage"]): boolean =>
  coverage.every(
    ({ result, reason }) =>
      result === "checked" || result === "absent" || (reason !== undefined && EXPECTED.has(reason)),
  );

export const requestedAreas = (coverage: Upload["coverage"]): string =>
  AREAS.filter(
    (area) => !coverage.some((c) => c.component === area && c.reason === "not-requested"),
  ).join("+");

/** The same content gives the same hash, whatever the order of keys and entries. */
export function contentHash(summary: Upload): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(canonical).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    }
    if (typeof value !== "object" || value === null) return value;
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    return Object.fromEntries(
      entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]),
    );
  };
  return createHash("sha256")
    .update(JSON.stringify(canonical(summary)))
    .digest("hex");
}

export type StoreResult =
  { status: "created" | "duplicate"; id: string } | { status: "conflict" | "no-project" };

export async function storeScan(projectId: string, summary: Upload): Promise<StoreResult> {
  const hash = contentHash(summary);
  return db.transaction(async (tx) => {
    // Uploads of a project run one after another, so two of them cannot both be the first.
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for("no key update");
    if (!project) return { status: "no-project" };

    const [known] = await tx
      .select({ id: agentHealthScans.id, contentHash: agentHealthScans.contentHash })
      .from(agentHealthScans)
      .where(
        and(eq(agentHealthScans.projectId, projectId), eq(agentHealthScans.scanId, summary.scanId)),
      );
    if (known) {
      return known.contentHash === hash
        ? { status: "duplicate", id: known.id }
        : { status: "conflict" };
    }

    const environmentId = await findEnvironment(tx, projectId, summary.environment);
    const series = await findSeries(tx, environmentId, summary);
    const complete = isCompleteCoverage(summary.coverage);
    const id = crypto.randomUUID();
    const { changes, changedFindings } = await compare(tx, series, id, summary, complete);
    await tx.insert(agentHealthScans).values({
      id,
      projectId,
      environmentId,
      seriesId: series.id,
      scanId: summary.scanId,
      contentHash: hash,
      scannedAt: new Date(summary.scannedAt),
      scannerVersion: summary.scannerVersion,
      complete,
      ...summary.summary,
      coverage: summary.coverage,
      findings: summary.findings,
      changes,
      changedFindings,
    });
    return { status: "created", id };
  });
}

async function findEnvironment(tx: Tx, projectId: string, name: string): Promise<string> {
  const ofProject = eq(agentHealthEnvironments.projectId, projectId);
  const environments = await tx
    .select({ id: agentHealthEnvironments.id, name: agentHealthEnvironments.name })
    .from(agentHealthEnvironments)
    .where(ofProject);
  const known = environments.find((environment) => environment.name === name);
  if (known) return known.id;

  const id = crypto.randomUUID();
  await tx.insert(agentHealthEnvironments).values({ id, projectId, name });
  if (environments.length === 0) await addAlertRule(tx, projectId);
  return id;
}

/** One rule per project, switched off until someone wants it. */
async function addAlertRule(tx: Tx, projectId: string): Promise<void> {
  const rules = await tx
    .select({ condition: alerts.condition })
    .from(alerts)
    .where(eq(alerts.projectId, projectId));
  if (rules.some(({ condition }) => condition?.type === "agent_health")) return;
  await tx.insert(alerts).values({
    projectId,
    name: "New Agent Health errors",
    severity: "warning",
    condition: { type: "agent_health", operator: "gte", threshold: 1 },
    channels: [],
    isActive: false,
  });
}

async function findSeries(tx: Tx, environmentId: string, summary: Upload): Promise<Series> {
  const key = { environmentId, scopeId: summary.scopeId, areas: requestedAreas(summary.coverage) };
  const [known] = await tx
    .select()
    .from(agentHealthSeries)
    .where(
      and(
        eq(agentHealthSeries.environmentId, environmentId),
        eq(agentHealthSeries.scopeId, key.scopeId),
        eq(agentHealthSeries.areas, key.areas),
      ),
    );
  if (known) return known;
  const [created] = await tx.insert(agentHealthSeries).values(key).returning();
  if (!created) throw new Error("Series was not created");
  return created;
}

/** Updates the state of the series, unless the scan is late or has no baseline. */
async function compare(
  tx: Tx,
  series: Series,
  id: string,
  { scannedAt: isoTime, findings }: Upload,
  complete: boolean,
): Promise<{ changes: AgentHealthChanges; changedFindings: AgentHealthChangedFindings }> {
  const scannedAt = new Date(isoTime);
  const now = new Date();
  const changedFindings: AgentHealthChangedFindings = { new: [], reopened: [], resolved: [] };
  const comparedTo =
    series.lastScanId && series.lastScannedAt
      ? { id: series.lastScanId, scannedAt: series.lastScannedAt.toISOString() }
      : null;
  const result = (status: AgentHealthChanges["status"], unverified = 0) => ({
    changes: {
      status,
      comparedTo: status === "compared" || status === "partial" ? comparedTo : null,
      new: changedFindings.new.length,
      reopened: changedFindings.reopened.length,
      resolved: changedFindings.resolved.length,
      unverified,
    },
    changedFindings,
  });

  if (series.lastScannedAt && scannedAt <= series.lastScannedAt) return result("late");
  if (!series.baselineAt && !complete) return result("no-baseline");

  const add = async (list: UploadFinding[], baseline: boolean) => {
    if (list.length === 0) return;
    await tx
      .insert(agentHealthFindings)
      .values(list.map((f) => ({ ...f, seriesId: series.id, baseline, openedAt: now })));
  };
  const moveOn = (values: Partial<Series> = {}) =>
    tx
      .update(agentHealthSeries)
      .set({ ...values, lastScanId: id, lastScannedAt: scannedAt })
      .where(eq(agentHealthSeries.id, series.id));

  if (!series.baselineAt) {
    await add(findings, true);
    await moveOn({ baselineAt: scannedAt });
    return result("baseline");
  }

  const states = await tx
    .select()
    .from(agentHealthFindings)
    .where(eq(agentHealthFindings.seriesId, series.id));
  const known = new Map(states.map((state) => [state.fingerprint, state]));
  const fresh: UploadFinding[] = [];
  for (const finding of findings) {
    const state = known.get(finding.fingerprint);
    if (!state) {
      fresh.push(finding);
      changedFindings.new.push(finding.fingerprint);
      continue;
    }
    const { severity } = finding;
    if (state.resolvedAt) {
      changedFindings.reopened.push(finding.fingerprint);
      await tx
        .update(agentHealthFindings)
        .set({ severity, baseline: false, openedAt: now, resolvedAt: null, alertedBy: [] })
        .where(eq(agentHealthFindings.id, state.id));
    } else if (state.severity !== severity) {
      await tx
        .update(agentHealthFindings)
        .set({ severity })
        .where(eq(agentHealthFindings.id, state.id));
    }
  }
  await add(fresh, false);

  const seen = new Set(findings.map((finding) => finding.fingerprint));
  const missing = states.filter((state) => !state.resolvedAt && !seen.has(state.fingerprint));
  if (complete && missing.length > 0) {
    await tx
      .update(agentHealthFindings)
      .set({ resolvedAt: now })
      .where(
        inArray(
          agentHealthFindings.id,
          missing.map((state) => state.id),
        ),
      );
    changedFindings.resolved = missing.map(
      ({ code, severity, client, component, fingerprint }) => ({
        code,
        severity,
        client,
        component,
        fingerprint,
      }),
    );
  }
  await moveOn();
  return complete ? result("compared") : result("partial", missing.length);
}

const scanFields = {
  id: agentHealthScans.id,
  projectId: agentHealthScans.projectId,
  environmentId: agentHealthScans.environmentId,
  scanId: agentHealthScans.scanId,
  scopeId: agentHealthSeries.scopeId,
  scannedAt: agentHealthScans.scannedAt,
  receivedAt: agentHealthScans.receivedAt,
  scannerVersion: agentHealthScans.scannerVersion,
  complete: agentHealthScans.complete,
  checked: agentHealthScans.checked,
  critical: agentHealthScans.critical,
  errors: agentHealthScans.errors,
  warnings: agentHealthScans.warnings,
  info: agentHealthScans.info,
  coverage: agentHealthScans.coverage,
  changes: agentHealthScans.changes,
};

const toScan = <T extends { scannedAt: Date; receivedAt: Date }>(row: T) => ({
  ...row,
  scannedAt: row.scannedAt.toISOString(),
  receivedAt: row.receivedAt.toISOString(),
});

export async function listEnvironments(
  projectId: string | undefined,
  limit: number,
  offset: number,
): Promise<{ data: AgentHealthEnvironment[]; total: number }> {
  const where = projectId ? eq(agentHealthEnvironments.projectId, projectId) : undefined;
  const [environments, [all]] = await Promise.all([
    db
      .select()
      .from(agentHealthEnvironments)
      .where(where)
      .orderBy(agentHealthEnvironments.name, agentHealthEnvironments.id)
      .limit(limit)
      .offset(offset),
    db.select({ total: count() }).from(agentHealthEnvironments).where(where),
  ]);
  const total = all?.total ?? 0;
  if (environments.length === 0) return { data: [], total };

  const ids = environments.map(({ id }) => id);
  const latest = await db
    .selectDistinctOn([agentHealthScans.environmentId], {
      ...scanFields,
      seriesId: agentHealthScans.seriesId,
      baselineAt: agentHealthSeries.baselineAt,
    })
    .from(agentHealthScans)
    .innerJoin(agentHealthSeries, eq(agentHealthSeries.id, agentHealthScans.seriesId))
    .where(inArray(agentHealthScans.environmentId, ids))
    .orderBy(
      agentHealthScans.environmentId,
      desc(agentHealthScans.scannedAt),
      desc(agentHealthScans.receivedAt),
    );
  const open = await countOpen(latest.map(({ seriesId }) => seriesId));

  return {
    total,
    data: environments.map(({ createdAt, ...environment }) => {
      const row = latest.find(({ environmentId }) => environmentId === environment.id);
      if (!row)
        return { ...environment, createdAt: createdAt.toISOString(), latest: null, open: null };
      const { seriesId, baselineAt, ...scan } = row;
      return {
        ...environment,
        createdAt: createdAt.toISOString(),
        latest: toScan(scan),
        open: baselineAt ? (open.get(seriesId) ?? NONE) : null,
      };
    }),
  };
}

const NONE: AgentHealthCounts = { critical: 0, errors: 0, warnings: 0, info: 0 };
const COUNTER = {
  critical: "critical",
  error: "errors",
  warning: "warnings",
  info: "info",
} as const;

async function countOpen(seriesIds: string[]): Promise<Map<string, AgentHealthCounts>> {
  const result = new Map<string, AgentHealthCounts>();
  if (seriesIds.length === 0) return result;
  const rows = await db
    .select({
      seriesId: agentHealthFindings.seriesId,
      severity: agentHealthFindings.severity,
      total: count(),
    })
    .from(agentHealthFindings)
    .where(
      and(inArray(agentHealthFindings.seriesId, seriesIds), isNull(agentHealthFindings.resolvedAt)),
    )
    .groupBy(agentHealthFindings.seriesId, agentHealthFindings.severity);
  for (const { seriesId, severity, total } of rows) {
    result.set(seriesId, { ...(result.get(seriesId) ?? NONE), [COUNTER[severity]]: total });
  }
  return result;
}

/** The project that owns an environment, or undefined if there is no such environment. */
export async function environmentProject(id: string): Promise<string | undefined> {
  const [row] = await db
    .select({ projectId: agentHealthEnvironments.projectId })
    .from(agentHealthEnvironments)
    .where(eq(agentHealthEnvironments.id, id));
  return row?.projectId;
}

export async function listScans(
  environmentId: string,
  { from, to, limit, offset }: { from?: Date; to?: Date; limit: number; offset: number },
): Promise<{ data: AgentHealthScan[]; total: number }> {
  const where = and(
    eq(agentHealthScans.environmentId, environmentId),
    from && gte(agentHealthScans.scannedAt, from),
    to && lte(agentHealthScans.scannedAt, to),
  );
  const [rows, [all]] = await Promise.all([
    db
      .select(scanFields)
      .from(agentHealthScans)
      .innerJoin(agentHealthSeries, eq(agentHealthSeries.id, agentHealthScans.seriesId))
      .where(where)
      .orderBy(desc(agentHealthScans.scannedAt), desc(agentHealthScans.receivedAt))
      .limit(limit)
      .offset(offset),
    db.select({ total: count() }).from(agentHealthScans).where(where),
  ]);
  return { data: rows.map(toScan), total: all?.total ?? 0 };
}

export async function getScan(id: string): Promise<AgentHealthScanDetail | undefined> {
  const [row] = await db
    .select({
      ...scanFields,
      environment: agentHealthEnvironments.name,
      findings: agentHealthScans.findings,
      changedFindings: agentHealthScans.changedFindings,
    })
    .from(agentHealthScans)
    .innerJoin(agentHealthSeries, eq(agentHealthSeries.id, agentHealthScans.seriesId))
    .innerJoin(
      agentHealthEnvironments,
      eq(agentHealthEnvironments.id, agentHealthScans.environmentId),
    )
    .where(eq(agentHealthScans.id, id));
  if (!row) return undefined;
  const { findings, changedFindings, ...scan } = row;
  const added = new Set(changedFindings.new);
  const back = new Set(changedFindings.reopened);
  return {
    ...toScan(scan),
    findings: findings.map((finding) => ({
      ...finding,
      change: added.has(finding.fingerprint)
        ? "new"
        : back.has(finding.fingerprint)
          ? "reopened"
          : null,
    })),
    resolvedFindings: changedFindings.resolved,
  };
}
