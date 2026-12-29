import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BROKEN_PLUGIN, folder, json, skill } from "./helpers.js";

const CLI = fileURLToPath(new URL("../../packages/hiai-observe/src/cli.ts", import.meta.url));
const MARKER = "MARKER-7f3a";

let server: Server;
let requests = 0;

beforeAll(async () => {
  server = createServer((_req, res) => {
    requests++;
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
beforeEach(() => {
  requests = 0;
});
afterAll(() => {
  server.close();
});

function run(args: string[], cwd = folder()) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn("bun", [CLI, "doctor", ...args], {
      cwd,
      env: {
        PATH: process.env.PATH,
        HOME: folder(),
        FORCE_COLOR: "1",
        HIAI_OBSERVE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        HIAI_OBSERVE_API_KEY: `ho_${MARKER}`,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("hiai-observe doctor", () => {
  it("returns 0, 1 and 2, and prints exactly one JSON document", async () => {
    const good = folder({ ".agents/skills/a/SKILL.md": skill("a") });
    const bad = folder({ ".mcp.json": "{" });
    const results = await Promise.all([
      run(["--root", good, "--json"]),
      run(["--root", bad, "--json"]),
      run(["--root", join(good, "missing"), "--json"]),
      run(["--json"]),
    ]);
    expect(results.map(({ code }) => code)).toEqual([0, 1, 2, 0]);
    for (const { stdout, stderr } of results) {
      expect(JSON.parse(stdout).schemaVersion).toBe(1);
      expect(stdout).not.toContain("\u001b");
      expect(stderr).toBe("");
    }
    expect(JSON.parse(results[1]?.stdout ?? "")).toMatchObject({
      coverage: { mode: "root", complete: true },
      summary: { verdict: "problems", errors: 1 },
      findings: [{ code: "AH-1001", component: "config", id: "file", source: ".mcp.json" }],
    });
    expect(requests).toBe(0);
  });

  it("rejects wrong options without repeating them", async () => {
    for (const args of [[`--${MARKER}`], ["--root"], ["--root", ".", "--root", "."]]) {
      const { code, stdout, stderr } = await run(args);
      expect(code).toBe(2);
      expect(stdout).toBe("");
      expect(stderr).toMatch(/^Error: /);
      expect(stderr).not.toContain(MARKER);
    }
  });

  it("prints no secret in either format", async () => {
    const root = folder({
      ...BROKEN_PLUGIN,
      "mcp.json": json({
        $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
        mcpServers: { a: { type: "stdio", command: "x", env: { API_KEY: `sk-${MARKER}` } } },
      }),
      ".mcp.json": json({
        mcpServers: {
          a: { command: "x", args: ["--token", MARKER], env: { TOKEN: MARKER, B: 1 } },
          b: { type: "http", url: `ftp://user:${MARKER}@example.com/?key=${MARKER}` },
          [`https://example.com/?key=${MARKER}`]: {},
        },
      }),
      ".codex/config.toml": `key = "${MARKER}"\nbroken = ${MARKER}\n`,
      ".agents/skills/a/SKILL.md": `---\nname: [${MARKER}\n---\n${MARKER}`,
      ".env": `TOKEN=${MARKER}`,
    });
    for (const args of [
      ["--root", root],
      ["--root", root, "--json"],
    ]) {
      const { code, stdout, stderr } = await run(args);
      expect(code).toBe(1);
      expect(stdout).toContain("AH-3004");
      expect(stdout + stderr).not.toContain(MARKER);
    }
  });
});
