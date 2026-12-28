/**
 * Maintenance Worker — Weekly ANALYZE on high-churn tables.
 *
 * Keeps table statistics up-to-date for the query planner.
 * Note: we use ANALYZE (transactional) instead of VACUUM ANALYZE because
 * VACUUM cannot run inside a transaction block, and Drizzle's db.execute()
 * wraps statements in implicit transactions. ANALYZE alone updates planner
 * statistics and is safe to run from worker code; storage reclamation should
 * be handled by autovacuum or an out-of-band maintenance job.
 * Runs once every 7 days with an earlier retry after a failed cycle.
 */

import { sql } from "drizzle-orm";
import { logger } from "../lib/logger.js";
import { db } from "../store/db.js";
import { recordWorkerFailure, recordWorkerRun } from "./health.js";

/** High-churn tables that benefit from regular ANALYZE. */
const HIGH_CHURN_TABLES = [
  "events",
  "traces",
  "logs",
  "container_stats",
  "host_stats",
  "uptime_checks",
  "alert_history",
];

const INTERVAL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

let intervalId: ReturnType<typeof setTimeout> | null = null;

async function runAnalyze(): Promise<boolean> {
  logger.info("Maintenance: starting ANALYZE cycle", {
    tables: HIGH_CHURN_TABLES.length,
  });
  let successCount = 0;
  let failCount = 0;

  for (const tableName of HIGH_CHURN_TABLES) {
    try {
      await db.execute(sql`ANALYZE ${sql.identifier(tableName)}`);
      successCount++;
      logger.debug(`Maintenance: ANALYZE ${tableName} complete`);
    } catch (err) {
      failCount++;
      logger.error(`Maintenance: ANALYZE ${tableName} failed`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  logger.info("Maintenance: ANALYZE cycle complete", {
    successCount,
    failCount,
  });
  return failCount === 0;
}

export function startMaintenanceWorker(): void {
  if (intervalId) return;

  logger.info("Maintenance worker starting", {
    intervalDays: 7,
    tables: HIGH_CHURN_TABLES.length,
  });

  const check = async () => {
    const current = intervalId;
    let ok = false;
    try {
      ok = await runAnalyze();
    } catch (error) {
      logger.error("Maintenance: ANALYZE cycle failed", { error: String(error) });
    }
    if (ok) recordWorkerRun("maintenance");
    else recordWorkerFailure("maintenance");
    if (current === intervalId) intervalId = setTimeout(check, ok ? INTERVAL_MS : 15 * 60_000);
  };
  intervalId = setTimeout(check, 60_000);
}

export function stopMaintenanceWorker(): void {
  if (intervalId) {
    clearTimeout(intervalId);
    intervalId = null;
    logger.info("Maintenance worker stopped");
  }
}
