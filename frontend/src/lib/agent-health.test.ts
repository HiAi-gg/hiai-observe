import { describe, expect, it } from "vitest";
import { describeChanges, explain, groupFindings, inspectCommand, isOld } from "./agent-health";
import type { AgentHealthFinding, AgentHealthScan } from "./api";

const changes = (values: Partial<AgentHealthScan["changes"]>) => ({
  changes: {
    status: "compared" as const,
    comparedTo: null,
    new: 0,
    reopened: 0,
    resolved: 0,
    unverified: 0,
    ...values,
  },
});

describe("agent health", () => {
  it("describes changes", () => {
    expect(describeChanges(changes({}))).toBe("No changes");
    expect(describeChanges(changes({ new: 2, resolved: 1 }))).toBe("2 new, 1 fixed");
    expect(describeChanges(changes({ status: "partial", unverified: 2 }))).toBe("2 not confirmed");
    expect(describeChanges(changes({ status: "late" }))).toContain("late");
  });

  it("groups equal findings and puts the worst and the newest first", () => {
    const finding = (values: Partial<AgentHealthFinding>): AgentHealthFinding => ({
      code: "AH-3004",
      severity: "error",
      client: "codex",
      component: "mcp",
      fingerprint: Math.random().toString(),
      change: null,
      ...values,
    });
    const groups = groupFindings([
      finding({ severity: "info" }),
      finding({}),
      finding({ change: "new" }),
      finding({}),
      finding({ severity: "critical" }),
    ]);
    expect(groups.map(({ severity, change, count }) => [severity, change, count])).toEqual([
      ["critical", null, 1],
      ["error", "new", 1],
      ["error", null, 2],
      ["info", null, 1],
    ]);
  });

  it("explains codes, also unknown ones", () => {
    expect(explain("AH-3004").action).toContain("URL");
    expect(explain("AH-9999").action).toBe("Update Observe.");
  });

  it("builds the command for the shown areas", () => {
    expect(inspectCommand(["config", "mcp", "skill"])).toBe(
      "npx @hiai-gg/hiai-observe doctor --mcp --skills",
    );
    expect(inspectCommand([])).toBe("npx @hiai-gg/hiai-observe doctor");
  });

  it("calls data old after a week", () => {
    const now = Date.parse("2026-12-28T00:00:00Z");
    expect(isOld("2026-12-22T00:00:00Z", now)).toBe(false);
    expect(isOld("2026-12-20T00:00:00Z", now)).toBe(true);
  });
});
