import { and, desc, eq, gte, ilike, inArray, lte, or, type SQL, sql } from "drizzle-orm";
import { redactLogEntry, redactLogMessage } from "../lib/log-redaction.js";
import { db } from "./db.js";
import type { NewLogEntry } from "./schema.js";
import { logs } from "./schema.js";

/** Levels arrive as `WARN`, `Warning`, `warn`, …; they are stored in one lower-case form. */
export function normalizeLogLevel(level: string | null | undefined): string | null {
  const value = level?.trim().toLowerCase();
  if (!value) return null;
  // OTLP severity ranges end in a digit: INFO2, ERROR3.
  const base = value.replace(/^(trace|debug|info|warn|error|fatal)[1-4]$/, "$1");
  if (base === "warning") return "warn";
  if (base === "err") return "error";
  if (base === "information" || base === "notice") return "info";
  if (base === "critical" || base === "emergency" || base === "alert") return "fatal";
  return base;
}

/** Rows written before 0.3.0 kept the sender's spelling. */
export function levelCondition(level: string) {
  const wanted = normalizeLogLevel(level) ?? level;
  const spellings = wanted === "warn" ? ["warn", "warning"] : [wanted];
  return inArray(
    logs.level,
    spellings.flatMap((s) => [s, s.toUpperCase(), s.charAt(0).toUpperCase() + s.slice(1)]),
  );
}

interface SearchLogsParams {
  projectId?: string;
  /** Admin unscoped: include Docker host rows (project_id IS NULL). */
  includeHostLogs?: boolean;
  container?: string;
  level?: string;
  traceId?: string;
  search?: string;
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
}

export async function insertLogs(
  entries: Array<{
    projectId?: string | null;
    containerId: string;
    containerName: string;
    stream: string;
    message: string;
    timestamp: Date;
    level?: string;
    /**
     * Optional raw payload. Stored as JSONB in `logs.raw`. Callers may omit
     * it — the schema column is nullable and we coerce undefined → null here
     * so downstream consumers can rely on `raw` always being `unknown | null`.
     */
    raw?: unknown;
    traceId?: string;
    spanId?: string;
  }>,
): Promise<void> {
  if (entries.length === 0) return;

  const rows: NewLogEntry[] = entries.map(redactLogEntry).map((e) => ({
    projectId: e.projectId ?? null,
    containerId: redactLogMessage(e.containerId),
    containerName: redactLogMessage(e.containerName),
    stream: e.stream,
    message: e.message,
    timestamp: e.timestamp,
    level: e.level ? normalizeLogLevel(redactLogMessage(e.level)) : null,
    // Coerce undefined → null so the JSONB column always receives a value.
    // The schema column is `jsonb("raw")` (nullable), and a literal `null`
    // is semantically clearer than `undefined` slipping through the ORMs
    // type check.
    raw: e.raw ?? null,
    traceId: e.traceId ?? null,
    spanId: e.spanId ?? null,
  }));

  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    await db.insert(logs).values(chunk);
  }
}

/** `container` may be an ID or a name. */
export function containerCondition(container: string) {
  return or(eq(logs.containerId, container), eq(logs.containerName, container));
}

function logScopeConditions(params: {
  projectId?: string;
  includeHostLogs?: boolean;
  traceId?: string;
}): Array<SQL | undefined> {
  const conditions: Array<SQL | undefined> = [];
  if (params.projectId) {
    conditions.push(eq(logs.projectId, params.projectId));
  } else if (!params.includeHostLogs) {
    // Tenant path must always pass projectId; this branch is a safe default.
    conditions.push(sql`false`);
  }
  if (params.traceId) conditions.push(eq(logs.traceId, params.traceId));
  return conditions;
}

function toLogRow(row: typeof logs.$inferSelect) {
  return { ...redactLogEntry(row), level: normalizeLogLevel(row.level) };
}

export async function searchLogs(params: SearchLogsParams) {
  const { container, level, search, from, to, limit = 100, offset = 0 } = params;

  const conditions = logScopeConditions(params);
  if (container) conditions.push(containerCondition(container));
  if (level) conditions.push(levelCondition(level));
  if (search) conditions.push(ilike(logs.message, `%${search.replace(/[%_]/g, "\\$&")}%`));
  if (from) conditions.push(gte(logs.timestamp, from));
  if (to) conditions.push(lte(logs.timestamp, to));

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, countResult] = await Promise.all([
    db.select().from(logs).where(where).orderBy(desc(logs.timestamp)).limit(limit).offset(offset),
    db.select({ count: sql<number>`count(*)::int` }).from(logs).where(where),
  ]);

  return { logs: rows.map(toLogRow), total: countResult[0]?.count ?? 0, limit, offset };
}

export async function getLogContainers(params?: { projectId?: string; includeHostLogs?: boolean }) {
  const conditions = [...logScopeConditions(params ?? {})];
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  return db
    .select({
      containerId: logs.containerId,
      containerName: logs.containerName,
      count: sql<number>`count(*)::int`,
      latest: sql<Date>`max(${logs.timestamp})`,
    })
    .from(logs)
    .where(where)
    .groupBy(logs.containerId, logs.containerName)
    .orderBy(desc(sql`max(${logs.timestamp})`));
}

export async function clearLogs(opts?: {
  before?: Date;
  projectId?: string;
  includeHostLogs?: boolean;
}): Promise<number> {
  const before = opts?.before;
  const conditions = [...logScopeConditions(opts ?? {})];
  if (before) conditions.push(lte(logs.timestamp, before));
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const result = await db.delete(logs).where(where).returning({ id: logs.id });
  return result.length;
}

interface SearchLogsRegexParams {
  projectId?: string;
  includeHostLogs?: boolean;
  traceId?: string;
  pattern: string;
  container?: string;
  level?: string;
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
}

export async function searchLogsRegex(params: SearchLogsRegexParams) {
  const { pattern, container, level, from, to, limit = 100, offset = 0 } = params;

  if (pattern.length > 300) {
    return { logs: [], total: 0, limit, offset };
  }
  try {
    new RegExp(pattern);
  } catch {
    return { logs: [], total: 0, limit, offset };
  }
  if (/\([^)]+\)[+*?][+*?]/.test(pattern)) {
    return { logs: [], total: 0, limit, offset };
  }

  const conditions = logScopeConditions(params);
  // Use PostgreSQL ~ operator for regex matching
  conditions.push(sql`${logs.message} ~ ${pattern}`);
  if (container) conditions.push(containerCondition(container));
  if (level) conditions.push(levelCondition(level));
  if (from) conditions.push(gte(logs.timestamp, from));
  if (to) conditions.push(lte(logs.timestamp, to));

  const where = and(...conditions);

  const [rows, countResult] = await Promise.all([
    db.select().from(logs).where(where).orderBy(desc(logs.timestamp)).limit(limit).offset(offset),
    db.select({ count: sql<number>`count(*)::int` }).from(logs).where(where),
  ]);

  return { logs: rows.map(toLogRow), total: countResult[0]?.count ?? 0, limit, offset };
}

interface SearchLogsFuzzyParams {
  projectId?: string;
  includeHostLogs?: boolean;
  traceId?: string;
  term: string;
  container?: string;
  level?: string;
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
  threshold?: number;
}

export async function searchLogsFuzzy(params: SearchLogsFuzzyParams) {
  const { term, container, level, from, to, limit = 100, offset = 0, threshold = 0.1 } = params;

  const conditions = logScopeConditions(params);
  // Use pg_trgm similarity() for fuzzy matching — requires CREATE EXTENSION IF NOT EXISTS pg_trgm
  conditions.push(sql`similarity(${logs.message}, ${term}) > ${threshold}`);
  if (container) conditions.push(containerCondition(container));
  if (level) conditions.push(levelCondition(level));
  if (from) conditions.push(gte(logs.timestamp, from));
  if (to) conditions.push(lte(logs.timestamp, to));

  const where = and(...conditions);

  const [rows, countResult] = await Promise.all([
    db
      .select()
      .from(logs)
      .where(where)
      .orderBy(sql`similarity(${logs.message}, ${term}) desc`)
      .limit(limit)
      .offset(offset),
    db.select({ count: sql<number>`count(*)::int` }).from(logs).where(where),
  ]);

  return { logs: rows.map(toLogRow), total: countResult[0]?.count ?? 0, limit, offset };
}

interface LogVolumeParams {
  projectId?: string;
  includeHostLogs?: boolean;
  interval?: string;
  containerId?: string;
  from?: Date;
  to?: Date;
}

export async function getLogVolume(params: LogVolumeParams) {
  const { interval = "1h", containerId, from, to } = params;

  // Map shorthand to PostgreSQL interval for date_trunc
  const truncUnit: Record<string, string> = {
    "5m": "minute",
    "15m": "minute",
    "30m": "minute",
    "1h": "hour",
    "6h": "hour",
    "12h": "hour",
    "1d": "day",
  };
  const unit = truncUnit[interval] ?? "hour";

  const conditions = logScopeConditions(params);
  const effectiveFrom = from ?? new Date(Date.now() - 24 * 60 * 60 * 1000);
  const effectiveTo = to ?? new Date();
  conditions.push(gte(logs.timestamp, effectiveFrom));
  conditions.push(lte(logs.timestamp, effectiveTo));
  if (containerId) conditions.push(containerCondition(containerId));

  const where = and(...conditions);

  // Use raw SQL for date_trunc with the validated unit
  const truncExpr = sql.raw(`date_trunc('${unit}', "timestamp")`);

  const rows = await db
    .select({
      bucket: sql<string>`to_char(${truncExpr}, 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
      count: sql<number>`count(*)::int`,
    })
    .from(logs)
    .where(where)
    .groupBy(truncExpr)
    .orderBy(truncExpr);

  return rows.map((r) => ({ time: r.bucket, count: r.count }));
}
