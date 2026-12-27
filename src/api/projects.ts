import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Elysia, t } from "elysia";
import { adminKeyFromRequest } from "../lib/admin-auth.js";
import { forgetIngestKeys, generateIngestKey, hashApiKey, maskApiKey } from "../lib/auth.js";
import { resolveStaffSession } from "../lib/better-auth.js";
import {
  applyScope,
  assertResourceProject,
  authProjectIdFromRequest,
  isScope,
} from "../lib/project-scope.js";
import { checkAdminAccess } from "../lib/rbac.js";
import { db } from "../store/db.js";
import { deleteProjectData } from "../store/projects.js";
import { projects } from "../store/schema.js";

/** Only an admin, a staff session or the project's own admin key may change its keys. */
async function denyKeyChange(
  projectId: string,
  request: Request,
  set: { status?: number | string },
): Promise<{ error: string } | null> {
  const hasApiKeyHeader = Boolean(
    request.headers.get("authorization") || request.headers.get("x-api-key"),
  );
  if (adminKeyFromRequest(request).ok) return null;
  if (!hasApiKeyHeader && (await resolveStaffSession(request))) return null;

  const authProjectId = await authProjectIdFromRequest(request);
  if (!authProjectId) {
    set.status = 401;
    return { error: "Unauthorized" };
  }
  if (projectId !== authProjectId) {
    set.status = 403;
    return { error: "Forbidden: cannot rotate another project's key" };
  }
  if (!(await checkAdminAccess(projectId))) {
    set.status = 403;
    return { error: "Forbidden" };
  }
  return null;
}

async function setIngestKey(id: string, ingestKey: string | null): Promise<boolean> {
  const [updated] = await db
    .update(projects)
    .set({ ingestKey })
    .where(eq(projects.id, id))
    .returning({ id: projects.id });
  forgetIngestKeys(id);
  return Boolean(updated);
}

export const projectsRoutes = new Elysia({ prefix: "/api/projects" })

  .get("/", async ({ request, query, set }) => {
    const scope = await applyScope({
      request,
      query: query as Record<string, unknown>,
      set,
    });
    if (!isScope(scope)) return scope;

    const items = await db
      .select({
        id: projects.id,
        name: projects.name,
        slug: projects.slug,
        keyPrefix: projects.keyPrefix,
        ingestKey: projects.ingestKey,
        createdAt: projects.createdAt,
      })
      .from(projects)
      .where(scope.projectId ? eq(projects.id, scope.projectId) : undefined)
      .orderBy(projects.createdAt);

    return {
      projects: items.map((p) => ({
        ...p,
        apiKeyPreview: p.keyPrefix ? `${p.keyPrefix}...` : null,
      })),
    };
  })

  .post(
    "/",
    async ({ body, request, set }) => {
      const hasApiKeyHeader = Boolean(
        request.headers.get("authorization") || request.headers.get("x-api-key"),
      );
      const isStaff = !hasApiKeyHeader && Boolean(await resolveStaffSession(request));
      if (!adminKeyFromRequest(request).ok && !isStaff) {
        set.status = 403;
        return { error: "Forbidden: creating projects requires ADMIN_API_KEY or staff session" };
      }

      const apiKey = `ho_${randomUUID().replace(/-/g, "")}`;
      const slug = body.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");

      const { hash, prefix } = await hashApiKey(apiKey);

      const [created] = await db
        .insert(projects)
        .values({
          name: body.name,
          slug,
          apiKeyHash: hash,
          keyPrefix: prefix,
          ingestKey: generateIngestKey(),
        })
        .returning();

      set.status = 201;
      // Return plaintext key ONCE — never stored or returned again
      return { project: { ...created, apiKey: undefined, apiKeyHash: undefined }, apiKey };
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1, maxLength: 100 }),
      }),
    },
  )

  .post(
    "/:id/rotate-key",
    async ({ params, request, set }) => {
      const denied = await denyKeyChange(params.id, request, set);
      if (denied) return denied;

      const newKey = `ho_${randomUUID().replace(/-/g, "")}`;
      const { hash, prefix } = await hashApiKey(newKey);

      const [updated] = await db
        .update(projects)
        .set({ apiKeyHash: hash, keyPrefix: prefix, apiKey: null })
        .where(eq(projects.id, params.id))
        .returning();

      if (!updated) {
        set.status = 404;
        return { error: "Project not found" };
      }
      // Return new plaintext key ONCE
      return { apiKey: newKey, apiKeyPreview: maskApiKey(newKey) };
    },
    {
      params: t.Object({ id: t.String({ format: "uuid" }) }),
    },
  )

  // Create the ingest key, or replace it: the old one stops working at once.
  .post(
    "/:id/ingest-key",
    async ({ params, request, set }) => {
      const denied = await denyKeyChange(params.id, request, set);
      if (denied) return denied;
      const ingestKey = generateIngestKey();
      if (!(await setIngestKey(params.id, ingestKey))) {
        set.status = 404;
        return { error: "Project not found" };
      }
      return { ingestKey };
    },
    { params: t.Object({ id: t.String({ format: "uuid" }) }) },
  )

  .delete(
    "/:id/ingest-key",
    async ({ params, request, set }) => {
      const denied = await denyKeyChange(params.id, request, set);
      if (denied) return denied;
      if (!(await setIngestKey(params.id, null))) {
        set.status = 404;
        return { error: "Project not found" };
      }
      return { deleted: true };
    },
    { params: t.Object({ id: t.String({ format: "uuid" }) }) },
  )

  .delete(
    "/:id",
    async ({ params, request, set }) => {
      const hasApiKeyHeader = Boolean(
        request.headers.get("authorization") || request.headers.get("x-api-key"),
      );
      const isStaff = !hasApiKeyHeader && Boolean(await resolveStaffSession(request));
      if (!adminKeyFromRequest(request).ok && !isStaff) {
        set.status = 403;
        return { error: "Forbidden: deleting projects requires ADMIN_API_KEY or staff session" };
      }

      const [existing] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, params.id))
        .limit(1);
      if (!existing) {
        set.status = 404;
        return { error: "Project not found" };
      }

      await deleteProjectData(params.id);
      return { deleted: true };
    },
    {
      params: t.Object({ id: t.String({ format: "uuid" }) }),
    },
  )

  .put(
    "/:id/rate-limit",
    async ({ params, body, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;

      // Validate the project exists first — returning 404 on a missing
      // project is clearer than a silent update of zero rows.
      const [existing] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, params.id))
        .limit(1);
      if (!existing || !assertResourceProject(existing.id, scope.projectId, scope.admin)) {
        set.status = 404;
        return { error: "Project not found" };
      }

      // Build the patch. `rateLimit: null` and `rateLimitWindowMs: null`
      // are both sentinel "clear" values — the operator uses either to
      // revert to the global path-based defaults. Undefined fields are
      // ignored so the endpoint is patch-style.
      const patch: { rateLimit?: number | null; rateLimitWindowMs?: number | null } = {};
      if (body.rateLimit !== undefined) patch.rateLimit = body.rateLimit;
      if (body.rateLimitWindowMs !== undefined) patch.rateLimitWindowMs = body.rateLimitWindowMs;

      const [updated] = await db
        .update(projects)
        .set(patch)
        .where(eq(projects.id, params.id))
        .returning({
          id: projects.id,
          name: projects.name,
          slug: projects.slug,
          rateLimit: projects.rateLimit,
          rateLimitWindowMs: projects.rateLimitWindowMs,
        });

      // Bust the in-process rate-limiter cache so the new limit takes
      // effect immediately rather than waiting up to 60s for natural
      // expiry. Best-effort: the cache is a module-level Map and the
      // import is deferred so tests / non-server contexts don't crash.
      try {
        const mod = await import("../middleware/rate-limiter.js");
        if (typeof mod.invalidateProjectRateLimitCache === "function") {
          mod.invalidateProjectRateLimitCache(params.id);
        }
      } catch {
        // Cache is a soft optimisation — never fail the request if it's
        // unavailable (e.g. server context, edge runtime).
      }

      return { project: updated };
    },
    {
      params: t.Object({ id: t.String({ format: "uuid" }) }),
      body: t.Object({
        // null = clear override and revert to global default.
        // Undefined = leave the existing value alone.
        rateLimit: t.Optional(t.Union([t.Integer({ minimum: 1, maximum: 1_000_000 }), t.Null()])),
        // Minimum 1s to avoid sub-second windows that would create
        // excessive Redis churn; maximum 24h for sanity.
        rateLimitWindowMs: t.Optional(
          t.Union([t.Integer({ minimum: 1_000, maximum: 86_400_000 }), t.Null()]),
        ),
      }),
    },
  );
