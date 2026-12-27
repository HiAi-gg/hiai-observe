import { Elysia } from "elysia";
import { isSentryIngestPath } from "../lib/auth-key.js";

/**
 * Browsers send events from other origins, so the ingest routes allow any
 * origin whatever CORS_ORIGIN says. That is safe: they need a key, use no
 * cookies and return nothing but an event ID.
 */
function acceptsBrowsers(request: Request): boolean {
  const { pathname } = new URL(request.url);
  if (request.method !== "POST" && request.method !== "OPTIONS") return false;
  return isSentryIngestPath(pathname) || /^\/v1\/(?:traces|metrics|logs)$/.test(pathname);
}

export const ingestCorsPlugin = new Elysia({ name: "ingest-cors" }).onRequest(
  ({ request, set }) => {
    if (!acceptsBrowsers(request)) return;
    set.headers["access-control-allow-origin"] = "*";
    if (request.method !== "OPTIONS") return;
    set.headers["access-control-allow-methods"] = "POST";
    set.headers["access-control-allow-headers"] =
      "authorization, content-encoding, content-type, sentry-trace, baggage, x-api-key, x-sentry-auth";
    set.headers["access-control-max-age"] = "86400";
    set.status = 204;
    return new Response(null, { status: 204, headers: { ...(set.headers as object) } });
  },
);
