/**
 * Traces data access layer.
 */

import { and, asc, count, desc, eq, gte, inArray, lte, type SQL, sql } from "drizzle-orm";
import { db } from "./db.js";
import { events, issues, traces } from "./schema.js";

// ── Types ───────────────────────────────────────────────────────────────

export interface TraceFilter {
  projectId?: string;
  traceId?: string;
  workflowName?: string;
  agentName?: string;
  status?: string;
  from?: Date;
  to?: Date;
  limit: number;
  offset: number;
}

export interface TraceListResult {
  data: Array<{
    id: string;
    traceId: string;
    spanId: string;
    name: string;
    kind: string;
    status: string | null;
    durationMs: number | null;
    attributes: Record<string, unknown> | null;
    createdAt: Date;
  }>;
  total: number;
  limit: number;
  offset: number;
}

// ── Insert ──────────────────────────────────────────────────────────────

export async function insertTraces(
  rows: Array<{
    projectId: string;
    traceId: string;
    spanId: string;
    parentSpanId: string | null;
    name: string;
    kind: string;
    startTimeUnixNano: string;
    endTimeUnixNano: string;
    attributes: Record<string, string>;
    status: string | null;
    statusMessage: string | null;
    events: Array<{ timeUnixNano: string; name: string; attributes: Record<string, string> }>;
  }>,
): Promise<void> {
  if (rows.length === 0) return;

  const chunkSize = 500;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    await db.insert(traces).values(
      chunk.map((r) => {
        const startMs = nsToMs(r.startTimeUnixNano);
        const endMs = nsToMs(r.endTimeUnixNano);
        return {
          projectId: r.projectId,
          traceId: r.traceId,
          spanId: r.spanId,
          parentSpanId: r.parentSpanId,
          name: r.name,
          kind: r.kind,
          startTime: new Date(startMs),
          endTime: new Date(endMs),
          durationMs: endMs - startMs,
          status: r.status ?? "unset",
          attributes: {
            ...r.attributes,
            statusMessage: r.statusMessage ?? undefined,
            events: r.events.length > 0 ? r.events : undefined,
          },
        };
      }),
    );
  }
}

// ── Query ───────────────────────────────────────────────────────────────

export async function getTraces(filter: TraceFilter): Promise<TraceListResult> {
  const conditions = [];

  // Missing projectId is instance-wide (admin unscoped). Callers must pass
  // the authenticated project for tenant keys.
  if (filter.projectId) {
    conditions.push(eq(traces.projectId, filter.projectId));
  }
  if (filter.traceId) {
    conditions.push(eq(traces.traceId, filter.traceId));
  }
  if (filter.workflowName) {
    conditions.push(sql`attributes->>'mastra.workflow' = ${filter.workflowName}`);
  }
  if (filter.agentName) {
    conditions.push(sql`attributes->>'mastra.agent' = ${filter.agentName}`);
  }
  if (filter.status) {
    conditions.push(eq(traces.status, filter.status));
  }
  if (filter.from) {
    conditions.push(gte(traces.createdAt, filter.from));
  }
  if (filter.to) {
    conditions.push(lte(traces.createdAt, filter.to));
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [countResult] = await db.select({ total: count() }).from(traces).where(where);

  const rows = await db
    .select()
    .from(traces)
    .where(where)
    .orderBy(desc(traces.createdAt))
    .limit(filter.limit)
    .offset(filter.offset);

  return {
    data: rows.map((r) => ({
      id: r.id,
      traceId: r.traceId,
      spanId: r.spanId,
      name: r.name,
      kind: r.kind ?? "INTERNAL",
      status: r.status,
      durationMs: r.durationMs,
      attributes: r.attributes,
      createdAt: r.createdAt,
    })),
    total: countResult?.total ?? 0,
    limit: filter.limit,
    offset: filter.offset,
  };
}

/** Count spans for the dedicated metadata lookup without loading span content. */
export async function countTraceSpans(projectId: string, traceId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(traces)
    .where(and(eq(traces.projectId, projectId), eq(traces.traceId, traceId)));
  return row?.total ?? 0;
}

// ── Trace detail ────────────────────────────────────────────────────────

export async function getTraceDetail(traceId: string, projectId?: string) {
  const projectCondition = projectId ? eq(traces.projectId, projectId) : undefined;
  const readSpans = (idCondition: SQL) =>
    db
      .select()
      .from(traces)
      .where(and(idCondition, projectCondition))
      .orderBy(asc(traces.startTime));
  let rows = await readSpans(eq(traces.traceId, traceId));

  // Legacy OTLP JSON spans can use any case. Keep the direct index lookup for
  // canonical IDs and restrict compatibility search to one resolved project.
  if (!rows.length && projectId && /^[a-f0-9]{32}$/i.test(traceId)) {
    rows = await readSpans(sql`lower(${traces.traceId}) = ${traceId.toLowerCase()}`);
  }

  const rootScope = rows[0]?.projectId;
  if (!rootScope || rows.some((row) => row.projectId !== rootScope)) return null;

  // Errors reported from inside this trace.
  const relatedIssues = await db
    .selectDistinct({
      id: issues.id,
      title: issues.title,
      type: issues.type,
      status: issues.status,
    })
    .from(events)
    .innerJoin(issues, eq(events.issueId, issues.id))
    .where(and(eq(events.projectId, rootScope), eq(events.traceId, traceId.toLowerCase())))
    .limit(20);

  return { traceId, spans: rows, issues: relatedIssues };
}

/** Say for each event whether its trace was sampled and is still stored. */
export async function markStoredTraces<T extends { projectId: string; traceId: string | null }>(
  rows: T[],
): Promise<Array<T & { traceStored: boolean }>> {
  const ids = [...new Set(rows.flatMap((row) => (row.traceId ? [row.traceId] : [])))];
  const found =
    ids.length === 0
      ? []
      : await db
          .selectDistinct({ projectId: traces.projectId, traceId: traces.traceId })
          .from(traces)
          .where(inArray(traces.traceId, ids));
  const stored = new Set(found.map((row) => `${row.projectId}:${row.traceId}`));
  return rows.map((row) => ({
    ...row,
    traceStored: stored.has(`${row.projectId}:${row.traceId}`),
  }));
}

// ── Workflow runs ───────────────────────────────────────────────────────

export async function getWorkflowRuns(filter: {
  projectId?: string;
  workflowName?: string;
  status?: string;
  limit: number;
  offset: number;
}) {
  const conditions = [sql`attributes->>'mastra.workflow' IS NOT NULL`];

  if (filter.projectId) {
    conditions.push(eq(traces.projectId, filter.projectId));
  }
  if (filter.workflowName) {
    conditions.push(sql`attributes->>'mastra.workflow' = ${filter.workflowName}`);
  }
  if (filter.status) {
    conditions.push(eq(traces.status, filter.status));
  }

  const where = and(...conditions);

  const [countResult] = await db.select({ total: count() }).from(traces).where(where);

  const rows = await db
    .select()
    .from(traces)
    .where(where)
    .orderBy(desc(traces.createdAt))
    .limit(filter.limit)
    .offset(filter.offset);

  return {
    data: rows,
    total: countResult?.total ?? 0,
    limit: filter.limit,
    offset: filter.offset,
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────

function nsToMs(ns: string): number {
  try {
    return Number(BigInt(ns) / 1_000_000n);
  } catch {
    return 0;
  }
}
