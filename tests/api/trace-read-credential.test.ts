import { describe, expect, it, vi } from "vitest";

const select = vi.hoisted(() => vi.fn());
const key = `otr_${"1".repeat(64)}`;

vi.mock("../../src/store/db.js", () => ({ db: { select } }));
vi.mock("../../src/lib/config.js", () => ({
  config: { ADMIN_API_KEY: `otr_${"1".repeat(64)}` },
}));

const { lookupProject } = await import("../../src/lib/auth.js");
const { requireAdminKey } = await import("../../src/lib/admin-auth.js");

describe("trace read credential isolation", () => {
  it("cannot resolve as a project API key, including for telemetry ingestion", async () => {
    expect(await lookupProject(key)).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });

  it("cannot authenticate as an instance admin even if its value matches the admin config", () => {
    expect(requireAdminKey({ authorization: `Bearer ${key}` }).ok).toBe(false);
    expect(requireAdminKey({ "x-api-key": key }).ok).toBe(false);
  });
});
