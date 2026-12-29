import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type Engine, runEngine } from "./engine.js";
import { Files, MAX_SKILL_BYTES } from "./files.js";
import { isTable } from "./mcp.js";
import type { Place, Recorder } from "./recorder.js";
import type { Scope } from "./types.js";

const NATIVE = [
  { client: "claude-code", manifest: ".claude-plugin/plugin.json" },
  { client: "codex", manifest: ".codex-plugin/plugin.json" },
] as const;
const PORTABLE_SCHEMA = "https://agent-plugins.org/schemas/";
/** Files whose content Doctor validates. It only sees the names of all others. */
const CONTENT = new Set(["plugin.json", "mcp.json", "hooks.json"]);
const EXTENSION_FOLDER = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** Join labels, without `./` for a plugin at the root itself. */
const inside = (source: string, path: string) => (source === "." ? path : `${source}/${path}`);

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    return isTable(value) ? value : null;
  } catch {
    return null;
  }
}

/** Many tools have a plugin.json, so only the Agent Plugins schema decides. */
function isPortable(text: string): boolean {
  const manifest = parseObject(text);
  if (!manifest) return text.includes(PORTABLE_SCHEMA);
  return typeof manifest.$schema === "string" && manifest.$schema.startsWith(PORTABLE_SCHEMA);
}

/** Copy what Doctor may read. The copy has no links, and other files are empty. */
async function copyPlugin(root: string, target: string, place: Place, out: Recorder) {
  const files = new Files();
  files.allow(root);

  const missed = (path: string, reason: Parameters<Recorder["missed"]>[1]) => {
    const here = { ...place, source: inside(place.source, path) };
    if (reason === "link-outside-root") out.find(here, "AH-4001", basename(path));
    else out.missed(here, reason);
  };

  const copyFile = async (path: string) => {
    const text = await files.read(join(root, path), MAX_SKILL_BYTES);
    if (text.ok) {
      await mkdir(dirname(join(target, path)), { recursive: true });
      await writeFile(join(target, path), text.value);
    } else if (text.reason !== "absent") missed(path, text.reason);
  };

  const copyFolder = async (folder: string, isContent: (name: string) => boolean) => {
    await mkdir(join(target, folder), { recursive: true });
    const listed = await files.list(join(root, folder));
    if (!listed.ok) {
      missed(folder, listed.reason);
      return [];
    }
    if (listed.value.truncated) missed(folder, "too-many-entries");
    const folders: string[] = [];
    for (const entry of listed.value.entries) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (isContent(entry.name)) {
        await copyFile(path);
        continue;
      }
      const real = await files.resolve(join(root, path));
      if (!real.ok) {
        missed(path, real.reason);
        continue;
      }
      const isFolder = entry.isDirectory || (entry.isLink && (await files.list(real.value)).ok);
      if (isFolder) {
        await mkdir(join(target, path), { recursive: true });
        folders.push(entry.name);
      } else await writeFile(join(target, path), "");
    }
    return folders;
  };

  const folders = await copyFolder("", (name) => CONTENT.has(name));
  for (const folder of folders) {
    if (folder !== "skills" && EXTENSION_FOLDER.test(folder)) {
      await copyFile(`${folder}/extension.json`);
    }
  }
  if (folders.includes("skills")) {
    for (const skill of await copyFolder("skills", () => false)) {
      await copyFolder(`skills/${skill}`, (name) => name === "SKILL.md");
    }
  }
}

async function checkPortable(root: string, place: Place, out: Recorder, engine: Engine | null) {
  if (!engine) return out.check(place, "failed", "engine-missing");
  const temporary = await mkdtemp(join(tmpdir(), "hiai-observe-doctor-"));
  try {
    // Doctor compares some names with the folder, so keep a neutral valid one.
    const copy = join(temporary, "plugin");
    await copyPlugin(root, copy, place, out);
    const result = await runEngine(engine, copy, temporary);
    if (!result.ok) return out.check(place, "failed", result.reason);
    // The engine is older than the plugin's specification. That is no fault of the plugin.
    if (result.diagnostics.some(({ code }) => code === "DOC-1010")) {
      return out.check(place, "unsupported", "unsupported-version");
    }
    out.check(place, "checked");
    const id = basename(root);
    for (const { code, severity, file } of result.diagnostics) {
      const source = file ? inside(place.source, file) : place.source;
      out.findDoctor({ ...place, source }, code, id, severity);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/** Plugins at `root` itself and in `root/plugins/<name>`. */
export async function checkPlugins(
  files: Files,
  root: string,
  scope: Scope,
  out: Recorder,
  engine: Engine | null,
): Promise<void> {
  const candidates = [{ path: root, source: "." }];
  const children = await files.list(join(root, "plugins"));
  const folder: Place = { client: "agent-plugins", component: "plugin", scope, source: "plugins" };
  if (children.ok) {
    if (children.value.truncated) out.check(folder, "skipped", "too-many-entries");
    for (const { name, isDirectory, isLink } of children.value.entries) {
      if (name.startsWith(".") || !(isDirectory || isLink)) continue;
      const real = await files.resolve(join(root, "plugins", name));
      if (real.ok) candidates.push({ path: real.value, source: `plugins/${name}` });
      else out.missed({ ...folder, source: `plugins/${name}` }, real.reason);
    }
  } else if (children.reason !== "absent") out.missed(folder, children.reason);

  const before = out.checks.length;
  for (const { path, source } of candidates) {
    for (const { client, manifest } of NATIVE) {
      const place: Place = {
        client,
        component: "plugin",
        scope,
        source: inside(source, manifest),
      };
      const text = await files.read(join(path, manifest), MAX_SKILL_BYTES);
      if (!text.ok) {
        if (text.reason !== "absent") out.missed(place, text.reason);
        continue;
      }
      if (!parseObject(text.value)) out.find(place, "AH-4002", basename(path));
      // Its rules belong to the client. The portable rules would report false errors.
      out.check(place, "unsupported", "native-format");
    }

    const place: Place = { client: "agent-plugins", component: "plugin", scope, source };
    const manifest = await files.read(join(path, "plugin.json"), MAX_SKILL_BYTES);
    if (!manifest.ok) {
      if (manifest.reason !== "absent") {
        out.missed({ ...place, source: inside(source, "plugin.json") }, manifest.reason);
      }
    } else if (isPortable(manifest.value)) await checkPortable(path, place, out, engine);
  }
  if (out.checks.length === before) out.check({ ...folder, source: "." }, "absent");
}
