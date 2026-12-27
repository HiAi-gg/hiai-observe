import { afterEach, describe, expect, it, vi } from "vitest";

const session = { user: { id: "u-1", email: "admin@example.com", name: "Admin" } };

async function load(secret: string | undefined) {
  vi.resetModules();
  vi.doMock("better-auth", () => ({
    betterAuth: () => ({ api: { getSession: vi.fn().mockResolvedValue(session) } }),
  }));
  vi.doMock("better-auth/adapters/drizzle", () => ({ drizzleAdapter: () => ({}) }));
  vi.doMock("../../src/store/db.js", () => ({ db: {} }));
  vi.doMock("../../src/lib/config.js", () => ({
    config: {
      BETTER_AUTH_SECRET: secret,
      BETTER_AUTH_URL: "https://observe.example.com",
      BETTER_AUTH_TRUSTED_ORIGINS: "https://panel.example.com",
    },
  }));
  return (await import("../../src/lib/better-auth.js")).resolveStaffSession;
}

function request(method: string, origin?: string) {
  const headers: Record<string, string> = { host: "observe.internal:8001" };
  if (origin) headers.origin = origin;
  return new Request("http://observe.internal:8001/api/projects", { method, headers });
}

describe("resolveStaffSession", () => {
  afterEach(() => {
    vi.doUnmock("better-auth");
    vi.resetModules();
  });

  it("returns null when Better Auth is disabled", async () => {
    const resolve = await load(undefined);
    expect(await resolve(request("GET"))).toBeNull();
  });

  it.each([
    ["GET", undefined, true],
    ["POST", undefined, true],
    ["POST", "https://observe.example.com", true],
    ["POST", "https://panel.example.com", true],
    ["POST", "http://observe.internal:8001", true],
    ["POST", "https://evil.example.net", false],
    ["DELETE", "null", false],
  ])("%s from origin %s -> signed in: %s", async (method, origin, allowed) => {
    const resolve = await load("x".repeat(32));
    expect(Boolean(await resolve(request(method, origin)))).toBe(allowed);
  });

  it("requires a known origin for sockets", async () => {
    const resolve = await load("x".repeat(32));
    const options = { requireOrigin: true };
    expect(await resolve(request("GET"), options)).toBeNull();
    expect(await resolve(request("GET", "https://evil.example.net"), options)).toBeNull();
    expect(await resolve(request("GET", "https://observe.example.com"), options)).toEqual(session);
  });
});
