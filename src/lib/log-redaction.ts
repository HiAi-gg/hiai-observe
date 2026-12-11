const redacted = "[REDACTED]";
const maxMessageLength = 64 * 1024;
const maxDepth = 12;
const maxEntries = 1000;

const privateKeyStart = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const privateKeyEnd = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;
const privateKeyBlock =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
const credentialsInUrl = /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@"'<>]+@/gi;
const authorizationValue = /\b(?:Bearer|Basic)[\t ]+[^\s,;"'<>]+/gi;
const cookieLine = /\b((?:Set-Cookie|Cookie)[\t ]*[:=][\t ]*)[^\r\n"']*/gi;
const environmentDump =
  /\b((?:process\.env|env(?:ironment)?|envVars|environmentVariables)[\t ]*[:=][\t ]*)[\[{][\s\S]*$/gi;
const queryValue = /([?&])([A-Za-z%][A-Za-z0-9_.%+-]{0,80})=([^&#\s"'<>]*)/g;
const nameValue =
  /(["']?)([A-Za-z][A-Za-z0-9_.%+-]{0,80})\1(\s*[:=]\s*)(?:\[REDACTED\]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&"'\]}]+)/g;
const knownToken =
  /\b(?:sk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[bpars]-[A-Za-z0-9-]{15,})\b/g;

function sensitiveKey(key: string): boolean {
  if (key.includes("%")) {
    try {
      key = decodeURIComponent(key);
    } catch {
      return false;
    }
  }
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return (
    /(?:authorization|cookie|apikey|password|passwd|passphrase|passwordconfirmation|passwordrepeat|credentials?|secret|privatekey|secretaccesskey|signingkey|servicekey|machinekey|webhookurl|token|dburl|databaseurl|redisurl|signature|bytesvalue)$/.test(
      normalized,
    ) ||
    /(?:^|[_.-])pass$/i.test(key) ||
    /^(?:(?:smtp|imap|pop3|redis|db)pass|auth|key|pat|env|environment|dotenv|processenv|configenv|envvars|envvariables|environmentvariables|sessionid)$/.test(
      normalized,
    )
  );
}

function redactText(message: string, depth: number): string {
  if (message.length > maxMessageLength || depth >= maxDepth) return redacted;
  const leading = message.trimStart();
  if (leading.startsWith("{") || leading.startsWith("[")) {
    try {
      return JSON.stringify(redactValue(JSON.parse(message), depth + 1));
    } catch {
      // Docker frames can contain a plain line that starts with a bracket.
    }
  }

  return message
    .replace(privateKeyBlock, redacted)
    .replace(environmentDump, `$1${redacted}`)
    .replace(cookieLine, `$1${redacted}`)
    .replace(authorizationValue, redacted)
    .replace(credentialsInUrl, `$1${redacted}@`)
    .replace(queryValue, (match, prefix: string, key: string) =>
      sensitiveKey(key) ? `${prefix}${key}=${redacted}` : match,
    )
    .replace(knownToken, redacted)
    .replace(nameValue, (match, quote: string, key: string, separator: string) =>
      sensitiveKey(key) ? `${quote}${key}${quote}${separator}${quote}${redacted}${quote}` : match,
    );
}

function redactValue(value: unknown, depth: number): unknown {
  if (depth >= maxDepth) return redacted;
  if (typeof value === "string") return redactText(value, depth);
  if (typeof value === "bigint") return value.toString();
  if (!value || typeof value !== "object") return value;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return redacted;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) {
    if (value.length > maxEntries) return redacted;
    if (value.length === 2 && typeof value[0] === "string" && sensitiveKey(value[0]))
      return [value[0], redacted];
    return value.map((entry) => redactValue(entry, depth + 1));
  }

  if (value instanceof Error) {
    return {
      name: redactText(value.name, depth + 1),
      message: redactText(value.message, depth + 1),
    };
  }

  const row = value as Record<string, unknown>;
  const entries = Object.entries(row);
  if (entries.length > maxEntries) return redacted;
  const sensitiveAttribute = typeof row.key === "string" && sensitiveKey(row.key);
  const sensitiveCommand = typeof row.name === "string" && /^(?:auth|hello|acl)$/i.test(row.name);
  return Object.fromEntries(
    entries.map(([key, child]) => [
      redactText(key, depth + 1),
      sensitiveKey(key) ||
      (sensitiveAttribute && key === "value") ||
      (sensitiveCommand && key === "args")
        ? redacted
        : redactValue(child, depth + 1),
    ]),
  );
}

export function redactLogMessage(message: string): string {
  return redactText(message, 0);
}

export function redactLogPayload(value: unknown): unknown {
  return redactValue(value, 0);
}

/** Docker may deliver a PEM private key as separate log frames. */
export function createLogMessageRedactor(): (message: string) => string {
  let inPrivateKey = false;
  return (message) => {
    const begins = privateKeyStart.test(message);
    const ends = privateKeyEnd.test(message);
    if (inPrivateKey || (begins && !ends)) {
      inPrivateKey = !ends;
      return redacted;
    }
    return redactLogMessage(message);
  };
}

export function redactLogEntry<T extends { message: string; raw?: unknown }>(entry: T): T {
  return {
    ...entry,
    message: redactLogMessage(entry.message),
    ...(entry.raw === undefined ? {} : { raw: redactLogPayload(entry.raw) }),
  };
}
