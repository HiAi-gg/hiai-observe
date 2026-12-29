/** Bounded, read-only file access that stays inside an explicit list of roots. */
import { constants, realpathSync } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { basename, isAbsolute, relative, sep } from "node:path";
import type { Reason } from "./types.js";

export const MAX_CONFIG_BYTES = 8 * 1024 * 1024;
export const MAX_SKILL_BYTES = 1024 * 1024;
export const MAX_ENTRIES = 500;

/** Files that hold credentials. They are never opened, even through a link. */
const PROTECTED =
  /^(?:\.env(?:\..*)?|\.netrc|\.npmrc|\.pgpass|\.git-credentials|\.?credentials(?:\..*)?|auth\.json|id_[a-z0-9]+|.*\.(?:pem|key|p12|pfx))$/i;

export type Outcome<T> = { ok: true; value: T } | { ok: false; reason: Reason | "absent" };

const fail = (reason: Reason | "absent") => ({ ok: false, reason }) as const;

function reasonOf(error: unknown): Reason | "absent" {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ENOTDIR") return "absent";
  if (code === "ELOOP") return "link-cycle";
  return "unreadable";
}

export function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export interface Entry {
  name: string;
  isLink: boolean;
  isDirectory: boolean;
}

export class Files {
  private readonly roots: string[] = [];

  /** The path itself may be a link: people keep their settings in other places. */
  allow(path: string): void {
    try {
      this.roots.push(realpathSync(path));
    } catch {
      // Absent or unreadable. Reading it reports which.
    }
  }

  async resolve(path: string): Promise<Outcome<string>> {
    let real: string;
    try {
      real = await realpath(path);
    } catch (error) {
      const reason = reasonOf(error);
      if (reason !== "absent") return fail(reason);
      const link = await lstat(path).catch(() => null);
      return fail(link?.isSymbolicLink() ? "broken-link" : "absent");
    }
    if (!this.roots.some((root) => isInside(root, real))) return fail("link-outside-root");
    return { ok: true, value: real };
  }

  async read(path: string, maxBytes: number): Promise<Outcome<string>> {
    const real = await this.resolve(path);
    if (!real.ok) return real;
    if (PROTECTED.test(basename(real.value))) return fail("protected-file");
    try {
      // Without O_NONBLOCK, opening a named pipe would wait forever.
      const file = await open(
        real.value,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
      );
      try {
        const stat = await file.stat();
        if (!stat.isFile()) return fail("not-a-file");
        if (stat.size > maxBytes) return fail("too-large");
        const buffer = Buffer.alloc(maxBytes + 1);
        let length = 0;
        while (length < buffer.length) {
          const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
          if (bytesRead === 0) break;
          length += bytesRead;
        }
        if (length > maxBytes) return fail("too-large");
        const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
          buffer.subarray(0, length),
        );
        return { ok: true, value: text };
      } finally {
        await file.close();
      }
    } catch (error) {
      return fail(reasonOf(error));
    }
  }

  /** Direct children, sorted. `truncated` tells that there were more than the limit. */
  async list(path: string): Promise<Outcome<{ entries: Entry[]; truncated: boolean }>> {
    const real = await this.resolve(path);
    if (!real.ok) return real;
    try {
      const entries: Entry[] = [];
      let truncated = false;
      for await (const entry of await opendir(real.value)) {
        if (entries.length === MAX_ENTRIES) {
          truncated = true;
          break;
        }
        entries.push({
          name: entry.name,
          isLink: entry.isSymbolicLink(),
          isDirectory: entry.isDirectory(),
        });
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : 1));
      return { ok: true, value: { entries, truncated } };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return fail("not-a-file");
      return fail(reasonOf(error));
    }
  }
}
