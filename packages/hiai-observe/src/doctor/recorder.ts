import { DOCTOR_CODES, OBSERVE_CODES, type ObserveCode, UNKNOWN_DOCTOR_CODE } from "./codes.js";
import type { Check, Client, Component, Finding, Reason, Scope, Severity } from "./types.js";

export interface Place {
  client: Client;
  component: Component;
  scope: Scope;
  source: string;
}

/** Limits that say nothing about the health of a source that was asked for. */
const EXPECTED = new Set<Reason>(["native-format", "client-managed"]);
const RANK: Record<Severity, number> = { critical: 3, error: 2, warning: 1, info: 0 };

export const isComplete = (checks: Array<Pick<Check, "result" | "reason">>): boolean =>
  checks.every(
    ({ result, reason }) =>
      result === "checked" || result === "absent" || (reason && EXPECTED.has(reason)),
  );

/** A name from a file, or a placeholder if it could be a pasted secret. */
export function safeName(name: string, fallback: string): string {
  return /^[A-Za-z0-9_@][\w .@:/-]{0,63}$/.test(name) && !name.includes("://") ? name : fallback;
}

/** People paste tokens where a variable name belongs, so print only typical names. */
export function safeVariable(name: string): string {
  const typical = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name);
  return typical &&
    (name.includes("_") || name.length < 16) &&
    !/^(?:sk|ghp|gho|ho|xox\w)_/.test(name)
    ? name
    : "(unusual variable name, hidden)";
}

/** File names come from disk, so keep control characters out of the terminal. */
export const printable = (text: string): string => text.replace(/[\p{Cc}\p{Cf}]/gu, "?");

export class Recorder {
  readonly checks: Check[] = [];
  private readonly found = new Map<string, Finding>();

  get findings(): Finding[] {
    return [...this.found.values()].sort(
      (a, b) =>
        RANK[b.severity] - RANK[a.severity] ||
        a.source.localeCompare(b.source) ||
        a.code.localeCompare(b.code) ||
        a.id.localeCompare(b.id),
    );
  }

  check(place: Place, result: Check["result"], reason?: Reason): void {
    const { client, component, scope } = place;
    const source = printable(place.source);
    this.checks.push({ client, component, scope, source, result, ...(reason && { reason }) });
  }

  /** Record that a source could not be read. */
  missed(place: Place, reason: Reason | "absent"): void {
    if (reason === "absent") this.check(place, "absent");
    else this.check(place, reason === "unreadable" ? "failed" : "skipped", reason);
  }

  find(
    place: Place,
    code: ObserveCode,
    id: string,
    extra: { line?: number; detail?: string; severity?: Severity } = {},
  ): void {
    this.add(place, code, id, { ...OBSERVE_CODES[code], ...extra });
  }

  findDoctor(place: Place, code: string, id: string, severity: Severity): void {
    this.add(place, code, id, { severity, ...(DOCTOR_CODES[code] ?? UNKNOWN_DOCTOR_CODE) });
  }

  private add(
    place: Place,
    code: string,
    id: string,
    rest: Pick<Finding, "severity" | "explanation" | "action" | "line" | "detail">,
  ): void {
    const { client, component, scope } = place;
    const source = printable(place.source);
    const key = JSON.stringify([client, code, scope, source, id, rest.detail]);
    const known = this.found.get(key);
    if (known) {
      known.count++;
      if (RANK[rest.severity] > RANK[known.severity]) known.severity = rest.severity;
      return;
    }
    const finding = {
      code,
      client,
      component,
      scope,
      id: printable(id),
      source,
      count: 1,
      ...rest,
    };
    this.found.set(key, finding);
  }
}
