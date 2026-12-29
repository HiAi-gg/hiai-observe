import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exitCode } from "../../packages/hiai-observe/src/doctor/index.js";
import {
  ALL_FILTERS,
  type ScanOptions,
  scan,
} from "../../packages/hiai-observe/src/doctor/scan.js";
import { check, codes, folder, json, mcp, skill } from "./helpers.js";

const run = (root: string, options: Partial<ScanOptions> = {}) =>
  scan({ root, filters: ALL_FILTERS, cwd: "/", home: "/nonexistent", env: {}, ...options });

const codex = (text: string) => run(folder({ ".codex/config.toml": text }), { filters: ["mcp"] });
const claude = (servers: unknown, env = {}) =>
  run(folder({ ".mcp.json": mcp(servers) }), { filters: ["mcp"], env });

describe("doctor: coverage", () => {
  it("tells an empty folder from a checked one", async () => {
    const empty = await run(folder());
    expect(empty.summary).toMatchObject({ verdict: "nothing-to-check", checked: 0 });
    expect(exitCode(empty)).toBe(0);
    expect(new Set(empty.coverage.checks.map(({ result }) => result))).toEqual(new Set(["absent"]));

    const good = await run(folder({ ".claude/skills/a/SKILL.md": skill("a") }));
    expect(good.summary).toMatchObject({ verdict: "ok", errors: 0 });
    expect(exitCode(good)).toBe(0);
  });

  it("adds filters up and lists them", async () => {
    const root = folder({ ".mcp.json": "{", ".agents/skills/a/SKILL.md": "no frontmatter" });
    expect(codes(await run(root, { filters: ["skills"] }))).toEqual(["AH-2002"]);
    const both = await run(root, { filters: ["mcp", "skills"] });
    expect(both.coverage.filters).toEqual(["skills", "mcp"]);
    expect(codes(both)).toEqual(["AH-1001", "AH-2002"]);
  });

  it("does not look above an explicit root or in the home folder", async () => {
    const parent = folder({ ".mcp.json": "{", ".claude.json": "{", "project/readme": "" });
    mkdirSync(join(parent, ".git"));
    const report = await run(join(parent, "project"), { home: parent });
    expect(report.summary.verdict).toBe("nothing-to-check");
  });

  it("reads user files and every project folder up to the repository root", async () => {
    const home = folder({
      ".codex/config.toml": "",
      ".claude.json": json({
        oauthAccount: { emailAddress: "someone@example.com" },
        mcpServers: { user: {} },
        projects: { "/other/project": { mcpServers: { other: {} } } },
      }),
    });
    const repo = folder({
      ".git/HEAD": "",
      ".mcp.json": mcp({ top: {} }),
      "packages/app/.mcp.json": mcp({ inner: {} }),
    });
    const report = await run("", { root: undefined, home, cwd: join(repo, "packages/app") });
    expect(report.coverage.mode).toBe("default");
    const found = report.findings.map(({ id, source, scope }) => `${scope} ${source} ${id}`).sort();
    expect(found).toEqual([
      "project ../../.mcp.json top",
      "project .mcp.json inner",
      "user ~/.claude.json user",
    ]);
    expect(JSON.stringify(report)).not.toContain("someone@example.com");
  });

  it("reads the entry of the current project in .claude.json", async () => {
    const root = folder({ ".git/HEAD": "" });
    const home = folder({
      ".claude.json": json({ projects: { [root]: { mcpServers: { mine: {} } } } }),
    });
    const report = await run("", { root: undefined, home, cwd: root, filters: ["mcp"] });
    expect(report.findings).toMatchObject([
      { id: "mine", source: "~/.claude.json (this project)", code: "AH-3001" },
    ]);
  });

  it("follows CODEX_HOME and a linked settings folder", async () => {
    const real = folder({ "config.toml": "[mcp_servers.a]\nenabled = true\n" });
    const home = folder();
    symlinkSync(real, join(home, ".codex"));
    const linked = await run("", { root: undefined, home, cwd: folder(), filters: ["mcp"] });
    expect(linked.findings).toMatchObject([{ code: "AH-3001", source: "~/.codex/config.toml" }]);

    const env = { CODEX_HOME: real };
    const moved = await run("", { root: undefined, home: folder(), cwd: folder(), env });
    expect(moved.findings).toMatchObject([{ source: "$CODEX_HOME/config.toml" }]);
  });

  it("checks files once when the project is the home folder", async () => {
    const home = folder({ ".claude/skills/a/SKILL.md": skill("a") });
    const report = await run("", { root: undefined, home, cwd: home, filters: ["skills"] });
    expect(report.findings).toEqual([]);
    expect(report.summary.checked).toBe(2);
  });
});

describe("doctor: syntax", () => {
  it("reports broken TOML and JSON with a line and without the text", async () => {
    const root = folder({
      ".codex/config.toml": 'model = "x"\ntoken = MARKER-SECRET\n',
      ".mcp.json": '{\n  "mcpServers": MARKER-SECRET\n}',
    });
    const report = await run(root);
    expect(codes(report)).toEqual(["AH-1001", "AH-1001"]);
    expect(report.findings.find(({ client }) => client === "codex")?.line).toBe(2);
    expect(JSON.stringify(report)).not.toContain("MARKER");
    expect(exitCode(report)).toBe(1);
  });

  it("reports a wrong top level", async () => {
    const root = folder({ ".mcp.json": "{}", ".codex/config.toml": "mcp_servers = 1" });
    expect(codes(await run(root))).toEqual(["AH-1002", "AH-1002"]);
  });
});

// The expected results were compared with `codex mcp list` of Codex 0.180.
describe("doctor: Codex MCP servers", () => {
  it.each([
    ["no transport", "enabled = true", ["AH-3001"]],
    ["two transports", 'command = "x"\nurl = "https://example.com"', ["AH-3002"]],
    ["an inline token", 'url = "https://example.com"\nbearer_token = "x"', ["AH-3005"]],
    ["arguments of a remote server", 'url = "https://example.com"\nargs = []', ["AH-3005"]],
    ["headers of a local server", 'command = "x"\nhttp_headers = {}', ["AH-3005"]],
    ["an empty command", 'command = ""', ["AH-3003"]],
    ["arguments of a wrong type", 'command = "x"\nargs = [1]', ["AH-3003"]],
    ["a bad URL", 'url = "not a url"', ["AH-3004"]],
    ["an ignored field", 'command = "x"\ntype = "stdio"', ["AH-3010"]],
    ["a missing variable", 'command = "x"\nenv_vars = ["MISSING_VAR"]', ["AH-3006"]],
    ["a remote variable", 'command = "x"\nenv_vars = [{name="A_B", source="remote"}]', []],
    ["a valid local server", 'command = "x"\nargs = ["-y"]\nenv = {A = "b"}', []],
    ["a valid remote server", 'url = "https://example.com/mcp"', []],
  ])("%s", async (_name, body, expected) => {
    expect(codes(await codex(`[mcp_servers.a]\n${body}\n`))).toEqual(expected);
  });

  it("accepts a variable that is set, even to an empty value", async () => {
    const root = folder({
      ".codex/config.toml":
        '[mcp_servers.a]\nurl = "https://example.com"\nbearer_token_env_var = "MY_TOKEN"\n',
    });
    const missing = await run(root);
    expect(missing.findings).toMatchObject([
      { code: "AH-3006", severity: "warning", detail: "MY_TOKEN" },
    ]);
    expect(exitCode(missing)).toBe(0);
    expect((await run(root, { env: { MY_TOKEN: "" } })).findings).toEqual([]);
  });

  it("hides a token that was pasted as a variable name", async () => {
    const report = await codex(
      '[mcp_servers.a]\nurl = "https://example.com"\nbearer_token_env_var = "sk-MARKER"\n',
    );
    expect(codes(report)).toEqual(["AH-3006"]);
    expect(JSON.stringify(report)).not.toContain("MARKER");
  });
});

describe("doctor: Claude Code MCP servers", () => {
  it.each([
    ["no transport", {}, ["AH-3001"]],
    ["a URL without a type", { url: "https://example.com" }, ["AH-3008"]],
    ["an unknown type", { type: "tcp", url: "https://example.com" }, ["AH-3009"]],
    ["a wrong scheme", { type: "ws", url: "https://example.com" }, ["AH-3004"]],
    ["a remote server without a URL", { type: "http" }, ["AH-3001"]],
    [
      "headers of a wrong type",
      { type: "sse", url: "https://e.com", headers: { a: 1 } },
      ["AH-3003"],
    ],
    ["a missing variable", { command: "x", args: [`\${MISSING_VAR}`] }, ["AH-3006"]],
    ["a variable with a default", { command: "x", args: [`\${MISSING_VAR:-y}`] }, []],
    ["the transport alias", { type: "streamable-http", url: "https://example.com" }, []],
    ["a valid local server", { command: "x", args: [], env: { A: "b" } }, []],
  ])("%s", async (_name, server, expected) => {
    expect(codes(await claude({ a: server }))).toEqual(expected);
  });

  it("knows variables in the URL and reserved names", async () => {
    const servers = {
      a: { type: "http", url: `\${BASE_URL}/mcp` },
      workspace: { command: "x" },
    };
    expect(codes(await claude(servers, { BASE_URL: "" }))).toEqual(["AH-3007"]);
  });
});

describe("doctor: Skills", () => {
  const inBoth = (files: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(files).flatMap(([path, text]) => [
        [`.agents/skills/${path}`, text],
        [`.claude/skills/${path}`, text],
      ]),
    );

  it("applies each client's rules to missing fields", async () => {
    const root = folder(inBoth({ "a/SKILL.md": "---\nlicense: MIT\n---\n", "b/notes.txt": "" }));
    const report = await run(root);
    expect(report.findings.map(({ client, code, severity }) => [client, code, severity])).toEqual([
      ["codex", "AH-2003", "error"],
      ["codex", "AH-2004", "error"],
      ["claude-code", "AH-2004", "warning"],
      ["codex", "AH-2001", "info"],
      ["claude-code", "AH-2001", "info"],
    ]);
  });

  it.each([
    ["no block", "# Title"],
    ["an open block", "---\nname: a\n"],
    ["broken YAML", "---\nname: [a\n---\n"],
    ["a list", "---\n- a\n---\n"],
  ])("reports frontmatter with %s", async (_name, text) => {
    expect(codes(await run(folder({ ".agents/skills/a/SKILL.md": text })))).toEqual(["AH-2002"]);
  });

  it("tells copies from conflicts, and only inside one client and scope", async () => {
    const root = folder({
      ".agents/skills/one/SKILL.md": skill("same"),
      ".agents/skills/two/SKILL.md": skill("same"),
      ".agents/skills/three/SKILL.md": skill("same", "Something else"),
      ".claude/skills/same/SKILL.md": skill("same", "Another client"),
    });
    const report = await run(root);
    expect(report.findings.map(({ code, id, severity }) => [code, id, severity])).toEqual([
      ["AH-2006", "three", "warning"],
      ["AH-2005", "two", "info"],
    ]);
    expect(exitCode(report)).toBe(0);
  });
});

describe("doctor: files", () => {
  it("skips links that leave the root, loops and broken links", async () => {
    const outside = folder({ "secret/SKILL.md": skill("outside-skill") });
    const root = folder({ ".claude/skills/ok/SKILL.md": skill("ok") });
    const skills = join(root, ".claude/skills");
    symlinkSync(join(outside, "secret"), join(skills, "escape"));
    symlinkSync(join(skills, "loop"), join(skills, "loop"));
    symlinkSync(join(root, "gone"), join(skills, "broken"));
    symlinkSync(join(skills, "ok"), join(skills, "alias"));
    symlinkSync("..", join(skills, "parent"));

    const report = await run(root);
    expect(check(report, ".claude/skills/escape")?.reason).toBe("link-outside-root");
    expect(check(report, ".claude/skills/loop")?.reason).toBe("link-cycle");
    expect(check(report, ".claude/skills/broken")?.reason).toBe("broken-link");
    expect(report.findings).toEqual([]);
    expect(report.summary.verdict).toBe("incomplete");
    expect(exitCode(report)).toBe(2);
  });

  it("never opens a credentials file through a link", async () => {
    const root = folder({ ".env": skill("marker"), ".claude/skills/a/x": "" });
    symlinkSync(join(root, ".env"), join(root, ".claude/skills/a/SKILL.md"));
    const report = await run(root);
    expect(check(report, ".claude/skills/a/SKILL.md")?.reason).toBe("protected-file");
  });

  it("does not wait for a named pipe", async () => {
    const root = folder();
    execFileSync("mkfifo", [join(root, ".mcp.json")]);
    expect(check(await run(root), ".mcp.json")?.reason).toBe("not-a-file");
  });

  it("reports files that are too large", async () => {
    const root = folder({ ".agents/skills/a/SKILL.md": skill("a", "x", "y".repeat(1024 * 1024)) });
    const report = await run(root);
    expect(check(report, ".agents/skills/a/SKILL.md")?.reason).toBe("too-large");
    expect(exitCode(report)).toBe(2);
  });

  it.skipIf(process.getuid?.() === 0)("continues after an unreadable file", async () => {
    const root = folder({ ".mcp.json": mcp({}), ".codex/config.toml": "[mcp_servers.a]\n" });
    chmodSync(join(root, ".mcp.json"), 0);
    const report = await run(root);
    expect(check(report, ".mcp.json")).toMatchObject({ result: "failed", reason: "unreadable" });
    expect(codes(report)).toEqual(["AH-3001"]);
    expect(exitCode(report)).toBe(2);
  });
});
