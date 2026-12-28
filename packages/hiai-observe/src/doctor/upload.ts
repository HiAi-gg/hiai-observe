/** `doctor --upload`: reduces a report to codes and counts, and sends it. */
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { HiaiClient, HiaiError } from "../client.js";
import { DOCTOR_CODES, OBSERVE_CODES, UNKNOWN_CODE } from "./codes.js";
import { MAX_UPLOAD_FINDINGS, type Upload, type UploadCoverage } from "./contract.js";
import type { Component, Filter, Report } from "./types.js";

/** Its message is fixed text that is safe to print. */
export class UploadError extends Error {}

export interface UploadOptions {
  environment: string;
  root?: string;
  cwd: string;
  home: string;
  env: Record<string, string | undefined>;
}

const COMPONENT: Record<Filter, Component> = { mcp: "mcp", skills: "skill", plugins: "plugin" };

/**
 * The private key of an environment. It never leaves this machine. Without it, nobody
 * can guess names from the hashes, and a new key starts a new history.
 */
function environmentKey({ environment, home, cwd, env }: UploadOptions): string {
  const config = env.XDG_CONFIG_HOME ? resolve(cwd, env.XDG_CONFIG_HOME) : join(home, ".config");
  const folder = join(config, "hiai-observe", "agent-health");
  const file = join(folder, `${environment}.key`);
  let key: string;
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(file, `${randomBytes(32).toString("hex")}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw new UploadError("The private key of this environment could not be saved.");
    }
  }
  try {
    key = readFileSync(file, "utf8").trim();
  } catch {
    throw new UploadError("The private key of this environment could not be read.");
  }
  if (!/^[0-9a-f]{64}$/.test(key)) {
    throw new UploadError(
      "The private key of this environment is damaged. Delete it to start over.",
    );
  }
  return key;
}

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

export function toUpload(report: Report, options: UploadOptions, key: string): Upload {
  const { environment, root, cwd, home, env } = options;
  const hash = (...parts: unknown[]) =>
    createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex").slice(0, 32);
  const folders =
    root === undefined
      ? [home, cwd, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR].map(
          (path) => path && real(resolve(cwd, path)),
        )
      : [real(resolve(cwd, root))];
  const scopeId = `scope_${hash("scope", report.coverage.mode, folders)}`;

  const coverage = new Map<string, UploadCoverage>();
  const cover = (item: Omit<UploadCoverage, "count">) => {
    const id = JSON.stringify(item);
    const known = coverage.get(id);
    if (known) known.count++;
    else coverage.set(id, { ...item, count: 1 });
  };
  for (const { client, component, result, reason } of report.coverage.checks) {
    cover({ client, component, result, ...(reason && { reason }) });
  }
  for (const [filter, component] of Object.entries(COMPONENT) as Array<[Filter, Component]>) {
    if (!report.coverage.filters.includes(filter)) {
      cover({ component, result: "skipped", reason: "not-requested" });
    }
  }

  const { checked, critical, errors, warnings, info } = report.summary;
  return {
    schemaVersion: 1,
    scanId: report.scanId,
    scannedAt: report.scannedAt,
    scannerVersion: report.scannerVersion,
    environment,
    scopeId,
    coverage: [...coverage.values()],
    summary: { checked, critical, errors, warnings, info },
    findings: report.findings.map(
      ({ code, severity, client, component, scope, source, id, detail = "" }) => ({
        code:
          Object.hasOwn(OBSERVE_CODES, code) || Object.hasOwn(DOCTOR_CODES, code)
            ? code
            : UNKNOWN_CODE,
        severity,
        client,
        component,
        fingerprint: hash("finding", scopeId, code, client, component, scope, source, id, detail),
      }),
    ),
  };
}

const LOOPBACK = /^(?:localhost|.+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;

function serverUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UploadError("HIAI_OBSERVE_URL is not a valid URL.");
  }
  if (url.protocol === "https:") return value;
  if (url.protocol === "http:" && LOOPBACK.test(url.hostname)) return value;
  throw new UploadError("HIAI_OBSERVE_URL must use https, unless the server is on this machine.");
}

/** Server replies are not shown, because they are not under our control. */
const STATUS: Record<number, string> = {
  400: "The server rejected the summary. Update Observe and this command to the same version.",
  401: "The server did not accept HIAI_OBSERVE_API_KEY.",
  403: "This key may not send data. Use a project key with write access.",
  404: "This server has no Agent Health. Update Observe.",
  409: "The server already has another summary with this scan ID.",
  413: "The summary is too large for the server.",
  429: "The server received too many requests. Try again in a minute.",
};

/** Sends the summary. Throws `UploadError` if the server did not store it. */
export async function upload(report: Report, options: UploadOptions): Promise<void> {
  const baseUrl = serverUrl(options.env.HIAI_OBSERVE_URL || "http://localhost:8001");
  const apiKey = options.env.HIAI_OBSERVE_API_KEY;
  if (!apiKey) throw new UploadError("Set HIAI_OBSERVE_API_KEY to a project key.");
  if (report.findings.length > MAX_UPLOAD_FINDINGS) {
    throw new UploadError(`More than ${MAX_UPLOAD_FINDINGS} findings cannot be sent.`);
  }
  const client = new HiaiClient({
    baseUrl,
    apiKey,
    // A redirect would take the key to another address.
    fetch: ((input: string, init?: RequestInit) =>
      fetch(input, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      })) as typeof fetch,
  });
  const summary = toUpload(report, options, environmentKey(options));
  try {
    await client.agentHealth.upload(summary);
  } catch (error) {
    if (error instanceof HiaiError) {
      throw new UploadError(STATUS[error.status] ?? `The server answered with ${error.status}.`);
    }
    throw new UploadError("The server could not be reached.");
  }
}
