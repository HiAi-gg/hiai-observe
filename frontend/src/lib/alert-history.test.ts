import { expect, test } from "vitest";
import { describeEntry, testSummary } from "./alert-history";

const entry = { id: "1", alertId: "a1", triggeredAt: "2026-01-03T12:00:00Z" };

test("a journal-only test does not claim delivery", () => {
  expect(
    describeEntry({ ...entry, context: { status: "test", delivery: "journal" } }),
  ).toMatchObject({
    status: "Test",
    delivery: "History only",
    outcome: "journal",
    hasSuccess: false,
  });
  expect(testSummary([{ ok: true }], true).success).toBe(false);
  expect(testSummary([]).message).toContain("No external channels");
  expect(testSummary([{ ok: false }]).success).toBe(false);
});

test("old records display mixed delivery without showing targets or errors", () => {
  const details = describeEntry({
    ...entry,
    context: {
      channelResults: [
        { type: "email", ok: true, target: "private" },
        { type: "webhook", ok: false, error: "private" },
      ],
    },
  });
  expect(details).toMatchObject({
    failed: true,
    hasSuccess: true,
    delivery: "Partially delivered",
  });
  expect(JSON.stringify(details)).not.toContain("private");
});

test("recoveries show the rule and monitor, pending deliveries stay pending", () => {
  expect(
    describeEntry({
      ...entry,
      context: {
        status: "recovered",
        ruleName: "Service",
        result: { message: "Back online" },
        delivery: "pending",
      },
    }),
  ).toMatchObject({
    status: "Recovered",
    name: "Service",
    message: "Back online",
    delivery: "Sending",
    hasSuccess: false,
  });
  expect(describeEntry(entry).delivery).toBe("Unknown delivery");
});
