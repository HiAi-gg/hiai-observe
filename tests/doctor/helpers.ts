import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll } from "vitest";
import type { Report } from "../../packages/hiai-observe/src/doctor/types.js";

const created: string[] = [];

afterAll(() => {
  for (const folder of created) rmSync(folder, { recursive: true, force: true });
});

/** A temporary folder with the given files. */
export function folder(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "observe-doctor-test-")));
  created.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

export const skill = (name: string, description = "Does a thing", body = "Steps.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

export const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export const mcp = (mcpServers: unknown) => json({ mcpServers });

export const SCHEMA = (version: string, file = "plugin") =>
  `https://agent-plugins.org/schemas/${version}/${file}.schema.json`;

export const VALID_PLUGIN = {
  "plugin.json": json({ $schema: SCHEMA("1.0.0"), name: "good-plugin" }),
  "skills/hello/SKILL.md": skill("hello"),
};

export const BROKEN_PLUGIN = {
  "plugin.json": json({ $schema: SCHEMA("1.0.0"), name: "bad--name" }),
  "mcp.json": json({
    $schema: SCHEMA("1.0.0", "mcp"),
    mcpServers: { broken: { type: "carrier-pigeon" } },
  }),
  "skills/bad/SKILL.md": "---\nname: bad\n---\n",
  "notes.log": "a private note",
};

export const codes = (report: Report) => report.findings.map(({ code }) => code).sort();

export const check = (report: Report, source: string) =>
  report.coverage.checks.find((item) => item.source === source);
