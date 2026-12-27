import { afterEach, describe, expect, it, vi } from "vitest";

interface LoadOpts {
  staffAuth: unknown;
  hasUsers?: boolean;
  allowSignup?: string;
  adminKey?: string;
  session?: { user: { id: string; email: string; name?: string | null } } | null;
}

async function loadAuthApp(opts: LoadOpts) {
  vi.resetModules();
  vi.doMock("../../src/lib/config.js", () => ({
    config: {
      ADMIN_API_KEY: opts.adminKey,
      BETTER_AUTH_ALLOW_SIGNUP: opts.allowSignup,
    },
  }));
  vi.doMock("../../src/lib/better-auth.js", () => ({
    staffAuth: opts.staffAuth,
    resolveStaffSession: vi.fn().mockResolvedValue(opts.session ?? null),
  }));
  vi.doMock("../../src/store/db.js", () => ({
    db: {
      select: () => ({
        from: () => ({
          limit: vi.fn().mockResolvedValue(opts.hasUsers ? [{ id: "u-1" }] : []),
        }),
      }),
    },
  }));

  const { authRoutes } = await import("../../src/api/auth-routes.js");
  return authRoutes;
}

describe("authRoutes", () => {
  afterEach(() => {
    vi.resetModules();
  });

  it("reports api-key mode when Better Auth is disabled", async () => {
    const app = await loadAuthApp({ staffAuth: null });
    const res = await app.handle(new Request("http://localhost:8001/api/auth/mode"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      mode: "api-key",
      authEnabled: false,
      hasUsers: false,
      allowSignup: false,
      authenticated: false,
      user: null,
    });
  });

  it("reports better-auth mode with hasUsers and session details", async () => {
    const app = await loadAuthApp({
      staffAuth: { handler: vi.fn() },
      hasUsers: true,
      session: { user: { id: "u-1", email: "admin@example.com", name: "Admin" } },
    });
    const res = await app.handle(new Request("http://localhost:8001/api/auth/mode"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      mode: "better-auth",
      authEnabled: true,
      hasUsers: true,
      allowSignup: false,
      authenticated: true,
      user: { id: "u-1", email: "admin@example.com", name: "Admin" },
    });
  });

  it("returns 503 on /api/auth/* when Better Auth is not configured", async () => {
    const app = await loadAuthApp({ staffAuth: null });
    const res = await app.handle(
      new Request("http://localhost:8001/api/auth/sign-in/email", { method: "POST" }),
    );
    expect(res.status).toBe(503);
  });

  it("allows first-admin signup when no users exist", async () => {
    const handler = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    const app = await loadAuthApp({ staffAuth: { handler }, hasUsers: false });
    const res = await app.handle(
      new Request("http://localhost:8001/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "first@example.com", password: "password1234" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("blocks anonymous signup once a user already exists", async () => {
    const handler = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    const app = await loadAuthApp({ staffAuth: { handler }, hasUsers: true });
    const res = await app.handle(
      new Request("http://localhost:8001/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "attacker@example.com", password: "password1234" }),
      }),
    );
    expect(res.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it("allows signup after users exist when BETTER_AUTH_ALLOW_SIGNUP=true", async () => {
    const handler = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    const app = await loadAuthApp({
      staffAuth: { handler },
      hasUsers: true,
      allowSignup: "true",
    });
    const res = await app.handle(
      new Request("http://localhost:8001/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "member@example.com", password: "password1234" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("allows signup after users exist when a valid ADMIN_API_KEY is presented", async () => {
    const handler = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    const app = await loadAuthApp({
      staffAuth: { handler },
      hasUsers: true,
      adminKey: "super-secret-admin-key-1234567890",
    });
    const res = await app.handle(
      new Request("http://localhost:8001/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer super-secret-admin-key-1234567890",
        },
        body: JSON.stringify({ email: "invited@example.com", password: "password1234" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
