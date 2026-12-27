/**
 * Source map storage and lookup.
 *
 * Files live in sourcemaps/<projectId>/r-<release>/<file>.map, with the release
 * and the file name URL-encoded, so neither can leave the project directory.
 * Up to 0.3.0 each release had one file, sourcemaps/<projectId>/<release>.map;
 * those still work.
 */
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  AnyMap,
  originalPositionFor,
  type SourceMapInput,
  sourceContentFor,
  type TraceMap,
} from "@jridgewell/trace-mapping";
import type { ParsedEvent, StackFrame } from "../ingestion/sentry-parser.js";
import { logger } from "./logger.js";

const ROOT = join(process.cwd(), "sourcemaps");
const RELEASE_PREFIX = "r-";
const MAX_FILE_NAME = 250; // common file system limit is 255 bytes
export const MAX_FILES_PER_RELEASE = 1000;
const MAX_RELEASES = 50;
const CONTEXT_LINES = 5;
const MAX_LINE_LENGTH = 200;

/** Parsed maps are far larger than their files, and the container has 512 MB. */
const MAX_CACHED_BYTES = 20 * 1024 * 1024;
const LISTING_TTL_MS = 30_000;
const MAX_LISTINGS = 500;

export class SourceMapError extends Error {}

function encodeName(value: string): string {
  let encoded: string;
  try {
    encoded = encodeURIComponent(value);
  } catch {
    throw new SourceMapError("Name contains invalid characters");
  }
  if (encoded.length > MAX_FILE_NAME - RELEASE_PREFIX.length - 4) {
    throw new SourceMapError("Release or file name is too long");
  }
  return encoded;
}

const projectDir = (projectId: string) => join(ROOT, projectId);
const releaseDir = (projectId: string, release: string) =>
  join(projectDir(projectId), RELEASE_PREFIX + encodeName(release));
const legacyFile = (projectId: string, release: string) =>
  join(projectDir(projectId), `${release.replace(/[^a-zA-Z0-9._-]/g, "_")}.map`);

/** `~/assets/app.js.map?v=1` and `./assets/app.js` both name `assets/app.js`. */
export function normalizeMapName(name: string): string {
  return urlPath(name)
    .replace(/^(?:~|\.)?\/+/, "")
    .replace(/\.map$/, "");
}

function urlPath(location: string): string {
  return location
    .replace(/[?#].*$/, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "")
    .replaceAll("\\", "/");
}

async function list(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

const decodeFile = (file: string) => decodeURIComponent(file.slice(0, -".map".length));

/** Reject files that are not source maps before they fail silently on every error. */
function parseMap(content: string): SourceMapInput {
  let map: { version?: unknown; mappings?: unknown; sections?: unknown } | null;
  try {
    map = JSON.parse(content);
  } catch {
    throw new SourceMapError("File is not valid JSON");
  }
  if (
    Number(map?.version) !== 3 ||
    (typeof map?.mappings !== "string" && !Array.isArray(map?.sections))
  ) {
    throw new SourceMapError("File is not a version 3 source map");
  }
  return map as SourceMapInput;
}

export async function saveSourceMap(
  projectId: string,
  release: string,
  name: string,
  content: Buffer,
): Promise<string> {
  parseMap(content.toString("utf8"));
  const key = normalizeMapName(name);
  if (!key) throw new SourceMapError("File name is empty");
  const dir = releaseDir(projectId, release);
  const file = `${encodeName(key)}.map`;

  const existing = await list(dir);
  if (!existing.includes(file) && existing.length >= MAX_FILES_PER_RELEASE) {
    throw new SourceMapError(`A release can have at most ${MAX_FILES_PER_RELEASE} source maps`);
  }
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, file), content);
  forget(dir);
  if (existing.length === 0) await dropOldReleases(projectId);
  return key;
}

/** Keep the newest releases, so uploads from CI cannot fill the disk. */
async function dropOldReleases(projectId: string): Promise<void> {
  const root = projectDir(projectId);
  const dirs = (await list(root)).filter((name) => name.startsWith(RELEASE_PREFIX));
  if (dirs.length <= MAX_RELEASES) return;
  const aged = await Promise.all(
    dirs.map(async (name) => ({ name, time: (await stat(join(root, name))).mtimeMs })),
  );
  aged.sort((a, b) => b.time - a.time);
  for (const { name } of aged.slice(MAX_RELEASES)) {
    await rm(join(root, name), { recursive: true, force: true });
    forget(join(root, name));
  }
}

export interface StoredSourceMap {
  release: string;
  /** Null for the single unnamed file of a release uploaded before 0.3.1. */
  name: string | null;
}

export async function listSourceMaps(projectId: string): Promise<StoredSourceMap[]> {
  const root = projectDir(projectId);
  const found: StoredSourceMap[] = [];
  for (const entry of (await list(root)).sort()) {
    if (entry.endsWith(".map") && !entry.startsWith(RELEASE_PREFIX)) {
      found.push({ release: entry.slice(0, -".map".length), name: null });
    } else if (entry.startsWith(RELEASE_PREFIX)) {
      const release = decodeURIComponent(entry.slice(RELEASE_PREFIX.length));
      for (const file of (await list(join(root, entry))).sort()) {
        found.push({ release, name: decodeFile(file) });
      }
    }
  }
  return found;
}

/** Content of one map. Without a name, the release must have exactly one. */
export async function readSourceMap(
  projectId: string,
  release: string,
  name?: string,
): Promise<string | null> {
  const dir = releaseDir(projectId, release);
  const files = await list(dir);
  if (!name && files.length > 1) {
    throw new SourceMapError("This release has several source maps. Pass name.");
  }
  const file = name ? `${encodeName(normalizeMapName(name))}.map` : files[0];
  const path = file && files.includes(file) ? join(dir, file) : legacyFile(projectId, release);
  if (name && path === legacyFile(projectId, release)) return null;
  return readFile(path, "utf8").catch(() => null);
}

/** Delete every map of a release. */
export async function deleteSourceMaps(projectId: string, release: string): Promise<boolean> {
  let deleted = false;
  for (const path of [releaseDir(projectId, release), legacyFile(projectId, release)]) {
    if (!(await stat(path).catch(() => null))) continue;
    await rm(path, { recursive: true, force: true });
    forget(path);
    deleted = true;
  }
  return deleted;
}

// ── Lookup ──────────────────────────────────────────────────────────────

interface Listing {
  expires: number;
  names: string[];
  hasLegacy: boolean;
}

const listings = new Map<string, Listing>();
const parsed = new Map<string, { bytes: number; map: Promise<TraceMap | null> }>();

function forget(path: string): void {
  listings.delete(path);
  for (const key of parsed.keys()) if (key.startsWith(path)) parsed.delete(key);
}

async function listing(projectId: string, release: string): Promise<Listing> {
  const dir = releaseDir(projectId, release);
  const cached = listings.get(dir);
  if (cached && cached.expires > Date.now()) return cached;
  const fresh: Listing = {
    expires: Date.now() + LISTING_TTL_MS,
    names: (await list(dir)).map(decodeFile),
    hasLegacy: (await stat(legacyFile(projectId, release)).catch(() => null)) !== null,
  };
  // Clients choose the release name, so the number of entries needs a limit.
  if (listings.size >= MAX_LISTINGS) listings.clear();
  listings.set(dir, fresh);
  return fresh;
}

async function load(path: string): Promise<TraceMap | null> {
  const cached = parsed.get(path);
  if (cached) {
    parsed.delete(path);
    parsed.set(path, cached);
    return cached.map;
  }
  const entry = { bytes: 0, map: Promise.resolve<TraceMap | null>(null) };
  entry.map = readFile(path, "utf8")
    .then((content) => {
      entry.bytes = content.length;
      let total = [...parsed.values()].reduce((sum, item) => sum + item.bytes, 0);
      for (const [key, item] of parsed) {
        if (total <= MAX_CACHED_BYTES) break;
        if (item === entry) continue;
        parsed.delete(key);
        total -= item.bytes;
      }
      return new AnyMap(parseMap(content));
    })
    .catch((err) => {
      logger.warn("Source map cannot be used", { path, error: String(err) });
      return null;
    });
  parsed.set(path, entry);
  return entry.map;
}

/** The stored name that matches the end of the frame's path; the longest wins. */
export function matchMapName(location: string, names: string[]): string | null {
  const path = `/${urlPath(location).replace(/^\/+/, "")}`;
  let best: string | null = null;
  for (const name of names) {
    if (!path.endsWith(`/${name}`)) continue;
    // `index.js` of the app must not match `node_modules/x/index.js`.
    if (path.includes("/node_modules/") && !name.includes("node_modules/")) continue;
    if (!best || name.length > best.length) best = name;
  }
  return best;
}

/** `webpack://shop/./src/cart.ts?1a2b` and `../../src/cart.ts` become `src/cart.ts`. */
function cleanSource(source: string): string {
  return urlPath(source)
    .replace(/^\/+(?=\.)/, "")
    .replace(/^(?:\.{1,2}\/)+/, "");
}

const MINIFIED_NAME = /^(?:<unknown>|<anonymous>|\?|[\w$]{1,3})$/;

/** Position of the frame in the original source, or null when no map covers it. */
async function resolveFrame(projectId: string, release: string, available: Listing, f: StackFrame) {
  if (!f.lineno || !f.colno) return null;
  const location = f.absPath ?? f.filename;
  const name = matchMapName(location, available.names) ?? matchMapName(f.filename, available.names);
  let map: TraceMap | null = null;
  if (name) {
    map = await load(join(releaseDir(projectId, release), `${encodeName(name)}.map`));
  } else if (available.hasLegacy) {
    map = await load(legacyFile(projectId, release));
    // An unnamed map says itself which file it belongs to.
    if (map?.file && !matchMapName(location, [normalizeMapName(map.file)])) map = null;
  }
  if (!map) return null;
  // Frames count columns from 1, source maps from 0.
  const position = originalPositionFor(map, { line: f.lineno, column: f.colno - 1 });
  if (position.source === null) return null;
  const { source, line, column, name: token } = position;
  return { map, position: { source, line, column, name: token } };
}

/**
 * Replace positions in bundled files with positions in the original sources.
 * Runs before grouping, so an issue survives a rebuild that renames everything.
 * Frames without a matching map stay as they are.
 */
export async function applySourceMaps(projectId: string, event: ParsedEvent): Promise<void> {
  const frames = event.exception?.stacktrace;
  if (!event.release || !frames?.length) return;
  try {
    const available = await listing(projectId, event.release);
    if (available.names.length === 0 && !available.hasLegacy) return;

    // The name at the call site of the previous frame is the name of this function.
    let callee: string | null = null;
    for (const [index, frame] of frames.entries()) {
      const found = await resolveFrame(projectId, event.release, available, frame);
      if (!found) {
        callee = null;
        continue;
      }
      const { map, position } = found;
      const filename = cleanSource(position.source);
      const lines = sourceContentFor(map, position.source)?.split("\n") ?? [];
      const cut = (line: string) => line.slice(0, MAX_LINE_LENGTH);
      const at = position.line - 1;
      frames[index] = {
        ...frame,
        filename,
        function: MINIFIED_NAME.test(frame.function) ? (callee ?? "<anonymous>") : frame.function,
        lineno: position.line,
        colno: position.column + 1,
        contextLine: lines[at] === undefined ? undefined : cut(lines[at]),
        preContext: lines.slice(Math.max(0, at - CONTEXT_LINES), at).map(cut),
        postContext: lines.slice(at + 1, at + 1 + CONTEXT_LINES).map(cut),
        inApp: frame.inApp && !filename.includes("node_modules/"),
      };
      callee = position.name;
    }
  } catch (err) {
    // Never lose an error because of its source map.
    if (!(err instanceof SourceMapError)) {
      logger.warn("Source maps were not applied", { error: String(err) });
    }
  }
}
