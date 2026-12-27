import { eq } from "drizzle-orm";
import { db } from "../store/db.js";
import { projects } from "../store/schema.js";
import { INGEST_KEY_PREFIX, isIngestKey } from "./auth-key.js";
import { logger } from "./logger.js";
import { isReservedRouteKey } from "./scoped-route-credential.js";

export { resolveApiKey } from "./auth-key.js";

// ── LRU cache (apiKey -> projectId) ───────────────────────────────────────
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 1_000;
const cache = new Map<string, { projectId: string; expiresAt: number }>();

function cacheGet(key: string): string | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  // Promote to most-recently-used
  cache.delete(key);
  cache.set(key, entry);
  return entry.projectId;
}

function cacheSet(key: string, projectId: string): void {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { projectId, expiresAt: Date.now() + CACHE_TTL_MS });
}

// ── LRU cache (tenantId -> projectId) ─────────────────────────────────────
// Separate from the apiKey cache because keys are namespaced differently and
// we want a clean isolation point if either eviction policy diverges in the
// future (e.g., longer TTL for tenant lookups if the value is more stable).
const tenantCache = new Map<string, { projectId: string | null; expiresAt: number }>();

function tenantCacheGet(tenantId: string): { projectId: string | null } | undefined {
  const entry = tenantCache.get(tenantId);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    tenantCache.delete(tenantId);
    return undefined;
  }
  // Promote to most-recently-used
  tenantCache.delete(tenantId);
  tenantCache.set(tenantId, entry);
  return { projectId: entry.projectId };
}

function tenantCacheSet(tenantId: string, projectId: string | null): void {
  if (tenantCache.size >= CACHE_MAX) {
    const oldest = tenantCache.keys().next().value;
    if (oldest) tenantCache.delete(oldest);
  }
  tenantCache.set(tenantId, { projectId, expiresAt: Date.now() + CACHE_TTL_MS });
}

/**
 * Look up a project by API key with 60s LRU cache.
 * Uses bcrypt verification against stored hash; falls back to legacy apiKey column during migration.
 * Returns { projectId } on success, null if key is invalid.
 */
export async function lookupProject(apiKey: string): Promise<{ projectId: string } | null> {
  if (isReservedRouteKey(apiKey) || isIngestKey(apiKey)) return null;
  const cached = cacheGet(apiKey);
  if (cached) return { projectId: cached };

  const prefix = apiKey.slice(0, 8);

  // Find candidates by key prefix (narrows bcrypt verification to a few rows)
  const candidates = await db
    .select({ id: projects.id, apiKeyHash: projects.apiKeyHash })
    .from(projects)
    .where(eq(projects.keyPrefix, prefix))
    .limit(10);

  for (const candidate of candidates) {
    if (candidate.apiKeyHash) {
      const ok = await Bun.password.verify(apiKey, candidate.apiKeyHash);
      if (ok) {
        cacheSet(apiKey, candidate.id);
        return { projectId: candidate.id };
      }
    }
  }

  return null;
}

/**
 * Project for a request that only sends data. Accepts project keys and ingest
 * keys. Use it on ingest routes only: everywhere else an ingest key must fail.
 */
export async function lookupIngestProject(apiKey: string): Promise<{ projectId: string } | null> {
  if (!isIngestKey(apiKey)) return lookupProject(apiKey);
  const cached = cacheGet(apiKey);
  if (cached) return { projectId: cached };
  const [row] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.ingestKey, apiKey))
    .limit(1);
  if (!row) return null;
  cacheSet(apiKey, row.id);
  return { projectId: row.id };
}

export function generateIngestKey(): string {
  return `${INGEST_KEY_PREFIX}${crypto.randomUUID().replace(/-/g, "")}`;
}

/** Forget cached ingest keys of a project after its key changed. */
export function forgetIngestKeys(projectId: string): void {
  for (const [key, entry] of cache) {
    if (entry.projectId === projectId && isIngestKey(key)) cache.delete(key);
  }
}

/**
 * Look up a project by its external tenant identifier (projects.tenant_id).
 *
 * Conventions: 1 tenant = 1 observe project (see src/store/schema.ts →
 * projects.tenantId comment + docs/EMBED.md §"Scope Parameters"). The
 * hiai-admin layer writes this column when it provisions a tenant; observe
 * uses it as a public query alias so admin/dashboard shells can scope list
 * endpoints via `?tenantId=<external-id>` without leaking project UUIDs.
 *
 * Caching: 60s LRU, separate namespace from `lookupProject` so the two
 * lookups have independent eviction pressure.
 *
 * Returns `{ projectId }` on success, `null` if the tenant has no project
 * bound to it. Returns `null` for empty input without touching the DB.
 */
export async function lookupProjectByTenantId(
  tenantId: string | null | undefined,
): Promise<{ projectId: string } | null> {
  if (!tenantId) return null;

  const cached = tenantCacheGet(tenantId);
  if (cached !== undefined) {
    return cached.projectId ? { projectId: cached.projectId } : null;
  }

  try {
    const [row] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.tenantId, tenantId))
      .limit(1);

    const projectId = row?.id ?? null;
    tenantCacheSet(tenantId, projectId);
    return projectId ? { projectId } : null;
  } catch (err) {
    // DB errors must not crash the request — fall through to "no match"
    // and let downstream handlers return an empty result set. Log so the
    // operator sees the issue in observability without breaking queries.
    logger.error("lookupProjectByTenantId failed", { tenantId, error: String(err) });
    return null;
  }
}

/**
 * Hash an API key and return { hash, prefix } for storage.
 */
export async function hashApiKey(apiKey: string): Promise<{ hash: string; prefix: string }> {
  if (isIngestKey(apiKey)) throw new Error("Ingest keys cannot be stored as project API keys");
  if (isReservedRouteKey(apiKey)) {
    const type = apiKey.startsWith("osi_") ? "intake" : "read";
    throw new Error(`Scoped ${type} keys cannot be stored as project API keys`);
  }
  const hash = await Bun.password.hash(apiKey, "bcrypt");
  const prefix = apiKey.slice(0, 8);
  return { hash, prefix };
}

/**
 * Return a masked version of an API key for display: first 8 chars + "..."
 */
export function maskApiKey(apiKey: string): string {
  if (apiKey.length <= 8) return apiKey;
  return `${apiKey.slice(0, 8)}...`;
}
