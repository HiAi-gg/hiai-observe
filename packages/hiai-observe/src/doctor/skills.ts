import { createHash } from "node:crypto";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { type Files, MAX_SKILL_BYTES } from "./files.js";
import { isTable } from "./mcp.js";
import type { Place, Recorder } from "./recorder.js";

/** One folder with skills, as a client reads it. */
export interface SkillFolder {
  path: string;
  place: Place;
}

interface Skill {
  place: Place;
  id: string;
  name: string;
  hash: string;
}

/** The YAML block at the start of SKILL.md, or null. */
export function frontmatter(text: string): Record<string, unknown> | null {
  const match = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return null;
  try {
    const document = parseDocument(match[1] ?? "", { prettyErrors: false, logLevel: "silent" });
    const value: unknown = document.errors.length > 0 ? null : document.toJS({ maxAliasCount: 0 });
    return isTable(value) ? value : null;
  } catch {
    return null;
  }
}

const hasText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

/** Folders of one client and scope: the same name in two of them is a clash. */
export async function checkSkills(files: Files, folders: SkillFolder[], out: Recorder) {
  const skills: Skill[] = [];
  const seen = new Set<string>();

  for (const { path, place } of folders) {
    const listed = await files.list(path);
    if (!listed.ok) {
      out.missed(place, listed.reason);
      continue;
    }
    if (listed.value.truncated) out.check(place, "skipped", "too-many-entries");
    else out.check(place, "checked");

    for (const entry of listed.value.entries) {
      if (entry.name.startsWith(".") || !(entry.isDirectory || entry.isLink)) continue;
      const here = { ...place, source: `${place.source}/${entry.name}` };
      // Claude Code keeps skills from the web app here and manages them itself.
      if (place.client === "claude-code" && entry.name.toLowerCase() === "synced") {
        out.check(here, "skipped", "client-managed");
        continue;
      }
      const folder = await files.resolve(join(path, entry.name));
      if (!folder.ok) {
        out.missed(here, folder.reason);
        continue;
      }
      // Several links to one folder are one skill.
      if (seen.has(folder.value)) continue;
      seen.add(folder.value);

      const file = { ...here, source: `${here.source}/SKILL.md` };
      const text = await files.read(join(folder.value, "SKILL.md"), MAX_SKILL_BYTES);
      if (!text.ok) {
        if (text.reason === "absent") {
          if (entry.isDirectory) out.find(here, "AH-2001", entry.name);
        } else out.missed(file, text.reason);
        continue;
      }
      out.check(file, "checked");

      // Codex drops such a skill. Claude Code still loads it, without the fields.
      const severity = place.client === "codex" ? "error" : "warning";
      const fields = frontmatter(text.value);
      if (!fields) out.find(file, "AH-2002", entry.name, { severity });
      else {
        if (!hasText(fields.name) && place.client === "codex") {
          out.find(file, "AH-2003", entry.name);
        }
        if (!hasText(fields.description)) out.find(file, "AH-2004", entry.name, { severity });
      }
      skills.push({
        place: file,
        id: entry.name,
        name: hasText(fields?.name) ? fields.name.trim() : entry.name,
        hash: createHash("sha256").update(text.value).digest("hex"),
      });
    }
  }

  const byName = new Map<string, Skill[]>();
  for (const skill of skills) {
    byName.set(skill.name, [...(byName.get(skill.name) ?? []), skill]);
  }
  for (const group of byName.values()) {
    const [first, ...rest] = group;
    if (!first) continue;
    for (const other of rest) {
      const code = other.hash === first.hash ? "AH-2005" : "AH-2006";
      out.find(other.place, code, other.id, { detail: `same name as ${first.place.source}` });
    }
  }
}
