import { eq, inArray } from "drizzle-orm";
import { db } from "./db.js";
import {
  alertHistory,
  alerts,
  events,
  incidents,
  issues,
  maintenanceWindows,
  notificationConfig,
  projects,
  traces,
  uptimeChecks,
  uptimeMonitors,
} from "./schema.js";

/** Delete a project with everything it owns. Other tables cascade. */
export async function deleteProjectData(projectId: string): Promise<void> {
  await db.transaction(async (tx) => {
    // Collect IDs of project children for cascade
    const projectAlerts = await tx
      .select({ id: alerts.id })
      .from(alerts)
      .where(eq(alerts.projectId, projectId));
    const projectMonitors = await tx
      .select({ id: uptimeMonitors.id })
      .from(uptimeMonitors)
      .where(eq(uptimeMonitors.projectId, projectId));

    // Delete grandchildren (children of project's children)
    if (projectAlerts.length > 0) {
      await tx.delete(alertHistory).where(
        inArray(
          alertHistory.alertId,
          projectAlerts.map((a) => a.id),
        ),
      );
    }
    if (projectMonitors.length > 0) {
      await tx.delete(uptimeChecks).where(
        inArray(
          uptimeChecks.monitorId,
          projectMonitors.map((m) => m.id),
        ),
      );
    }

    // Delete direct project children
    await tx.delete(alerts).where(eq(alerts.projectId, projectId));
    await tx.delete(uptimeMonitors).where(eq(uptimeMonitors.projectId, projectId));
    await tx.delete(events).where(eq(events.projectId, projectId));
    await tx.delete(issues).where(eq(issues.projectId, projectId));
    await tx.delete(traces).where(eq(traces.projectId, projectId));
    await tx.delete(notificationConfig).where(eq(notificationConfig.projectId, projectId));
    await tx.delete(maintenanceWindows).where(eq(maintenanceWindows.projectId, projectId));
    await tx.delete(incidents).where(eq(incidents.projectId, projectId));

    // Finally delete the project itself
    await tx.delete(projects).where(eq(projects.id, projectId));
  });
}
