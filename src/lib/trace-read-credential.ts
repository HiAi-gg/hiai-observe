import { z } from "zod";
import { config } from "./config.js";
import { matchesProjectGrant } from "./scoped-route-credential.js";

const keyPattern = /^otr_[a-f0-9]{64}$/;
const traceIdPattern = /^(?!0{32}$)[a-f0-9]{32}$/;
const projectIdSchema = z.string().uuid();

export function isTraceReadKey(key: string): boolean {
  return keyPattern.test(key);
}

export function traceReadKeyFromRequest(request: Request): string | undefined {
  const match = /^Bearer (otr_[a-f0-9]{64})$/.exec(request.headers.get("authorization") ?? "");
  return match?.[1];
}

export function isTraceReadRoute(request: Request): boolean {
  const { pathname } = new URL(request.url);
  return request.method === "GET" && (pathname === "/api/traces" || pathname === "/api/traces/");
}

export function authorizeTraceRead(
  request: Request,
  key: string,
): { projectId: string; traceId: string } | { status: 400 | 403; error: string } {
  if (!isTraceReadRoute(request) || !isTraceReadKey(key)) {
    return { status: 403, error: "Trace read access denied" };
  }

  const query = new URL(request.url).searchParams;
  const projectIds = query.getAll("projectId");
  const traceIds = query.getAll("traceId");
  const projectId = projectIds[0];
  const traceId = traceIds[0];
  if (
    !projectId ||
    !traceId ||
    projectIds.length !== 1 ||
    traceIds.length !== 1 ||
    !projectIdSchema.safeParse(projectId).success ||
    !traceIdPattern.test(traceId) ||
    [...query.keys()].some((name) => !["projectId", "traceId", "limit", "offset"].includes(name))
  ) {
    return { status: 400, error: "Exact projectId and traceId are required" };
  }

  if (matchesProjectGrant(config.OBSERVE_TRACE_READ_GRANTS, key, projectId))
    return { projectId, traceId };
  return { status: 403, error: "Trace read access denied" };
}
