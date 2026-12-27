import { Elysia } from "elysia";
import { adminKeyFromRequest } from "../lib/admin-auth.js";
import { resolveStaffSession, staffAuth } from "../lib/better-auth.js";
import { config } from "../lib/config.js";
import { db } from "../store/db.js";
import { user } from "../store/schema.js";

async function hasAnyUser(): Promise<boolean> {
  const rows = await db.select({ id: user.id }).from(user).limit(1);
  return rows.length > 0;
}

/**
 * Auth mode discovery + native Better Auth handler at `/api/auth/*`.
 * `parse: "none"` keeps Elysia from consuming the body before Better Auth.
 */
export const authRoutes = new Elysia({ prefix: "/api/auth" })
  .get("/mode", async ({ request }) => {
    if (!staffAuth) {
      return {
        mode: "api-key" as const,
        authEnabled: false,
        hasUsers: false,
        allowSignup: false,
        authenticated: false,
        user: null,
      };
    }

    const [hasUsers, session] = await Promise.all([hasAnyUser(), resolveStaffSession(request)]);

    return {
      mode: "better-auth" as const,
      authEnabled: true,
      hasUsers,
      allowSignup: config.BETTER_AUTH_ALLOW_SIGNUP === "true",
      authenticated: Boolean(session?.user),
      user: session?.user ?? null,
    };
  })
  .all(
    "/*",
    async ({ request, set }) => {
      if (!staffAuth) {
        set.status = 503;
        return { error: "Staff auth is not configured. Set BETTER_AUTH_SECRET." };
      }

      const url = new URL(request.url);
      if (request.method === "POST" && url.pathname.startsWith("/api/auth/sign-up/")) {
        const allowSignup = config.BETTER_AUTH_ALLOW_SIGNUP === "true";
        if (!allowSignup && !adminKeyFromRequest(request).ok) {
          const exists = await hasAnyUser();
          if (exists) {
            set.status = 403;
            return { error: "Registration is closed. Contact an administrator." };
          }
        }
      }

      return staffAuth.handler(request);
    },
    { parse: "none" },
  );
