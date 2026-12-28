/** Runs the bundled Agent Plugins Doctor on a copy of a portable plugin. */
import { execFile } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join, posix } from "node:path";
import { z } from "zod";
import type { Reason, Severity } from "./types.js";

export const ENGINE_NAME = "@hiai-gg/agent-plugins-doctor";
const TIMEOUT_MS = 20_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export interface Engine {
  version: string;
  cli: string;
  timeoutMs?: number;
}

export interface Diagnostic {
  code: string;
  severity: Severity;
  /** Relative to the plugin, if the engine named a plausible one. */
  file?: string;
}

export type EngineResult = { ok: true; diagnostics: Diagnostic[] } | { ok: false; reason: Reason };

const replySchema = z.object({
  diagnostics: z
    .array(
      z.object({
        code: z.string().regex(/^DOC-\d{4}$/),
        severity: z.enum(["critical", "error", "warning", "info"]),
        file: z.string().nullish(),
      }),
    )
    .max(10_000),
  summary: z.object({}).loose(),
});

/** The engine installed with this package, never one from PATH. */
export function findEngine(): Engine | null {
  try {
    const manifest = createRequire(import.meta.url).resolve(`${ENGINE_NAME}/package.json`);
    const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
    const cli = join(dirname(manifest), "bin", "cli.js");
    accessSync(cli, constants.R_OK);
    return { version, cli };
  } catch {
    return null;
  }
}

/** Doctor needs Node, and this process can be Bun. */
function findNode(): string | null {
  if (!process.versions.bun) return process.execPath;
  const name = process.platform === "win32" ? "node.exe" : "node";
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

function relativeFile(file: string | null | undefined): string | undefined {
  if (!file) return undefined;
  const path = posix.normalize(file.replaceAll("\\", "/"));
  return path === "." || path.startsWith("../") || path === ".." || posix.isAbsolute(path)
    ? undefined
    : path;
}

export function runEngine(engine: Engine, copy: string, home: string): Promise<EngineResult> {
  const node = findNode();
  if (!node) return Promise.resolve({ ok: false, reason: "engine-missing" });
  // No inherited variables: they can hold keys, and the engine does not need them.
  const env: Record<string, string> = { HOME: home, NO_COLOR: "1" };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;

  return new Promise((resolve) => {
    execFile(
      node,
      [engine.cli, "check", copy, "--json"],
      {
        cwd: home,
        env,
        timeout: engine.timeoutMs ?? TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        killSignal: "SIGKILL",
        windowsHide: true,
      },
      (error, stdout) => {
        const failure = error as (Error & { code?: unknown; killed?: boolean }) | null;
        if (failure?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          return resolve({ ok: false, reason: "engine-invalid-reply" });
        }
        if (failure?.killed) return resolve({ ok: false, reason: "engine-timeout" });
        // 1 and 2 mean that the plugin has problems. Anything else is a failed run.
        const exit = failure ? failure.code : 0;
        if (exit !== 0 && exit !== 1 && exit !== 2) {
          return resolve({ ok: false, reason: "engine-failed" });
        }
        let reply: z.infer<typeof replySchema>;
        try {
          reply = replySchema.parse(JSON.parse(stdout));
        } catch {
          return resolve({ ok: false, reason: "engine-invalid-reply" });
        }
        const diagnostics = reply.diagnostics.map(({ code, severity, file }) => ({
          code,
          severity,
          file: relativeFile(file),
        }));
        const serious = diagnostics.some(
          (d) => d.severity === "error" || d.severity === "critical",
        );
        if (serious !== (exit !== 0)) {
          return resolve({ ok: false, reason: "engine-invalid-reply" });
        }
        // DOC-0000: one of the engine's own rules crashed.
        if (diagnostics.some((d) => d.code === "DOC-0000")) {
          return resolve({ ok: false, reason: "engine-failed" });
        }
        resolve({ ok: true, diagnostics });
      },
    );
  });
}
