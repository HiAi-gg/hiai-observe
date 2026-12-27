import { isReservedRouteKey } from "./scoped-route-credential.js";

/**
 * Ingest keys can only send Sentry events and OTLP data, so they are safe in a
 * browser bundle. Every other route treats them as unknown.
 */
export const INGEST_KEY_PREFIX = "hoi_";

export function isIngestKey(key: string): boolean {
  return key.startsWith(INGEST_KEY_PREFIX);
}

/**
 * Parse an API key from a raw Authorization header value.
 * Supports: Bearer, Basic (base64 "key:secret"), Sentry DSN, X-API-Key prefix, raw key.
 * Returns { apiKey } on success, null on failure.
 */
export function resolveApiKey(raw: string | undefined): { apiKey: string } | null {
  if (!raw) return null;

  const trimmed = raw.trim();

  // Bearer token
  if (trimmed.startsWith("Bearer ")) {
    const token = trimmed.slice(7).trim();
    return token ? { apiKey: token } : null;
  }

  // Basic auth (format: "apikey:" or "apikey:secret")
  if (trimmed.startsWith("Basic ")) {
    try {
      const decoded = Buffer.from(trimmed.slice(6), "base64").toString();
      const colonIndex = decoded.indexOf(":");
      const key = colonIndex === -1 ? decoded : decoded.slice(0, colonIndex);
      return key ? { apiKey: key } : null;
    } catch {
      return null;
    }
  }

  // Sentry DSN format: "Sentry sentry_key=xxx, sentry_version=..."
  if (trimmed.startsWith("Sentry ")) {
    const match = trimmed.match(/sentry_key="?([^",\s]+)/);
    return match?.[1] ? { apiKey: match[1] } : null;
  }

  // X-API-Key prefix (used by some SDKs in Authorization header)
  if (trimmed.startsWith("X-API-Key ")) {
    const key = trimmed.slice(10).trim();
    return key ? { apiKey: key } : null;
  }

  // Raw key (no spaces, no known prefix)
  if (!trimmed.includes(" ")) {
    return trimmed ? { apiKey: trimmed } : null;
  }

  return null;
}

export function hasReservedRouteCredential(request: Request): boolean {
  const header = resolveApiKey(request.headers.get("authorization") ?? undefined)?.apiKey;
  const apiKey = request.headers.get("x-api-key")?.trim();
  return (
    (header !== undefined && isReservedRouteKey(header)) ||
    (apiKey !== undefined && isReservedRouteKey(apiKey))
  );
}

const SENTRY_INGEST_PATH = /^\/api\/[^/]+\/(?:store|envelope)\/?$/;

export function isSentryIngestPath(path: string): boolean {
  return SENTRY_INGEST_PATH.test(path);
}

/**
 * Authorization value of a request, including the two places Sentry SDKs put
 * the DSN key: the `X-Sentry-Auth` header and the `sentry_key` query
 * parameter. Both count only on the ingest routes, so a key in a URL never
 * opens the rest of the API.
 */
export function ingestAuthorization(request: Request): string | undefined {
  const header = request.headers.get("authorization");
  if (header) return header;
  if (request.method !== "POST") return undefined;
  const url = new URL(request.url);
  if (!isSentryIngestPath(url.pathname)) return undefined;
  const sentry = request.headers.get("x-sentry-auth");
  if (sentry) return sentry;
  const key = url.searchParams.get("sentry_key");
  return key ? `Bearer ${key}` : undefined;
}
