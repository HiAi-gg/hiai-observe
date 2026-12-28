/** Shapes of the `doctor` JSON report, version 1. */

export type Severity = "critical" | "error" | "warning" | "info";
export type Client = "codex" | "claude-code" | "agent-plugins";
export type Component = "config" | "mcp" | "skill" | "plugin";
export type Scope = "user" | "project" | "root";
export type CheckResult = "checked" | "absent" | "unsupported" | "skipped" | "failed";
export type Filter = "skills" | "mcp" | "plugins";

/** Why a source was not checked in full. */
export type Reason =
  | "unreadable"
  | "broken-link"
  | "link-cycle"
  | "link-outside-root"
  | "protected-file"
  | "not-a-file"
  | "too-large"
  | "too-many-entries"
  | "client-managed"
  | "native-format"
  | "unsupported-version"
  | "engine-missing"
  | "engine-timeout"
  | "engine-failed"
  | "engine-invalid-reply";

export interface Check {
  client: Client;
  component: Component;
  scope: Scope;
  /** Relative to the root, or starting with `~` or `$CODEX_HOME`. */
  source: string;
  result: CheckResult;
  reason?: Reason;
}

export interface Finding {
  code: string;
  severity: Severity;
  client: Client;
  component: Component;
  scope: Scope;
  /** Server, skill or plugin name on this machine. */
  id: string;
  source: string;
  line?: number;
  /** Field or variable names. Never values. */
  detail?: string;
  /** How many times the same problem occurs in this source. */
  count: number;
  explanation: string;
  action: string;
}

export type Verdict = "nothing-to-check" | "ok" | "problems" | "incomplete";

export interface Report {
  schemaVersion: 1;
  scanId: string;
  scannedAt: string;
  scannerVersion: string;
  coverage: {
    mode: "default" | "root";
    filters: Filter[];
    complete: boolean;
    engine: { name: string; version: string } | null;
    checks: Check[];
  };
  summary: {
    verdict: Verdict;
    checked: number;
    critical: number;
    errors: number;
    warnings: number;
    info: number;
  };
  findings: Finding[];
}
