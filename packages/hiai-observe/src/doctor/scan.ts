import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse as parseToml, TomlError } from "smol-toml";
import { ENGINE_NAME, type Engine, findEngine } from "./engine.js";
import { Files, MAX_CONFIG_BYTES } from "./files.js";
import { checkClaudeServers, checkCodexServers, isTable } from "./mcp.js";
import { checkPlugins } from "./plugins.js";
import { isComplete, type Place, Recorder } from "./recorder.js";
import { checkSkills, type SkillFolder } from "./skills.js";
import type { Client, Filter, Report, Scope, Verdict } from "./types.js";

export const ALL_FILTERS: Filter[] = ["skills", "mcp", "plugins"];

export interface ScanOptions {
  /** Limits the scan to this folder. Without it, the user's and the project's files are checked. */
  root?: string;
  filters: Filter[];
  cwd: string;
  home: string;
  env: Record<string, string | undefined>;
  /** Replaces the installed engine in tests. */
  engine?: Engine | null;
}

export class LaunchError extends Error {}

export const scannerVersion = (): string =>
  (
    JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      version: string;
    }
  ).version;

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** Both clients read project settings from the current folder up to the repository root. */
function projectFolders(cwd: string, home: string): string[] {
  const folders = [cwd];
  if (cwd === home) return folders;
  for (let folder = cwd; !existsSync(join(folder, ".git")); ) {
    const parent = dirname(folder);
    if (parent === folder || parent === home) return [cwd];
    folder = parent;
    folders.push(folder);
  }
  return folders;
}

interface Source {
  path: string;
  label: string;
  scope: Scope;
}

interface Sources {
  codexConfigs: Source[];
  codexSkills: Source[];
  claudeUser: Source[];
  claudeProject: Source[];
  claudeSkills: Source[];
  pluginRoot: string;
  scope: Scope;
}

function sourcesIn(folder: string, prefix: string, scope: Scope) {
  const at = (name: string): Source => ({ path: join(folder, name), label: prefix + name, scope });
  return {
    codexConfig: at(".codex/config.toml"),
    codexSkills: at(".agents/skills"),
    claudeUser: at(".claude.json"),
    claudeProject: at(".mcp.json"),
    claudeSkills: at(".claude/skills"),
  };
}

function findSources({ root, cwd, home, env }: ScanOptions, files: Files): Sources {
  if (root !== undefined) {
    files.allow(root);
    const here = sourcesIn(root, "", "root");
    return {
      codexConfigs: [here.codexConfig],
      codexSkills: [here.codexSkills],
      claudeUser: [here.claudeUser],
      claudeProject: [here.claudeProject],
      claudeSkills: [here.claudeSkills],
      pluginRoot: root,
      scope: "root",
    };
  }

  const user = sourcesIn(home, "~/", "user");
  if (env.CODEX_HOME) {
    const path = join(resolve(cwd, env.CODEX_HOME), "config.toml");
    user.codexConfig = { path, label: "$CODEX_HOME/config.toml", scope: "user" };
  }
  if (env.CLAUDE_CONFIG_DIR) {
    const folder = resolve(cwd, env.CLAUDE_CONFIG_DIR);
    const at = (name: string): Source => ({
      path: join(folder, name),
      label: `$CLAUDE_CONFIG_DIR/${name}`,
      scope: "user",
    });
    user.claudeUser = at(".claude.json");
    user.claudeSkills = at("skills");
  }
  for (const { path } of Object.values(user)) files.allow(path);

  const folders = projectFolders(cwd, home);
  files.allow(folders.at(-1) ?? cwd);
  const project = folders.map((folder, depth) =>
    sourcesIn(folder, depth === 0 ? "" : "../".repeat(depth), "project"),
  );
  // In the home folder, the project's files are the user's files.
  const own = new Set(Object.values(user).map(({ path }) => real(path)));
  const pick = (name: "codexConfig" | "codexSkills" | "claudeProject" | "claudeSkills") =>
    project.map((sources) => sources[name]).filter(({ path }) => !own.has(real(path)));

  return {
    codexConfigs: [user.codexConfig, ...pick("codexConfig")],
    codexSkills: [user.codexSkills, ...pick("codexSkills")],
    claudeUser: [user.claudeUser],
    claudeProject: pick("claudeProject"),
    claudeSkills: [user.claudeSkills, ...pick("claudeSkills")],
    pluginRoot: cwd,
    scope: "project",
  };
}

type Parsed = { value: Record<string, unknown> } | null;

/** Read a settings file. Parser messages quote the file, so only the line is kept. */
async function readConfig(
  files: Files,
  source: Source,
  client: Client,
  format: "toml" | "json",
  out: Recorder,
): Promise<Parsed> {
  const place: Place = { client, component: "config", scope: source.scope, source: source.label };
  const text = await files.read(source.path, MAX_CONFIG_BYTES);
  if (!text.ok) {
    out.missed(place, text.reason);
    return null;
  }
  out.check(place, "checked");
  const body = text.value.replace(/^\uFEFF/, "");
  try {
    const value: unknown = format === "toml" ? parseToml(body) : JSON.parse(body);
    if (isTable(value)) return { value };
    out.find(place, "AH-1002", "file");
  } catch (error) {
    const line = error instanceof TomlError ? error.line : jsonErrorLine(error, body);
    out.find(place, "AH-1001", "file", { line });
  }
  return null;
}

function jsonErrorLine(error: unknown, text: string): number | undefined {
  const position = /position (\d+)/.exec((error as Error).message)?.[1];
  return position === undefined ? undefined : text.slice(0, Number(position)).split("\n").length;
}

async function checkMcp(sources: Sources, options: ScanOptions, files: Files, out: Recorder) {
  const servers = (
    value: Record<string, unknown>,
    key: string,
    place: Place,
    check: typeof checkCodexServers,
  ) => {
    const table = value[key];
    if (table === undefined) return;
    if (isTable(table)) check(table, out, place, options.env);
    else out.find(place, "AH-1002", key);
  };

  for (const source of sources.codexConfigs) {
    const config = await readConfig(files, source, "codex", "toml", out);
    const place: Place = {
      client: "codex",
      component: "mcp",
      scope: source.scope,
      source: source.label,
    };
    if (config) servers(config.value, "mcp_servers", place, checkCodexServers);
  }

  for (const source of [...sources.claudeUser, ...sources.claudeProject]) {
    const config = await readConfig(files, source, "claude-code", "json", out);
    if (!config) continue;
    const place: Place = {
      client: "claude-code",
      component: "mcp",
      scope: source.scope,
      source: source.label,
    };
    if (sources.claudeProject.includes(source)) {
      if (config.value.mcpServers === undefined) out.find(place, "AH-1002", "mcpServers");
      else servers(config.value, "mcpServers", place, checkClaudeServers);
      continue;
    }
    servers(config.value, "mcpServers", place, checkClaudeServers);
    // This file also describes other projects and the account. Only this project counts.
    const { projects } = config.value;
    if (!isTable(projects)) continue;
    const base = options.root ?? options.cwd;
    const folders = options.root ? [base] : projectFolders(base, options.home);
    for (const folder of new Set(folders.flatMap((path) => [path, real(path)]))) {
      const project = Object.hasOwn(projects, folder) ? projects[folder] : undefined;
      if (isTable(project)) {
        const local = { ...place, source: `${source.label} (this project)` };
        servers(project, "mcpServers", local, checkClaudeServers);
      }
    }
  }
}

export async function scan(input: ScanOptions): Promise<Report> {
  const options = { ...input, cwd: resolve(input.cwd), home: resolve(input.home) };
  if (options.root !== undefined) {
    options.root = resolve(options.cwd, options.root);
    if (!statSync(options.root, { throwIfNoEntry: false })?.isDirectory()) {
      throw new LaunchError("The --root folder does not exist or is not a folder.");
    }
  }
  const out = new Recorder();
  const files = new Files();
  const sources = findSources(options, files);
  const wants = (filter: Filter) => options.filters.includes(filter);

  if (wants("mcp")) await checkMcp(sources, options, files, out);

  if (wants("skills")) {
    for (const [client, list] of [
      ["codex", sources.codexSkills],
      ["claude-code", sources.claudeSkills],
    ] as const) {
      for (const scope of ["user", "project", "root"] as const) {
        const folders: SkillFolder[] = list
          .filter((source) => source.scope === scope)
          .map(({ path, label }) => ({
            path,
            place: { client, component: "skill", scope, source: label },
          }));
        await checkSkills(files, folders, out);
      }
    }
  }

  let engine: Engine | null = null;
  if (wants("plugins")) {
    engine = options.engine === undefined ? findEngine() : options.engine;
    await checkPlugins(files, sources.pluginRoot, sources.scope, out, engine);
  }

  const { checks, findings } = out;
  const total = (severity: string) => findings.filter((f) => f.severity === severity).length;
  const complete = isComplete(checks);
  const checked = checks.filter(({ result }) => result === "checked").length;
  const critical = total("critical");
  const errors = total("error");
  let verdict: Verdict = "ok";
  if (!complete) verdict = "incomplete";
  else if (critical + errors > 0) verdict = "problems";
  else if (checked === 0) verdict = "nothing-to-check";

  return {
    schemaVersion: 1,
    scanId: randomUUID(),
    scannedAt: new Date().toISOString(),
    scannerVersion: scannerVersion(),
    coverage: {
      mode: options.root === undefined ? "default" : "root",
      filters: ALL_FILTERS.filter(wants),
      complete,
      engine: engine && { name: ENGINE_NAME, version: engine.version },
      checks,
    },
    summary: {
      verdict,
      checked,
      critical,
      errors,
      warnings: total("warning"),
      info: total("info"),
    },
    findings,
  };
}
