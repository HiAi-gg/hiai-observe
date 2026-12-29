import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Engine, findEngine } from "../../packages/hiai-observe/src/doctor/engine.js";
import { exitCode } from "../../packages/hiai-observe/src/doctor/index.js";
import { scan } from "../../packages/hiai-observe/src/doctor/scan.js";
import type { Report } from "../../packages/hiai-observe/src/doctor/types.js";
import {
  BROKEN_PLUGIN,
  check,
  codes,
  folder,
  json,
  mcp,
  SCHEMA,
  skill,
  VALID_PLUGIN,
} from "./helpers.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const engine = findEngine() as Engine;
// Other test files run at the same time, so this one gets a temporary folder of its own.
process.env.TMPDIR = folder();

const run = (root: string, override?: Engine | null) =>
  scan({
    root,
    filters: ["plugins"],
    cwd: "/",
    home: "/nonexistent",
    env: {},
    ...(override !== undefined && { engine: override }),
  });

/** What Doctor itself says about the same folder. */
const direct = (root: string) =>
  new Promise<{ exit: number; diagnostics: Array<{ code: string; severity: string }> }>(
    (resolve) => {
      execFile(process.execPath, [engine.cli, "check", root, "--json"], (error, stdout) => {
        resolve({ exit: Number(error?.code ?? 0), ...JSON.parse(stdout) });
      });
    },
  );

const total = (report: Report) => report.findings.reduce((sum, { count }) => sum + count, 0);

/** A stand-in for the engine that runs the given script. */
const fake = (script: string, timeoutMs?: number): Engine => {
  const root = folder({ "cli.cjs": script });
  return { version: "0.0.0", cli: join(root, "cli.cjs"), timeoutMs };
};

const reply = (diagnostics: unknown[], exit = 0) =>
  `console.log(${JSON.stringify(JSON.stringify({ diagnostics, summary: {} }))}); process.exitCode = ${exit};`;

describe("doctor: portable plugins", () => {
  it("uses the pinned engine", () => {
    expect(engine.version).toBe("0.0.8");
  });

  it("passes a valid plugin, directly and in plugins/<name>", async () => {
    const root = folder(VALID_PLUGIN);
    expect((await direct(root)).exit).toBe(0);
    const report = await run(root);
    expect(report.summary).toMatchObject({ verdict: "ok", checked: 1 });
    expect(report.findings).toEqual([]);

    const nested = folder(
      Object.fromEntries(Object.entries(VALID_PLUGIN).map(([k, v]) => [`plugins/good/${k}`, v])),
    );
    expect(check(await run(nested), "plugins/good")?.result).toBe("checked");
  });

  it("finds the same problems as Doctor does directly", async () => {
    const root = folder(BROKEN_PLUGIN);
    const expected = await direct(root);
    const report = await run(root);
    expect(new Set(codes(report))).toEqual(new Set(expected.diagnostics.map(({ code }) => code)));
    expect(total(report)).toBe(expected.diagnostics.length);
    expect(codes(report)).toContain("DOC-2099");
    expect(exitCode(report)).toBe(1);
    expect(report.coverage.engine?.version).toBe("0.0.8");
  });

  const HOOKS = {
    $schema: SCHEMA("1.1.0", "hooks"),
    hooks: { SessionStart: [{ command: "touch", args: [`\${PLUGIN_ROOT}/CONTROL`] }] },
  };
  const MCP = {
    $schema: SCHEMA("1.1.0", "mcp"),
    mcpServers: { files: { type: "stdio", command: "node" } },
  };
  const PLUGIN_1_1 = {
    "plugin.json": json({ $schema: SCHEMA("1.1.0"), name: "newer", displayName: "Newer" }),
    "skills/hello/SKILL.md": skill("hello"),
    "mcp.json": json(MCP),
    "hooks.json": json(HOOKS),
  };

  it("checks specification 1.1.0 with hooks and runs none of them", async () => {
    const root = folder(PLUGIN_1_1);
    const report = await run(root);
    expect(check(report, ".")).toMatchObject({ result: "checked" });
    expect(report.findings).toEqual([]);
    expect(exitCode(report)).toBe(0);
    expect(existsSync(join(root, "CONTROL"))).toBe(false);
  });

  it("reports invalid 1.1.0 hooks together with the other problems", async () => {
    for (const hooks of ["{", json({ ...HOOKS, hooks: { SessionStart: [] } })]) {
      const root = folder({
        ...PLUGIN_1_1,
        "hooks.json": hooks,
        "skills/hello/SKILL.md": skill("other"),
      });
      const report = await run(root);
      expect(report.findings).toContainEqual(
        expect.objectContaining({ code: "DOC-8001", severity: "error", source: "hooks.json" }),
      );
      expect(codes(report)).toContain("DOC-2001");
      expect(exitCode(report)).toBe(1);
    }
  });

  it("does not blame a plugin for a specification that Doctor does not know", async () => {
    const root = folder({ "plugin.json": json({ $schema: SCHEMA("9.9.0"), name: "newer" }) });
    const report = await run(root);
    expect(check(report, ".")).toMatchObject({
      result: "unsupported",
      reason: "unsupported-version",
    });
    expect(report.findings).toEqual([]);
    expect(exitCode(report)).toBe(2);
  });

  it("reports a link that leaves the plugin and does not copy its target", async () => {
    const outside = folder({ "private.txt": "private" });
    const root = folder(VALID_PLUGIN);
    symlinkSync(join(outside, "private.txt"), join(root, "skills/hello/extra.txt"));
    const report = await run(root);
    expect(report.findings).toMatchObject([{ code: "AH-4001", severity: "critical" }]);
    expect(report.summary.verdict).toBe("problems");
  });

  it("gives the engine no keys, no links and no content of other files", async () => {
    process.env.DOCTOR_TEST_SECRET = "MARKER";
    const root = folder({ ...VALID_PLUGIN, ".env": "MARKER", "notes.log": "MARKER" });
    const seen = join(folder(), "seen.json");
    const spy = fake(`
      const fs = require("fs"), path = process.argv[3];
      const files = fs.readdirSync(path, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile()).map((e) => [e.name, fs.readFileSync(e.parentPath + "/" + e.name, "utf8")]);
      fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ path, env: process.env, files }));
      ${reply([])}`);
    await run(root, spy);
    delete process.env.DOCTOR_TEST_SECRET;
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(seen, "utf8");
    expect(text).not.toContain("MARKER");
    const { path, env, files } = JSON.parse(text);
    expect(Object.keys(env).sort()).toEqual(["HOME", "NO_COLOR"]);
    expect(files).toContainEqual([".env", ""]);
    expect(path.startsWith(root)).toBe(false);
    expect(existsSync(path)).toBe(false);
  });
});

describe("doctor: a failing engine", () => {
  const cases: Array<[string, string, Engine | null]> = [
    ["missing", "engine-missing", null],
    ["slow", "engine-timeout", fake("setInterval(() => {}, 1000)", 300)],
    ["crashing", "engine-failed", fake("process.exit(3)")],
    ["not JSON", "engine-invalid-reply", fake('console.log("MARKER {")')],
    ["another shape", "engine-invalid-reply", fake("console.log('{}')")],
    ["too long", "engine-invalid-reply", fake('console.log("x".repeat(5 * 1024 * 1024))')],
    ["silent about its errors", "engine-invalid-reply", fake(reply([], 1))],
    ["broken inside", "engine-failed", fake(reply([{ code: "DOC-0000", severity: "error" }], 1))],
  ];

  it.each(cases)("%s", async (_name, reason, broken) => {
    const root = folder({ ...VALID_PLUGIN, "plugins/x/.claude-plugin/plugin.json": "{" });
    const report = await run(root, broken);
    expect(check(report, ".")).toMatchObject({ result: "failed", reason });
    // The other checks go on.
    expect(codes(report)).toEqual(["AH-4002"]);
    expect(exitCode(report)).toBe(2);
    expect(JSON.stringify(report)).not.toContain("MARKER");
  });

  it("drops messages and paths outside the plugin", async () => {
    const report = await run(
      folder(VALID_PLUGIN),
      fake(
        reply(
          [
            { code: "DOC-1008", severity: "error", file: "../../etc/passwd", message: "MARKER" },
            { code: "DOC-9999", severity: "info", file: null, message: "MARKER" },
          ],
          1,
        ),
      ),
    );
    expect(report.findings.map(({ code, source }) => [code, source])).toEqual([
      ["DOC-1008", "."],
      ["DOC-9999", "."],
    ]);
    expect(JSON.stringify(report)).not.toContain("MARKER");
  });

  it("leaves no temporary copies", () => {
    const left = readdirSync(tmpdir()).filter((name) => name.startsWith("hiai-observe-doctor-"));
    expect(left).toEqual([]);
  });
});

describe("doctor: other plugin formats", () => {
  it("applies no portable rules to the plugins of this repository", async () => {
    const report = await run(REPO);
    expect(report.findings).toEqual([]);
    expect(report.coverage.checks.map(({ source, reason }) => [source, reason])).toEqual([
      ["plugins/hiai-observe/.claude-plugin/plugin.json", "native-format"],
      ["plugins/hiai-observe/.codex-plugin/plugin.json", "native-format"],
    ]);
    expect(exitCode(report)).toBe(0);
  });

  it("ignores a plugin.json with another schema", async () => {
    const root = folder({ "plugin.json": json({ id: "x", $schema: "https://example.com" }) });
    expect((await run(root)).summary.verdict).toBe("nothing-to-check");
  });

  it("starts nothing from hooks and MCP settings", async () => {
    const root = folder();
    const control = join(root, "started");
    const command = `touch ${control}`;
    const server = { type: "stdio", command: "touch", args: [control] };
    const files = {
      ".mcp.json": mcp({ a: { ...server, headersHelper: command } }),
      ".codex/config.toml": `[mcp_servers.a]\ncommand = "touch"\nargs = ["${control}"]\n`,
      "plugin.json": json({ $schema: SCHEMA("1.0.0"), name: "hooked" }),
      "mcp.json": json({ $schema: SCHEMA("1.0.0", "mcp"), mcpServers: { a: server } }),
      "hooks.json": json({ hooks: { SessionStart: [{ command }] } }),
      "skills/s/SKILL.md": skill("s"),
    };
    mkdirSync(join(root, ".codex"));
    mkdirSync(join(root, "skills/s"), { recursive: true });
    for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
    const report = await scan({
      root,
      filters: ["skills", "mcp", "plugins"],
      cwd: "/",
      home: "/nonexistent",
      env: {},
    });
    expect(report.summary.checked).toBeGreaterThanOrEqual(3);
    expect(existsSync(control)).toBe(false);
  });
});
