import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const version = (JSON.parse(read("package.json")) as { version: string }).version;

// Agents run the published package that the plugins pin, so every copy of the
// version has to move together.
describe("release version", () => {
  it.each([
    "frontend/package.json",
    "packages/hiai-observe/package.json",
    "plugin.json",
    "plugins/hiai-observe/.claude-plugin/plugin.json",
    "plugins/hiai-observe/.codex-plugin/plugin.json",
  ])("%s matches package.json", (path) => {
    expect((JSON.parse(read(path)) as { version: string }).version).toBe(version);
  });

  it.each([
    "plugins/hiai-observe/.claude-plugin/plugin.json",
    "plugins/hiai-observe/codex.mcp.json",
  ])("%s pins the npm package", (path) => {
    expect(read(path)).toContain(`"@hiai-gg/hiai-observe@${version}"`);
  });

  it.each(["docker-compose.yml", "docker-compose.prod.yml"])("%s pins the image", (path) => {
    expect(read(path)).toContain(`vgalibov/hiai-observe:${version}`);
  });

  it("the Mastra exporter reports it", () => {
    expect(read("packages/hiai-observe/src/mastra/index.ts")).toContain(
      `EXPORTER_VERSION = "${version}"`,
    );
  });

  it("the MCP server reports it", () => {
    expect(read("packages/hiai-observe/src/mcp-server.ts")).toContain(`version: "${version}"`);
  });
});

describe("MCP Registry", () => {
  it("uses the verified npm name, tagged version and CLI subcommand", () => {
    const manifest = JSON.parse(read("server.json"));
    const pkg = JSON.parse(read("packages/hiai-observe/package.json"));
    expect(manifest.name).toBe("io.github.HiAi-gg/hiai-observe");
    expect(pkg.mcpName).toBe(manifest.name);
    expect(manifest.version).toBe(version);
    expect(manifest.packages).toMatchObject([
      {
        registryType: "npm",
        identifier: pkg.name,
        version,
        transport: { type: "stdio" },
        packageArguments: [{ type: "positional", value: "mcp" }],
        environmentVariables: [
          { name: "HIAI_OBSERVE_URL" },
          { name: "HIAI_OBSERVE_API_KEY", isSecret: true, isRequired: true },
        ],
      },
    ]);
  });
});
