import { eq } from "drizzle-orm";
import { Elysia, t } from "elysia";
import { requireAdminKey } from "../lib/admin-auth.js";
import { config } from "../lib/config.js";
import { logger } from "../lib/logger.js";
import { client, db } from "../store/db.js";
import { retentionConfig } from "../store/schema.js";
import { recordWorkerFailure, recordWorkerRun } from "./health.js";

const DEFAULT_RETENTION_DAYS = config.RETENTION_DAYS;
const BATCH_SIZE = 5000;

const DAY_MS = 86_400_000;
const RETRY_MS = 15 * 60_000;
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;

const TABLE_DEFS: Array<{ tableName: string; timeColumn: string }> = [
  { tableName: "events", timeColumn: "created_at" },
  { tableName: "traces", timeColumn: "start_time" },
  { tableName: "logs", timeColumn: "timestamp" },
  { tableName: "container_stats", timeColumn: "collected_at" },
  { tableName: "host_stats", timeColumn: "collected_at" },
  { tableName: "uptime_checks", timeColumn: "checked_at" },
  { tableName: "alert_history", timeColumn: "triggered_at" },
  { tableName: "agent_health_scans", timeColumn: "scanned_at" },
  // Only fixed problems have this time. Open ones and the baseline are kept.
  { tableName: "agent_health_findings", timeColumn: "resolved_at" },
];

export interface CleanupResult {
  ok: boolean;
  message: string;
  totalDeleted: number;
  failedTables: string[];
  busy?: boolean;
}

// Hold a session lock across separately committed, paced batches. Keep the
// checkpoint dirty until every table succeeds, including after a crash.
async function cleanupOldData(manual: boolean): Promise<CleanupResult> {
  const result: CleanupResult = {
    ok: true,
    message: "Cleanup complete",
    totalDeleted: 0,
    failedTables: [],
  };
  const busy = { ...result, ok: false, message: "Cleanup already running", busy: true };
  if (running) return busy;
  running = true;
  try {
    const floor =
      config.RETENTION_PRESERVE_BEFORE === undefined
        ? "-infinity"
        : new Date(config.RETENTION_PRESERVE_BEFORE).toISOString();
    const sql = await client.reserve();
    let locked = false;
    try {
      const [lock] = await sql<{ acquired: boolean }[]>`
        SELECT pg_try_advisory_lock(hashtextextended(current_schema() || ':observe-retention', 0)) AS acquired`;
      if (!lock?.acquired) return busy;
      locked = true;
      if (!manual) {
        const [recent] = await sql<{ last_success_at: Date | string }[]>`
          SELECT last_success_at FROM retention_worker
          WHERE NOT needs_retry AND last_success_at > now() - interval '24 hours'`;
        if (recent) {
          recordWorkerRun("retention", new Date(recent.last_success_at).getTime());
          return { ...result, message: "Cleanup not due" };
        }
      }
      await sql`INSERT INTO retention_worker (needs_retry) VALUES (true)
        ON CONFLICT (singleton) DO UPDATE SET needs_retry = true`;
      const policies = await sql<{ table_name: string; retention_days: number }[]>`
        SELECT table_name, retention_days FROM retention_config`;
      const daysByTable = new Map(policies.map((p) => [p.table_name, p.retention_days]));
      const now = Date.now();
      for (const { tableName, timeColumn } of TABLE_DEFS) {
        try {
          const days = daysByTable.get(tableName) ?? DEFAULT_RETENTION_DAYS;
          if (!Number.isSafeInteger(days) || days < 1) throw new Error("Invalid retention period");
          const cutoff = new Date(now - days * DAY_MS).toISOString();
          if (floor !== "-infinity" && floor >= cutoff) continue;
          for (;;) {
            const batch = await sql`
              DELETE FROM ${sql(tableName)} WHERE id IN (
                SELECT id FROM ${sql(tableName)}
                WHERE ${sql(timeColumn)} >= ${floor} AND ${sql(timeColumn)} < ${cutoff}
                ORDER BY ${sql(timeColumn)} LIMIT ${BATCH_SIZE} FOR UPDATE
              )`;
            // DELETE without RETURNING has no result rows, even for a full batch.
            if (batch.count === null) throw new Error("Missing affected row count");
            result.totalDeleted += batch.count;
            if (batch.count < BATCH_SIZE) break;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        } catch (error) {
          result.failedTables.push(tableName);
          logger.error(`Retention cleanup failed: ${tableName}`, { error: String(error) });
        }
      }
      if (result.failedTables.length > 0) {
        recordWorkerFailure("retention");
        return { ...result, ok: false, message: "Cleanup incomplete" };
      }
      await sql`UPDATE retention_worker SET last_success_at = now(), needs_retry = false`;
      recordWorkerRun("retention");
      logger.info("Retention cleanup complete", { totalDeleted: result.totalDeleted });
      return result;
    } finally {
      try {
        if (locked)
          await sql`SELECT pg_advisory_unlock(hashtextextended(current_schema() || ':observe-retention', 0))`;
      } finally {
        sql.release();
      }
    }
  } catch (error) {
    recordWorkerFailure("retention");
    logger.error("Retention cycle failed", { error: String(error) });
    return { ...result, ok: false, message: "Cleanup failed" };
  } finally {
    running = false;
  }
}

export function startRetentionWorker(): void {
  if (timer) return;
  const check = async () => {
    const current = timer;
    await cleanupOldData(false);
    if (current === timer) timer = setTimeout(check, RETRY_MS);
  };
  timer = setTimeout(check, 10_000);
}

export function stopRetentionWorker(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

export const adminRoutes = new Elysia({ prefix: "/api/admin" })
  .post("/cleanup", async ({ headers, set }) => {
    const check = requireAdminKey(headers as Record<string, string | undefined>);
    if (!check.ok) {
      set.status = check.status;
      return { error: check.error };
    }
    const result = await cleanupOldData(true);
    if (result.busy) set.status = 409;
    else if (!result.ok) set.status = 500;
    return result;
  })
  .get("/retention", async ({ headers, set }) => {
    const check = requireAdminKey(headers as Record<string, string | undefined>);
    if (!check.ok) {
      set.status = check.status;
      return { error: check.error };
    }
    const configs = await db.select().from(retentionConfig);
    const configMap = new Map(configs.map((c) => [c.tableName, c.retentionDays]));
    return {
      defaultDays: DEFAULT_RETENTION_DAYS,
      preserveBefore: config.RETENTION_PRESERVE_BEFORE ?? null,
      tables: TABLE_DEFS.map((t) => ({
        tableName: t.tableName,
        retentionDays: configMap.get(t.tableName) ?? DEFAULT_RETENTION_DAYS,
      })),
    };
  })
  .put(
    "/retention/:table",
    async ({ params, body, headers, set }) => {
      const check = requireAdminKey(headers as Record<string, string | undefined>);
      if (!check.ok) {
        set.status = check.status;
        return { error: check.error };
      }
      const validTable = TABLE_DEFS.find((t) => t.tableName === params.table);
      if (!validTable) {
        set.status = 400;
        return {
          error: `Invalid table. Valid: ${TABLE_DEFS.map((t) => t.tableName).join(", ")}`,
        };
      }
      const [existing] = await db
        .select()
        .from(retentionConfig)
        .where(eq(retentionConfig.tableName, params.table))
        .limit(1);
      if (existing) {
        await db
          .update(retentionConfig)
          .set({ retentionDays: body.retentionDays, updatedAt: new Date() })
          .where(eq(retentionConfig.tableName, params.table));
      } else {
        await db.insert(retentionConfig).values({
          tableName: params.table,
          retentionDays: body.retentionDays,
        });
      }
      return { tableName: params.table, retentionDays: body.retentionDays };
    },
    {
      params: t.Object({ table: t.String() }),
      body: t.Object({ retentionDays: t.Integer({ minimum: 1 }) }),
    },
  )
  .get("/storage", async ({ headers, set }) => {
    const check = requireAdminKey(headers as Record<string, string | undefined>);
    if (!check.ok) {
      set.status = check.status;
      return { error: check.error };
    }

    const tableNames = TABLE_DEFS.map((t) => t.tableName);
    const sizes: Array<{
      tableName: string;
      sizeBytes: number;
      sizeHuman: string;
    }> = [];

    for (const tableName of tableNames) {
      try {
        const result = await client<{ size_bytes: number }[]>`
          SELECT pg_total_relation_size(${tableName})::bigint AS size_bytes
        `;
        const sizeBytes = Number(result[0]?.size_bytes ?? 0);
        sizes.push({
          tableName,
          sizeBytes,
          sizeHuman: formatBytes(sizeBytes),
        });
      } catch (err) {
        logger.error(`Storage query failed: ${tableName}`, {
          error: err instanceof Error ? err.message : String(err),
        });
        sizes.push({ tableName, sizeBytes: 0, sizeHuman: "unknown" });
      }
    }

    const totalBytes = sizes.reduce((sum, s) => sum + s.sizeBytes, 0);
    return {
      totalBytes,
      totalHuman: formatBytes(totalBytes),
      tables: sizes,
    };
  });

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const value = bytes / 1024 ** i;
  return `${value.toFixed(1)} ${units[i]}`;
}
