import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import { isSlowPattern } from "../lib/slow-pattern.js";
import { db } from "../store/db.js";
import { fingerprintRules, issues } from "../store/schema.js";
import type { ParsedEvent, StackFrame } from "./sentry-parser.js";

/** Sentry's placeholder for the grouping the server would have chosen. */
const DEFAULT_MARKER = /^\{\{\s*default\s*\}\}$/;

function defaultFingerprint(event: ParsedEvent, frame: StackFrame | undefined): string {
  if (!event.exception) return `message::${event.message ?? "unknown"}`;
  if (!frame) return event.exception.type;
  return [event.exception.type, frame.function, frame.filename].join("::");
}

/**
 * Build a fingerprint for issue grouping: exception type, function and file of
 * the innermost frame of the app's own code, which is where the error happened.
 * Sentry SDKs list frames from the oldest call to the newest. Without an
 * exception, the message is the fingerprint.
 */
export function buildFingerprint(event: ParsedEvent): string {
  const frames = event.exception?.stacktrace ?? [];
  const base = defaultFingerprint(event, frames.findLast((f) => f.inApp) ?? frames.at(-1));
  if (!event.fingerprint?.length) return base;
  return event.fingerprint
    .map((part) => (DEFAULT_MARKER.test(String(part)) ? base : String(part)))
    .join("::");
}

/** Versions up to 0.3.0 used the outermost frame, usually a shared request handler. */
export function legacyFingerprint(event: ParsedEvent): string | null {
  if (!event.exception || event.fingerprint?.length) return null;
  const frames = event.exception.stacktrace;
  return defaultFingerprint(event, frames.find((f) => f.inApp) ?? frames[0]);
}

const MAX_RULE_SUBJECT = 500;

export interface GroupingRule {
  id: string;
  pattern: string;
  groupBy: string | null;
}

/**
 * Fingerprint from the first project rule whose pattern matches the error text.
 * `type` puts every match of one exception type together, `stack` keeps the
 * default grouping apart per rule, and `message` groups by the matched text.
 */
export function ruleFingerprint(event: ParsedEvent, rules: GroupingRule[]): string | null {
  if (event.fingerprint?.length) return null;
  const { exception } = event;
  const subject = (
    exception ? `${exception.type}: ${exception.value}` : (event.message ?? "")
  ).slice(0, MAX_RULE_SUBJECT);
  for (const rule of rules) {
    if (isSlowPattern(rule.pattern)) continue;
    let match: RegExpExecArray | null;
    try {
      match = new RegExp(rule.pattern).exec(subject);
    } catch {
      continue;
    }
    if (!match) continue;
    const part =
      rule.groupBy === "type"
        ? (exception?.type ?? "message")
        : rule.groupBy === "stack"
          ? buildFingerprint(event)
          : match[0];
    return `rule::${rule.id}::${part}`;
  }
  return null;
}

function buildTitle(event: ParsedEvent): string {
  if (event.exception) {
    const value =
      event.exception.value.length > 120
        ? `${event.exception.value.slice(0, 120)}…`
        : event.exception.value;
    return `${event.exception.type}: ${value}`;
  }
  const msg = event.message ?? "Unknown error";
  return msg.length > 140 ? `${msg.slice(0, 140)}…` : msg;
}

type IngestTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function groupEvent(
  projectId: string,
  event: ParsedEvent,
): Promise<{ issueId: string; isNew: boolean }> {
  return db.transaction((tx) => groupEventInTransaction(tx, projectId, event));
}

export async function groupEventInTransaction(
  tx: IngestTransaction,
  projectId: string,
  event: ParsedEvent,
): Promise<{ issueId: string; isNew: boolean }> {
  const rules = await tx
    .select({
      id: fingerprintRules.id,
      pattern: fingerprintRules.pattern,
      groupBy: fingerprintRules.groupBy,
    })
    .from(fingerprintRules)
    .where(and(eq(fingerprintRules.projectId, projectId), eq(fingerprintRules.isActive, true)))
    .orderBy(asc(fingerprintRules.createdAt));
  const ruled = ruleFingerprint(event, rules);
  const fingerprint = ruled ?? buildFingerprint(event);

  // Two first events of one error can arrive together. Only one may create the issue.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${projectId}:${fingerprint}`}, 0))`,
  );

  const find = async (...conditions: SQL[]) => {
    const [row] = await tx
      .select({ id: issues.id, status: issues.status, metadata: issues.metadata })
      .from(issues)
      .where(and(eq(issues.projectId, projectId), ...conditions))
      .limit(1)
      .for("update");
    return row;
  };
  let existing = await find(eq(issues.fingerprint, fingerprint));
  const legacy = ruled ? null : legacyFingerprint(event);
  if (!existing && legacy && legacy !== fingerprint) {
    // An issue from before 0.3.1 keeps its history and status. The title must
    // match too, because the old grouping mixed different errors.
    existing = await find(eq(issues.fingerprint, legacy), eq(issues.title, buildTitle(event)));
  }

  if (existing) {
    // A resolved error that comes back is a regression. Ignored issues stay ignored.
    const reopened = existing.status === "resolved";
    const previous = existing.metadata ?? {};
    await tx
      .update(issues)
      .set({
        fingerprint,
        count: sql`${issues.count} + 1`,
        lastSeen: new Date(),
        ...(reopened ? { status: "unresolved" } : {}),
        metadata: {
          ...previous,
          lastMessage: event.message,
          lastEnvironment: event.environment,
          ...(reopened
            ? {
                reopenedAt: new Date().toISOString(),
                reopenCount: Number(previous.reopenCount ?? 0) + 1,
              }
            : {}),
        },
      })
      .where(eq(issues.id, existing.id));

    return { issueId: existing.id, isNew: false };
  }

  const title = buildTitle(event);

  const [inserted] = await tx
    .insert(issues)
    .values({
      projectId,
      title,
      type: event.type,
      fingerprint,
      status: "unresolved",
      count: 1,
      metadata: {
        lastMessage: event.message,
        lastEnvironment: event.environment,
      },
    })
    .returning({ id: issues.id });

  if (!inserted) throw new Error("Observe issue insert returned no row");
  return { issueId: inserted.id, isNew: true };
}
