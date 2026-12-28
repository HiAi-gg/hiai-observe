import type { AlertHistoryEntry } from "./api";

const labels = {
  journal: "History only",
  delivered: "Delivered",
  partial: "Partially delivered",
  pending: "Sending",
  failed: "Delivery failed",
  unknown: "Unknown delivery",
};

/** Extract only fields safe to display, including entries written before 0.3.3. */
export function describeEntry(entry: AlertHistoryEntry) {
  const { ruleName, status, result, channelResults, delivery } = entry.context ?? {};
  const channels = Array.isArray(channelResults)
    ? channelResults.flatMap((item: unknown) =>
        item &&
        typeof item === "object" &&
        "type" in item &&
        typeof item.type === "string" &&
        "ok" in item &&
        typeof item.ok === "boolean"
          ? [{ type: item.type, ok: item.ok }]
          : [],
      )
    : [];
  const delivered = channels.filter((channel) => channel.ok).length;
  const outcome =
    typeof delivery === "string" && Object.hasOwn(labels, delivery)
      ? (delivery as keyof typeof labels)
      : channels.length
        ? delivered === channels.length
          ? "delivered"
          : delivered
            ? "partial"
            : "failed"
        : Array.isArray(channelResults) && !channelResults.length
          ? "journal"
          : "unknown";
  return {
    name: typeof ruleName === "string" ? ruleName : entry.alertName,
    status:
      status === "recovered" || entry.resolvedAt
        ? "Recovered"
        : status === "test"
          ? "Test"
          : status === "down"
            ? "Down"
            : "Triggered",
    message:
      result &&
      typeof result === "object" &&
      "message" in result &&
      typeof result.message === "string"
        ? result.message
        : "",
    outcome,
    delivery: labels[outcome],
    failed: outcome === "failed" || outcome === "partial",
    hasSuccess: outcome === "delivered" || outcome === "partial",
    channels,
  };
}

export function testSummary(results: { ok: boolean }[], failedConfig = false) {
  if (failedConfig && results.every((result) => result.ok))
    return { success: false, message: "Test recorded. Check channel configuration." };
  if (results.length === 0)
    return {
      success: true,
      message: "Test recorded in alert history. No external channels selected.",
    };
  const failed = results.filter((result) => !result.ok).length;
  if (failed)
    return {
      success: false,
      message: `Test recorded. ${failed} of ${results.length} deliveries failed.`,
    };
  return { success: true, message: "Test recorded and delivered to all selected channels." };
}
