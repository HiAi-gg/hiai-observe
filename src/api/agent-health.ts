/**
 * Agent Health API: summaries sent by `hiai-observe doctor --upload`.
 *
 * A rejected body can hold anything, so nothing from it gets into a reply or a log.
 */
import { Elysia, t } from "elysia";
import {
  MAX_UPLOAD_BYTES,
  type Upload,
  uploadSchema,
} from "../../packages/hiai-observe/src/doctor/contract.js";
import { logger } from "../lib/logger.js";
import { parseLimit, parseOffset } from "../lib/pagination.js";
import { applyScope, assertResourceProject, isScope } from "../lib/project-scope.js";
import { bodyErrorResponse, readBody } from "../lib/request-body.js";
import {
  environmentProject,
  getScan,
  listEnvironments,
  listScans,
  storeScan,
} from "../store/agent-health.js";

/** A scan from the future would hide all later ones, so allow only a small clock error. */
const MAX_CLOCK_SKEW_MS = 10 * 60_000;

const uuid = t.String({ format: "uuid" });
const params = t.Object({ id: uuid });
const page = {
  projectId: t.Optional(uuid),
  tenantId: t.Optional(t.String()),
  limit: t.Optional(t.String()),
  offset: t.Optional(t.String()),
};

type Parsed = { summary: Upload } | { error: string; status: number; at?: string[] };

async function parseSummary(request: Request): Promise<Parsed> {
  let body: unknown;
  try {
    const bytes = await readBody(request, MAX_UPLOAD_BYTES);
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    const known = bodyErrorResponse(error);
    // The message of an unsupported encoding repeats a header, so it stays out.
    if (known?.status === 413) return { error: "Payload too large", status: 413 };
    if (known) return { error: "Unsupported Content-Encoding", status: 415 };
    return { error: "The body is not valid JSON", status: 400 };
  }
  const parsed = uploadSchema.safeParse(body);
  if (!parsed.success) {
    // Paths hold only names from the schema. Zod keeps unknown names in the message.
    const at = [...new Set(parsed.error.issues.map(({ path }) => path.join(".") || "body"))];
    return { error: "The summary does not match the contract", status: 400, at: at.slice(0, 10) };
  }
  if (Date.parse(parsed.data.scannedAt) > Date.now() + MAX_CLOCK_SKEW_MS) {
    return { error: "The scan time is in the future", status: 400, at: ["scannedAt"] };
  }
  return { summary: parsed.data };
}

/** Database errors quote the query with its values, so log only the code. */
function errorCode(error: unknown): string {
  for (let current = error; current instanceof Error; current = current.cause) {
    const { code } = current as Error & { code?: unknown };
    if (typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code)) return code;
  }
  return "unknown";
}

export const agentHealthRoutes = new Elysia({ prefix: "/api/agent-health" })

  .post(
    "/scans",
    async ({ request, query, set }) => {
      const scope = await applyScope({ request, query, set });
      if (!isScope(scope)) return scope;
      if (!scope.projectId) {
        set.status = 400;
        return { error: "projectId is required with an admin key" };
      }
      const parsed = await parseSummary(request);
      if ("error" in parsed) {
        const { status, ...reply } = parsed;
        set.status = status;
        return reply;
      }
      try {
        const result = await storeScan(scope.projectId, parsed.summary);
        switch (result.status) {
          case "no-project":
            set.status = 404;
            return { error: "Project not found" };
          case "conflict":
            set.status = 409;
            return { error: "Another summary with this scanId exists" };
          case "created":
            set.status = 201;
        }
        return { id: result.id, duplicate: result.status === "duplicate" };
      } catch (error) {
        logger.error("Agent Health summary was not stored", { code: errorCode(error) });
        set.status = 503;
        return { error: "The summary was not stored. Try again later" };
      }
    },
    { parse: "none", query: t.Object({ projectId: page.projectId, tenantId: page.tenantId }) },
  )

  .get(
    "/environments",
    async ({ request, query, set }) => {
      const scope = await applyScope({ request, query, set });
      if (!isScope(scope)) return scope;
      const limit = parseLimit(query.limit);
      const offset = parseOffset(query.offset);
      return { ...(await listEnvironments(scope.projectId, limit, offset)), limit, offset };
    },
    { query: t.Object(page) },
  )

  .get(
    "/environments/:id/scans",
    async ({ request, params, query, set }) => {
      const scope = await applyScope({ request, query, set });
      if (!isScope(scope)) return scope;
      const owner = await environmentProject(params.id);
      if (!assertResourceProject(owner, scope.projectId, scope.admin) || !owner) {
        set.status = 404;
        return { error: "Environment not found" };
      }
      const limit = parseLimit(query.limit);
      const offset = parseOffset(query.offset);
      const time = (value?: string) => (value ? new Date(value) : undefined);
      const range = { from: time(query.from), to: time(query.to) };
      return { ...(await listScans(params.id, { ...range, limit, offset })), limit, offset };
    },
    {
      params,
      query: t.Object({
        ...page,
        from: t.Optional(t.String({ format: "date-time" })),
        to: t.Optional(t.String({ format: "date-time" })),
      }),
    },
  )

  .get(
    "/scans/:id",
    async ({ request, params, query, set }) => {
      const scope = await applyScope({ request, query, set });
      if (!isScope(scope)) return scope;
      const scan = await getScan(params.id);
      if (!scan || !assertResourceProject(scan.projectId, scope.projectId, scope.admin)) {
        set.status = 404;
        return { error: "Scan not found" };
      }
      return scan;
    },
    { params, query: t.Object({ projectId: page.projectId, tenantId: page.tenantId }) },
  );
