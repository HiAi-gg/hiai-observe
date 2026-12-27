import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { Elysia, t } from "elysia";
import { z } from "zod";
import { groupEvent, groupEventInTransaction } from "../ingestion/grouper.js";
import { parseEnvelopeItems, readEnvelope } from "../ingestion/sentry-envelope.js";
import type { SentryEvent } from "../ingestion/sentry-parser.js";
import { extractBreadcrumbs, parseSentryEvent } from "../ingestion/sentry-parser.js";
import { lookupProject, resolveApiKey } from "../lib/auth.js";
import { ingestAuthorization } from "../lib/auth-key.js";
import { checkWriteAccess } from "../lib/rbac.js";
import { bodyErrorResponse, readBody } from "../lib/request-body.js";
import { scopedSentryProject } from "../lib/sentry-ingest-credential.js";
import { db } from "../store/db.js";
import { insertLogs } from "../store/logs.js";
import { events, issues, sentryIngestReceipts } from "../store/schema.js";
import { insertTraces } from "../store/traces.js";

const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5MB
const MAX_CONTEXT_BYTES = 64 * 1024; // 64KB hard cap on stored per-event context jsonb
const MAX_BREADCRUMBS_STORED = 50;
const MAX_STACK_FRAMES_STORED = 50;
const MAX_TAG_VALUES = 50;
const MAX_TAG_KEY_LEN = 200;
const MAX_TAG_VAL_LEN = 500;
const MAX_USER_FIELDS = 4;
const MAX_USER_FIELD_LEN = 500;

const sentryEventSchema = z
  .object({})
  .passthrough()
  .refine((val) => Object.keys(val).length > 0, "Event body must not be empty");

/**
 * Build a small, sanitized context object for storage.
 *
 * The raw Sentry payload can be huge (huge stack frames, huge breadcrumbs,
 * huge user/extra blobs). Storing the whole payload in `events.context` is
 * an unbounded-storage DoS vector. We trim aggressively and then enforce a
 * hard byte cap on the resulting JSON.
 *
 * Triage-relevant fields kept: tags, extra, user, contexts, release,
 * environment, server_name, the last N breadcrumbs, and the last N stack
 * frames from the first exception value.
 */
function buildEventContext(
  parsed: ReturnType<typeof parseSentryEvent>,
): Record<string, unknown> | null {
  const raw = parsed.rawPayload ?? {};

  // Truncate tags: cap count, key length, value length, and value type
  const safeTags: Record<string, string> = {};
  let tagCount = 0;
  for (const [k, v] of Object.entries(parsed.tags ?? {})) {
    if (tagCount >= MAX_TAG_VALUES) break;
    if (typeof k !== "string" || k.length === 0 || k.length > MAX_TAG_KEY_LEN) continue;
    const sv = typeof v === "string" ? v : v == null ? "" : String(v);
    safeTags[k] = sv.length > MAX_TAG_VAL_LEN ? sv.slice(0, MAX_TAG_VAL_LEN) : sv;
    tagCount++;
  }

  // Cap user fields (PII) — keep only id/email/username/ip_address, length-bounded
  let safeUser: Record<string, string> | null = null;
  if (raw.user && typeof raw.user === "object") {
    const u = raw.user as Record<string, unknown>;
    const candidates: Array<[string, unknown]> = [
      ["id", u.id],
      ["email", u.email],
      ["username", u.username],
      ["ip_address", u.ip_address],
    ];
    const out: Record<string, string> = {};
    let n = 0;
    for (const [k, v] of candidates) {
      if (n >= MAX_USER_FIELDS) break;
      if (v == null) continue;
      const sv = typeof v === "string" ? v : String(v);
      out[k] = sv.length > MAX_USER_FIELD_LEN ? sv.slice(0, MAX_USER_FIELD_LEN) : sv;
      n++;
    }
    if (Object.keys(out).length > 0) safeUser = out;
  }

  // Keep last N breadcrumbs (most recent are most useful for triage)
  const crumbs = extractBreadcrumbs(raw.breadcrumbs);
  const trimmedCrumbs = crumbs.slice(-MAX_BREADCRUMBS_STORED).map((c) => ({
    type: typeof c?.type === "string" ? c.type : "default",
    category: typeof c?.category === "string" ? c.category : "",
    message: typeof c?.message === "string" ? c.message : "",
    timestamp: typeof c?.timestamp === "number" ? c.timestamp : null,
  }));

  // Keep last N stack frames from the first exception (most recent frame = origin)
  const firstExc = raw.exception?.values?.[0];
  const frames = Array.isArray(firstExc?.stacktrace?.frames) ? firstExc.stacktrace.frames : [];
  const trimmedFrames = frames.slice(-MAX_STACK_FRAMES_STORED).map((f) => ({
    filename: typeof f?.filename === "string" ? f.filename : "<unknown>",
    function: typeof f?.function === "string" ? f.function : "<unknown>",
    lineno: typeof f?.lineno === "number" ? f.lineno : undefined,
    colno: typeof f?.colno === "number" ? f.colno : undefined,
    in_app: typeof f?.in_app === "boolean" ? f.in_app : undefined,
  }));

  // Build the trimmed context. Only include non-empty sections.
  const context: Record<string, unknown> = {};
  if (Object.keys(safeTags).length > 0) context.tags = safeTags;
  if (safeUser) context.user = safeUser;
  if (raw.extra && typeof raw.extra === "object" && Object.keys(raw.extra as object).length > 0) {
    context.extra = raw.extra;
  }
  if (
    raw.contexts &&
    typeof raw.contexts === "object" &&
    Object.keys(raw.contexts as object).length > 0
  ) {
    context.contexts = raw.contexts;
  }
  if (typeof raw.release === "string") context.release = raw.release.slice(0, 200);
  if (typeof raw.environment === "string") context.environment = raw.environment.slice(0, 200);
  if (typeof raw.server_name === "string") context.server_name = raw.server_name.slice(0, 200);
  if (trimmedCrumbs.length > 0) context.breadcrumbs = trimmedCrumbs;
  if (trimmedFrames.length > 0) context.frames = trimmedFrames;

  if (Object.keys(context).length === 0) return null;

  // Hard byte cap: if serialized JSON still exceeds the cap, drop optional
  // sections in order (extra, contexts, breadcrumbs, frames) until it fits.
  const sections: Array<keyof typeof context> = [
    "extra",
    "contexts",
    "breadcrumbs",
    "frames",
    "user",
    "tags",
  ];
  let current: Record<string, unknown> = context;
  for (let i = 0; i <= sections.length; i++) {
    const serialized = JSON.stringify(current);
    if (serialized.length <= MAX_CONTEXT_BYTES) {
      return serialized.length > 0 ? current : null;
    }
    const nextSection = sections[i];
    if (nextSection && nextSection in current) {
      const copy: Record<string, unknown> = { ...current };
      delete copy[nextSection as string];
      current = copy;
    } else {
      break;
    }
  }

  // Still over cap — store nothing rather than blow the storage budget.
  return null;
}

async function authorizeProject(authHeader: string | undefined): Promise<string | null> {
  const parsed = resolveApiKey(authHeader);
  if (!parsed) return null;

  const project = await lookupProject(parsed.apiKey);
  return project?.projectId ?? null;
}

/**
 * Sentry SDKs require a numeric project id in the DSN, while Observe projects
 * have UUIDs. The key already identifies exactly one project, so a numeric
 * path segment means "the project this key belongs to". A UUID must match.
 */
function matchesProject(pathId: string, projectId: string): boolean {
  return pathId === projectId || /^\d{1,20}$/.test(pathId);
}

const explicitSentryLevel = z.enum(["fatal", "error", "warning", "log", "info", "debug"]);

type ParsedEvent = ReturnType<typeof parseSentryEvent>;

function storedEvent(
  projectId: string,
  issueId: string,
  parsed: ParsedEvent,
  level = parsed.type === "exception" ? "error" : "info",
): typeof events.$inferInsert {
  return {
    issueId,
    projectId,
    message: parsed.message,
    exceptionType: parsed.exception?.type ?? null,
    stackTrace: parsed.exception?.stacktrace ? JSON.stringify(parsed.exception.stacktrace) : null,
    level,
    tags: Object.keys(parsed.tags).length > 0 ? parsed.tags : null,
    context: buildEventContext(parsed),
    fingerprint: parsed.eventId,
    sdk: parsed.sdk ? `${parsed.sdk.name}@${parsed.sdk.version}` : null,
  };
}

async function ingestEvent(projectId: string, parsed: ParsedEvent) {
  const { issueId } = await groupEvent(projectId, parsed);
  const level = explicitSentryLevel.safeParse(parsed.rawPayload.level);
  await db
    .insert(events)
    .values(storedEvent(projectId, issueId, parsed, level.success ? level.data : undefined));
  return { id: parsed.eventId };
}

const eventIdPattern = /^[0-9a-f]{32}$/;

function receiptScope(projectId: string, eventId: string) {
  return and(
    eq(sentryIngestReceipts.projectId, projectId),
    eq(sentryIngestReceipts.eventId, eventId),
  );
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function ingestEventOnce(projectId: string, eventId: string, raw: SentryEvent) {
  const requestedHash = createHash("sha256").update(stableJson(raw)).digest("hex");
  return db.transaction(async (tx) => {
    const [claimed] = await tx
      .insert(sentryIngestReceipts)
      .values({ projectId, eventId, payloadSha256: requestedHash })
      .onConflictDoNothing()
      .returning({ payloadSha256: sentryIngestReceipts.payloadSha256 });
    if (!claimed) {
      // The uniqueness check waits for a concurrent claim to commit or roll back.
      // Under READ COMMITTED this subsequent SELECT sees the committed receipt.
      const [receipt] = await tx
        .select({ payloadSha256: sentryIngestReceipts.payloadSha256 })
        .from(sentryIngestReceipts)
        .where(receiptScope(projectId, eventId))
        .limit(1);
      if (!receipt) throw new Error("Sentry ingestion receipt disappeared");
      return receipt.payloadSha256 === requestedHash
        ? { id: eventId, payloadSha256: requestedHash }
        : null;
    }
    const parsed = parseSentryEvent(raw);
    const { issueId } = await groupEventInTransaction(tx, projectId, parsed);
    const level = explicitSentryLevel.safeParse(raw.level);
    await tx
      .insert(events)
      .values(storedEvent(projectId, issueId, parsed, level.success ? level.data : undefined));
    return { id: eventId, payloadSha256: requestedHash };
  });
}

export const sentryIngestPlugin = new Elysia({ prefix: "/api" })
  .post(
    "/:projectId/store",
    async ({ headers, body, params, request, set }) => {
      const dedicatedProjectId = scopedSentryProject(request);
      const authorizedProjectId =
        dedicatedProjectId ?? (await authorizeProject(ingestAuthorization(request)));
      if (!authorizedProjectId) {
        set.status = 401;
        return { error: "Invalid API key" };
      }

      // CRITICAL: ensure URL projectId matches the authenticated project
      if (!matchesProject(params.projectId, authorizedProjectId)) {
        set.status = 403;
        return { error: "Project mismatch" };
      }
      if (dedicatedProjectId && !(await checkWriteAccess(dedicatedProjectId, request.method))) {
        set.headers["cache-control"] = "no-store";
        set.status = 403;
        return { error: "Forbidden: write access requires admin or member role" };
      }

      // Body size guard (Elysia body parser already consumed, check serialized size)
      const rawStr = JSON.stringify(body);
      if (rawStr.length > MAX_BODY_BYTES) {
        set.status = 413;
        return { error: "Payload too large", detail: "Max size: 5MB" };
      }

      const result = sentryEventSchema.safeParse(body);
      if (!result.success) {
        set.status = 400;
        return { error: "Invalid event body", detail: JSON.stringify(result.error.issues) };
      }

      const raw = body as SentryEvent;
      const idempotencyKey = headers["idempotency-key"];
      if (dedicatedProjectId && idempotencyKey === undefined) {
        set.headers["cache-control"] = "no-store";
        set.status = 400;
        return { error: "Idempotency-Key is required for scoped intake" };
      }
      if (idempotencyKey !== undefined) {
        set.headers["cache-control"] = "no-store";
        if (!eventIdPattern.test(idempotencyKey) || raw.event_id !== idempotencyKey) {
          set.status = 400;
          return { error: "Idempotency-Key must match the lowercase 32-hex event_id" };
        }
        const receipt = await ingestEventOnce(authorizedProjectId, idempotencyKey, raw);
        if (!receipt) {
          set.status = 409;
          return { error: "Idempotency-Key payload mismatch" };
        }
        return receipt;
      }
      const parsed = parseSentryEvent(raw);
      const insertResult = await ingestEvent(authorizedProjectId, parsed);

      return insertResult;
    },
    {
      params: t.Object({ projectId: t.String() }),
      body: t.Any(),
    },
  )
  .get(
    "/:projectId/store/receipts/:eventId",
    async ({ headers, params, request, set }) => {
      set.headers["cache-control"] = "no-store";
      const projectId =
        scopedSentryProject(request) ?? (await authorizeProject(headers.authorization));
      if (!projectId) {
        set.status = 401;
        return { error: "Invalid API key" };
      }
      if (projectId !== params.projectId) {
        set.status = 403;
        return { error: "Project mismatch" };
      }
      if (!eventIdPattern.test(params.eventId)) {
        set.status = 400;
        return { error: "Invalid event_id" };
      }
      const [receipt] = await db
        .select({ payloadSha256: sentryIngestReceipts.payloadSha256 })
        .from(sentryIngestReceipts)
        .where(receiptScope(projectId, params.eventId))
        .limit(1);
      if (!receipt) {
        set.status = 404;
        return { error: "Receipt not found" };
      }
      return { id: params.eventId, payloadSha256: receipt.payloadSha256 };
    },
    { params: t.Object({ projectId: t.String(), eventId: t.String() }) },
  )
  .patch(
    "/:projectId/store/receipts/:eventId/recovery",
    async ({ params, body, request, set }) => {
      set.headers["cache-control"] = "no-store";
      const projectId = scopedSentryProject(request);
      if (!projectId || projectId !== params.projectId) {
        set.status = 403;
        return { error: "Capacity recovery access denied" };
      }
      const observedAt = Date.parse(body.observedAt);
      const now = Date.now();
      if (!Number.isFinite(observedAt) || observedAt > now || now - observedAt > 900_000) {
        set.status = 400;
        return { error: "Recovery observation is not fresh" };
      }
      const result = await db.transaction(async (tx) => {
        const [event] = await tx
          .select({ issueId: events.issueId, tags: events.tags })
          .from(sentryIngestReceipts)
          .innerJoin(
            events,
            and(eq(events.projectId, projectId), eq(events.fingerprint, params.eventId)),
          )
          .where(
            and(
              receiptScope(projectId, params.eventId),
              eq(sentryIngestReceipts.payloadSha256, body.payloadSha256),
            ),
          )
          .limit(1);
        if (!event?.issueId || event.tags?.service !== "hiai-capacity") return "missing";
        const { node, mount, condition } = event.tags;
        if (!node || !mount || !["DISK_CRITICAL", "INODES_CRITICAL"].includes(condition ?? ""))
          return "missing";
        const [issue] = await tx
          .select()
          .from(issues)
          .where(and(eq(issues.id, event.issueId), eq(issues.projectId, projectId)))
          .limit(1)
          .for("update");
        if (!issue || issue.fingerprint !== ["hiai-capacity-v1", node, mount, condition].join("::"))
          return "missing";
        const latest = await tx
          .select({ eventId: events.fingerprint })
          .from(events)
          .where(and(eq(events.projectId, projectId), eq(events.issueId, issue.id)))
          .orderBy(desc(events.createdAt))
          .limit(2);
        if (
          latest[0]?.eventId !== params.eventId ||
          latest[1]?.eventId === params.eventId ||
          observedAt <= issue.lastSeen.getTime() ||
          issue.status === "ignored"
        )
          return "conflict";
        if (issue.status !== "resolved") {
          await tx.update(issues).set({ status: "resolved" }).where(eq(issues.id, issue.id));
        }
        return { id: issue.id, status: "resolved" as const };
      });
      if (typeof result === "object") return result;
      set.status = result === "missing" ? 404 : 409;
      return {
        error: result === "missing" ? "Capacity receipt not found" : "Capacity episode changed",
      };
    },
    {
      params: t.Object({
        projectId: t.String({ format: "uuid" }),
        eventId: t.String({ pattern: "^[a-f0-9]{32}$" }),
      }),
      body: t.Object({
        observedAt: t.String({ format: "date-time" }),
        payloadSha256: t.String({ pattern: "^[a-f0-9]{64}$" }),
      }),
    },
  )
  .post(
    "/:projectId/envelope",
    async ({ params, request, set }) => {
      const authorizedProjectId = await authorizeProject(ingestAuthorization(request));
      if (!authorizedProjectId) {
        set.status = 401;
        return { error: "Invalid API key" };
      }
      if (!matchesProject(params.projectId, authorizedProjectId)) {
        set.status = 403;
        return { error: "Project mismatch" };
      }

      let body: Uint8Array;
      try {
        body = await readBody(request, MAX_BODY_BYTES);
      } catch (err) {
        const failure = bodyErrorResponse(err);
        if (!failure) throw err;
        set.status = failure.status;
        return { error: failure.error };
      }

      const envelope = readEnvelope(body);
      if (!envelope) {
        set.status = 400;
        return { error: "Invalid envelope" };
      }

      const {
        events: parsedEvents,
        spans,
        logs,
      } = parseEnvelopeItems(authorizedProjectId, envelope);
      const results = [];
      for (const parsed of parsedEvents) {
        results.push(await ingestEvent(authorizedProjectId, parsed));
      }
      if (spans.length > 0) await insertTraces(spans);
      if (logs.length > 0) await insertLogs(logs);

      // Sessions, client reports and other items need no storage. They still
      // get a 200: SDKs treat an error as a delivery failure.
      if (results.length === 0) return {};
      return results.length === 1 ? results[0] : results;
    },
    {
      // The body is read raw: SDKs send it compressed and with varying media types.
      parse: "none",
      params: t.Object({ projectId: t.String() }),
    },
  );
