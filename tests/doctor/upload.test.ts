import { spawn } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Upload, uploadSchema } from "../../packages/hiai-observe/src/doctor/contract.js";
import { scan } from "../../packages/hiai-observe/src/doctor/scan.js";
import type { Report } from "../../packages/hiai-observe/src/doctor/types.js";
import { toUpload } from "../../packages/hiai-observe/src/doctor/upload.js";
import { BROKEN_PLUGIN, folder, mcp, skill } from "./helpers.js";

const CLI = fileURLToPath(new URL("../../packages/hiai-observe/src/cli.ts", import.meta.url));
const MARKER = "MARKER-7f3a";

let server: Server;
let reply = { status: 201, body: `{"id":"1","duplicate":false}`, headers: {} };
let received: Array<{ url?: string; auth?: string; body: string }> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      received.push({ url: req.url, auth: req.headers.authorization, body });
      res.writeHead(reply.status, { "content-type": "application/json", ...reply.headers });
      res.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
beforeEach(() => {
  received = [];
  reply = { status: 201, body: `{"id":"1","duplicate":false}`, headers: {} };
});
afterAll(() => {
  server.close();
});

const localUrl = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

function run(root: string, home: string, env: Record<string, string> = {}, args: string[] = []) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(
      "bun",
      [CLI, "doctor", "--root", root, "--json", "--upload", "--environment", "dev-01", ...args],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          HIAI_OBSERVE_URL: localUrl(),
          HIAI_OBSERVE_API_KEY: `ho_${MARKER}`,
          ...env,
        },
      },
    );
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

const secrets = () =>
  folder({
    ...BROKEN_PLUGIN,
    ".mcp.json": mcp({
      "very-private-server": { command: "x", args: ["--token", MARKER], env: { B: 1 } },
      other: { type: "http", url: `ftp://user:${MARKER}@example.com/?key=${MARKER}` },
    }),
    ".codex/config.toml": `broken = ${MARKER}\n`,
    ".agents/skills/private-skill/SKILL.md": `---\nname: [${MARKER}\n---\n${MARKER}`,
  });

describe("doctor --upload", () => {
  it("sends codes, counts and hashes, and nothing that names a file or an object", async () => {
    const root = secrets();
    const home = folder();
    const { code, stdout, stderr } = await run(root, home);
    expect(code).toBe(1);
    const report = JSON.parse(stdout) as Report;
    expect(stderr).toBe("Sent the summary of dev-01 to Observe.\n");
    expect(received).toHaveLength(1);
    const [{ url, auth, body } = { body: "" }] = received;
    expect(url).toBe("/api/agent-health/scans");
    expect(auth).toBe(`Bearer ho_${MARKER}`);

    const summary = uploadSchema.parse(JSON.parse(body));
    expect(summary.scanId).toBe(report.scanId);
    expect(summary.findings.map((f) => f.code)).toEqual(report.findings.map((f) => f.code));
    expect(summary.summary).toEqual({
      checked: report.summary.checked,
      critical: report.summary.critical,
      errors: report.summary.errors,
      warnings: report.summary.warnings,
      info: report.summary.info,
    });
    for (const { source, id, explanation } of report.findings) {
      expect(body).not.toContain(source);
      if (id !== "file") expect(body).not.toContain(`"${id}"`);
      expect(body).not.toContain(explanation);
    }
    for (const text of [MARKER, "private", root, home, "SKILL.md", "/tmp"]) {
      expect(body).not.toContain(text);
      expect(stderr).not.toContain(text);
    }
  });

  it("keeps the hashes between runs and starts over with a new key", async () => {
    const root = secrets();
    const home = folder();
    const hashes = async (where = home) => {
      await run(root, where);
      const { scopeId, findings } = JSON.parse(received.at(-1)?.body ?? "") as Upload;
      return [scopeId, ...findings.map((f) => f.fingerprint)];
    };
    const first = await hashes();
    expect(await hashes()).toEqual(first);

    const keys = join(home, ".config/hiai-observe/agent-health");
    expect(readdirSync(keys)).toEqual(["dev-01.key"]);
    const file = join(keys, "dev-01.key");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(received.map(({ body }) => body).join()).not.toContain(
      readFileSync(file, "utf8").trim(),
    );

    const other = await hashes(folder());
    expect(other).toHaveLength(first.length);
    expect(other.some((hash) => first.includes(hash))).toBe(false);

    writeFileSync(file, "damaged");
    const { code, stderr } = await run(root, home);
    expect(code).toBe(2);
    expect(stderr).toContain("damaged");
  });

  it("keeps the local report and returns 2 when the upload fails", async () => {
    const root = folder({ ".agents/skills/a/SKILL.md": skill("a") });
    const home = folder();
    const leak = JSON.stringify({ error: MARKER });
    const cases: Array<[typeof reply, Record<string, string>, string, number]> = [
      [{ status: 401, body: leak, headers: {} }, {}, "did not accept", 1],
      [{ status: 409, body: leak, headers: {} }, {}, "another summary", 1],
      [{ status: 500, body: leak, headers: {} }, {}, "answered with 500", 1],
      [{ status: 307, body: leak, headers: { location: "/elsewhere" } }, {}, "not be reached", 1],
      [reply, { HIAI_OBSERVE_URL: "http://127.0.0.1:9" }, "not be reached", 0],
      [reply, { HIAI_OBSERVE_URL: `http://${MARKER}.example.com` }, "must use https", 0],
      [reply, { HIAI_OBSERVE_URL: MARKER }, "not a valid URL", 0],
      [reply, { HIAI_OBSERVE_API_KEY: "" }, "Set HIAI_OBSERVE_API_KEY", 0],
    ];
    for (const [answer, env, message, requests] of cases) {
      received = [];
      reply = answer;
      const { code, stdout, stderr } = await run(root, home, env);
      expect(code, message).toBe(2);
      expect((JSON.parse(stdout) as Report).summary.verdict).toBe("ok");
      expect(stderr).toContain(message);
      expect(stderr).not.toContain(MARKER);
      expect(received).toHaveLength(requests);
    }
  }, 30_000);

  it("needs both options and a plain environment name", async () => {
    const root = folder();
    for (const args of [["--environment"], ["--environment", `a/${MARKER}`]]) {
      const { code, stderr, stdout } = await run(root, folder(), {}, args);
      expect(code).toBe(2);
      expect(stdout + stderr).not.toContain(MARKER);
    }
    expect(received).toHaveLength(0);
  });
});

describe("toUpload", () => {
  const options = (root: string) => ({
    environment: "dev-01",
    root,
    cwd: root,
    home: root,
    env: {},
  });

  it("marks areas that were not requested", async () => {
    const root = folder({ ".mcp.json": mcp({ a: { command: "x" } }) });
    const report = await scan({ ...options(root), filters: ["mcp"] });
    const { coverage } = uploadSchema.parse(toUpload(report, options(root), "k"));
    expect(coverage.filter((c) => c.reason === "not-requested").map((c) => c.component)).toEqual([
      "skill",
      "plugin",
    ]);
  });

  it("replaces a Doctor code that this version does not know", async () => {
    const root = folder({ ".mcp.json": "{" });
    const report = await scan({ ...options(root), filters: ["mcp"] });
    const [finding] = report.findings;
    if (!finding) throw new Error("No finding");
    const known = toUpload(report, options(root), "k").findings[0];
    finding.code = "DOC-9999";
    const unknown = uploadSchema.parse(toUpload(report, options(root), "k")).findings[0];
    expect(unknown?.code).toBe("DOC-0000");
    expect(unknown?.fingerprint).not.toBe(known?.fingerprint);
  });
});
