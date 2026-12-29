import codes from "./agent-health-codes.json";
import type { AgentHealthFinding, AgentHealthScan, AgentHealthSeverity } from "./api";

export const SEVERITIES: AgentHealthSeverity[] = ["critical", "error", "warning", "info"];

const NAMES: Record<string, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  "agent-plugins": "Agent Plugins",
  config: "Settings file",
  mcp: "MCP server",
  skill: "Skill",
  plugin: "Plugin",
};
export const nameOf = (id: string): string => NAMES[id] ?? id;

const REASONS: Record<string, string> = {
  unreadable: "no permission to read it",
  "broken-link": "the link points to nothing",
  "link-cycle": "the link points back to itself",
  "link-outside-root": "the link leaves the checked folders",
  "protected-file": "it can hold credentials, so it is never read",
  "not-a-file": "not a regular file or folder",
  "too-large": "the file is too large",
  "too-many-entries": "too many entries in one folder",
  "client-managed": "managed by the client itself",
  "native-format": "native plugin format, its rules are not checked",
  "unsupported-version": "the installed Doctor does not know this specification version",
  "engine-missing": "Agent Plugins Doctor or Node.js was not found",
  "engine-timeout": "Agent Plugins Doctor took too long",
  "engine-failed": "Agent Plugins Doctor failed",
  "engine-invalid-reply": "Agent Plugins Doctor gave an unusable reply",
  "not-requested": "not requested in this check",
};
export const reasonOf = (reason: string): string => REASONS[reason] ?? reason;

export function explain(code: string): { explanation: string; action: string } {
  const texts: Record<string, { explanation: string; action: string } | undefined> = codes;
  return (
    texts[code] ?? {
      explanation: "This dashboard does not know the code yet.",
      action: "Update Observe.",
    }
  );
}

export function describeChanges({ changes }: Pick<AgentHealthScan, "changes">): string {
  const { status, reopened, resolved, unverified } = changes;
  if (status === "baseline") return "First complete check";
  if (status === "no-baseline") return "Waiting for a complete check";
  if (status === "late") return "Arrived late, not compared";
  const parts = [
    changes.new && `${changes.new} new`,
    reopened && `${reopened} back`,
    resolved && `${resolved} fixed`,
    unverified && `${unverified} not confirmed`,
  ].filter(Boolean);
  return parts.join(", ") || "No changes";
}

export const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

const DAY = 86_400_000;
/** Old data only means that no new check arrived. */
export const isOld = (scannedAt: string, now = Date.now()): boolean =>
  now - Date.parse(scannedAt) > 7 * DAY;

export interface FindingGroup extends Omit<AgentHealthFinding, "fingerprint"> {
  count: number;
}

/** Observe does not know the names of objects, so equal rows are shown once with a count. */
export function groupFindings(findings: AgentHealthFinding[]): FindingGroup[] {
  const groups = new Map<string, FindingGroup>();
  for (const { code, severity, client, component, change = null } of findings) {
    const key = [code, severity, client, component, change].join();
    const known = groups.get(key);
    if (known) known.count++;
    else groups.set(key, { code, severity, client, component, change, count: 1 });
  }
  return [...groups.values()].sort(
    (a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
      Number(!a.change) - Number(!b.change) ||
      a.code.localeCompare(b.code),
  );
}

const FLAGS: Record<string, string> = {
  config: "--mcp",
  mcp: "--mcp",
  skill: "--skills",
  plugin: "--plugins",
};
/** Shows names and files, which only the checked machine knows. */
export const inspectCommand = (components: string[]): string =>
  ["npx @hiai-gg/hiai-observe doctor", ...new Set(components.map((c) => FLAGS[c]))]
    .filter(Boolean)
    .join(" ");

export const connectCommand = (server: string): string =>
  [
    `export HIAI_OBSERVE_URL=${server}`,
    "export HIAI_OBSERVE_API_KEY=<project key>",
    "npx @hiai-gg/hiai-observe doctor --upload --environment dev-01",
  ].join("\n");
