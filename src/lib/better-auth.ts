import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { db } from "../store/db.js";
import { account, session, user, verification } from "../store/schema.js";
import { config } from "./config.js";

function trustedOrigins(): string[] {
  const extra = (config.BETTER_AUTH_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return [config.BETTER_AUTH_URL, ...extra];
}

export const staffAuth = config.BETTER_AUTH_SECRET
  ? betterAuth({
      secret: config.BETTER_AUTH_SECRET,
      baseURL: config.BETTER_AUTH_URL,
      trustedOrigins: trustedOrigins(),
      database: drizzleAdapter(db, {
        provider: "pg",
        schema: { user, session, account, verification },
      }),
      emailAndPassword: { enabled: true },
      advanced: {
        database: { generateId: () => crypto.randomUUID() },
      },
    })
  : null;

export interface StaffSession {
  user: { id: string; email: string; name?: string | null };
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Cookies travel on their own, so writes and sockets must come from our own pages. */
function isTrustedOrigin(request: Request, required: boolean): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return !required;
  try {
    const { origin: normalized, host } = new URL(origin);
    if (host === request.headers.get("host")) return true;
    return trustedOrigins().some(
      (entry) => URL.canParse(entry) && new URL(entry).origin === normalized,
    );
  } catch {
    return false;
  }
}

/**
 * Resolve an authenticated Better Auth staff session from request cookies.
 * Returns null immediately when Better Auth is disabled (no BETTER_AUTH_SECRET),
 * and for writes or sockets opened by a page of another origin.
 */
export async function resolveStaffSession(
  request: Request,
  options: { requireOrigin?: boolean } = {},
): Promise<StaffSession | null> {
  if (!staffAuth) return null;
  const guarded = options.requireOrigin || !SAFE_METHODS.has(request.method);
  if (guarded && !isTrustedOrigin(request, options.requireOrigin === true)) return null;
  try {
    const result = await staffAuth.api.getSession({ headers: request.headers });
    if (result?.user?.id && result.user.email) {
      return {
        user: {
          id: result.user.id,
          email: result.user.email,
          name: result.user.name ?? null,
        },
      };
    }
    return null;
  } catch {
    return null;
  }
}
