import type { Check, Client, Reason, Report, Verdict } from "./types.js";

const CLIENTS: Record<Client, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  "agent-plugins": "Agent Plugins",
};

const REASONS: Record<Reason, string> = {
  unreadable: "no permission to read it",
  "broken-link": "the link points to nothing",
  "link-cycle": "the link points back to itself",
  "link-outside-root": "the link leaves the checked folders",
  "protected-file": "it can hold credentials, so it is never read",
  "not-a-file": "not a regular file or folder",
  "too-large": "the file is too large",
  "too-many-entries": "only the first 500 entries were checked",
  "client-managed": "managed by the client itself",
  "native-format": "native plugin format, its rules are not checked",
  "unsupported-version": "the installed Doctor does not know this specification version",
  "engine-missing": "Agent Plugins Doctor or Node.js was not found",
  "engine-timeout": "Agent Plugins Doctor took too long",
  "engine-failed": "Agent Plugins Doctor failed",
  "engine-invalid-reply": "Agent Plugins Doctor gave an unusable reply",
};

const VERDICTS: Record<Verdict, string> = {
  "nothing-to-check": "Nothing to check: the listed places have no settings that doctor can check.",
  ok: "Checked, no errors.",
  problems: "Checked, errors found.",
  incomplete: "The check is incomplete. See the entries marked skipped, failed or unsupported.",
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function line({ client, component, source, result, reason }: Check): string {
  const why = reason ? ` (${REASONS[reason]})` : "";
  return `  ${result.padEnd(11)}  ${CLIENTS[client].padEnd(13)}  ${component.padEnd(6)}  ${source}${why}`;
}

export function formatReport({ coverage, summary, findings, scannerVersion }: Report): string {
  const lines = [
    `HiAi Observe doctor ${scannerVersion}`,
    "",
    "Sources:",
    ...coverage.checks.map(line),
  ];
  if (findings.length > 0) lines.push("", "Findings:");
  for (const finding of findings) {
    const { code, severity, client, id, source, detail, count, explanation, action } = finding;
    const where = finding.line ? `${source}:${finding.line}` : source;
    const extra = `${detail ? ` [${detail}]` : ""}${count > 1 ? ` ×${count}` : ""}`;
    lines.push(
      `  ${severity.toUpperCase().padEnd(8)}  ${code}  ${CLIENTS[client]}: ${id}  ${where}`,
      `            ${explanation}${extra}`,
      `            ${action}`,
    );
  }
  const { critical, errors, warnings, info } = summary;
  lines.push(
    "",
    VERDICTS[summary.verdict],
    [
      `${summary.checked} checked`,
      `${critical} critical`,
      plural(errors, "error"),
      plural(warnings, "warning"),
      `${info} info`,
    ].join(", "),
  );
  if (summary.verdict === "nothing-to-check") {
    lines.push("This does not prove that no client is installed.");
  }
  return lines.join("\n");
}
