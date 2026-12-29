import type { Context } from "elysia";
import { adminKeyFromRequest } from "../lib/admin-auth.js";
import { lookupIngestProject, lookupProject, resolveApiKey } from "../lib/auth.js";
import {
  hasReservedRouteCredential,
  ingestAuthorization,
  isSentryIngestPath,
} from "../lib/auth-key.js";
import { resolveStaffSession } from "../lib/better-auth.js";
import { isIssueReadRoute, issueReadKeyFromRequest } from "../lib/issue-read-credential.js";
import { checkWriteAccess } from "../lib/rbac.js";
import { scopedSentryProject } from "../lib/sentry-ingest-credential.js";
import { isTraceReadRoute, traceReadKeyFromRequest } from "../lib/trace-read-credential.js";

/**
 * Paths that bypass the Authorization-header middleware check.
 *
 * Endpoints that need auth but accept it via a different mechanism
 * (query param, OTLP headers) live here so the middleware does not
 * reject them — each handler verifies credentials independently.
 *
 * Sentry ingest routes (`/:projectId/store`, `/:projectId/envelope`)
 * are NOT in this list: their handlers call `authorizeProject()`
 * directly, so the middleware must run the standard Authorization-header
 * check to prevent unauthenticated requests from reaching the handler.
 *
 * Matching is exact or `prefix + "/"` — never a raw startsWith of a
 * short token like `/api/admin` that would also skip `/api/administration`.
 */
const MCP_PATH = "/api/mcp";

/** Exact public paths (children are NOT public). */
export const PUBLIC_EXACT = new Set([
  "/",
  "/api/health",
  "/api/ready",
  "/health",
  "/metrics",
  "/api/openapi.json",
]);

/** Prefix public paths: `p` and `p/...` bypass the project-key guard. */
export const PUBLIC_PREFIXES = [
  "/api/status",
  "/status",
  "/embed",
  "/api/subscribers/public",
  "/api/badges",
  "/api/heartbeat",
  "/v1/traces",
  "/v1/metrics",
  "/v1/logs",
  "/ws/logs",
  "/api/admin",
  "/api/tenant",
  "/api/auth",
  "/login",
];

export const PUBLIC_PATHS = [...PUBLIC_EXACT, ...PUBLIC_PREFIXES];

export function isPublicPath(path: string): boolean {
  const pathname = path.split("?")[0] ?? path;
  if (PUBLIC_EXACT.has(pathname)) return true;
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function shouldSkipAuth(path: string, method: string): boolean {
  return isPublicPath(path) || method === "OPTIONS";
}

export { isPublicPath as pathBypassesProjectGuard };

export async function resolveProjectId(request: Request): Promise<string | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (shouldSkipAuth(path, request.method) || hasReservedRouteCredential(request)) {
    return undefined;
  }

  const authHeader = ingestAuthorization(request);
  const apiKeyHeader = request.headers.get("x-api-key");

  const parsed =
    resolveApiKey(authHeader) ?? (apiKeyHeader ? { apiKey: apiKeyHeader.trim() } : null);
  if (!parsed) {
    return undefined;
  }

  const sendsEvents = request.method === "POST" && isSentryIngestPath(path);
  const project = await (sendsEvents ? lookupIngestProject : lookupProject)(parsed.apiKey);
  return project?.projectId;
}

export async function authGuard({
  request,
  set,
}: {
  request: Request;
  set: Context["set"];
}): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (hasReservedRouteCredential(request)) {
    // The corresponding handlers also verify their dedicated bearer and grant.
    if (
      !request.headers.has("x-api-key") &&
      ((isIssueReadRoute(request) && issueReadKeyFromRequest(request)) ||
        (isTraceReadRoute(request) && traceReadKeyFromRequest(request)) ||
        scopedSentryProject(request))
    )
      return undefined;
    const traceDetailRequest =
      request.method === "GET" &&
      path.startsWith("/api/traces/") &&
      traceReadKeyFromRequest(request) !== null;
    return new Response(
      JSON.stringify({ error: traceDetailRequest ? "Unauthorized" : "Scoped read access denied" }),
      {
        status: traceDetailRequest ? 401 : 403,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      },
    );
  }

  if (shouldSkipAuth(path, request.method)) return undefined;

  // Instance admin key is a valid alternative to a project API key.
  if (adminKeyFromRequest(request).ok) {
    return undefined;
  }

  const projectId = await resolveProjectId(request);
  if (!projectId) {
    // Allow authenticated Better Auth staff session when no API key is sent.
    const hasApiKeyHeader = Boolean(
      request.headers.get("authorization") || request.headers.get("x-api-key"),
    );
    if (!hasApiKeyHeader && (await resolveStaffSession(request))) {
      return undefined;
    }
    set.status = 401;
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        Pragma: "no-cache",
      },
    });
  }

  // MCP is always POST, and its tools only read.
  const method = path === MCP_PATH ? "GET" : request.method;
  if (!(await checkWriteAccess(projectId, method))) {
    set.status = 403;
    return new Response(
      JSON.stringify({ error: "Forbidden: write access requires admin or member role" }),
      {
        status: 403,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          Pragma: "no-cache",
        },
      },
    );
  }
}
