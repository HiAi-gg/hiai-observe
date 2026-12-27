import { describe, expect, it } from "vitest";
import { statusTone } from "./status-tone.js";

describe("statusTone", () => {
  it("groups Observe statuses by colour", () => {
    expect(statusTone("ok")).toBe("success");
    expect(statusTone("degraded")).toBe("warning");
    expect(statusTone("Unresolved")).toBe("destructive");
    expect(statusTone("ignored")).toBe("muted");
  });

  it("keeps unknown statuses neutral", () => {
    expect(statusTone("something-new")).toBe("muted");
  });
});
