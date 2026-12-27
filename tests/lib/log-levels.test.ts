import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/store/db.js", () => ({ db: {} }));

const { normalizeLogLevel } = await import("../../src/store/logs.js");

describe("normalizeLogLevel", () => {
  it.each([
    ["ERROR", "error"],
    ["Warning", "warn"],
    ["WARN", "warn"],
    ["INFO2", "info"],
    ["Information", "info"],
    ["critical", "fatal"],
    ["custom", "custom"],
    ["", null],
    [undefined, null],
  ])("stores %s as %s", (input, expected) => {
    expect(normalizeLogLevel(input)).toBe(expected);
  });
});
