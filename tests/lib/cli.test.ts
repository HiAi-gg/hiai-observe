import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("../../packages/hiai-observe/src/cli.ts", import.meta.url));
const ISSUE_ID = "9e107d04-a45b-426d-9ba3-ef916e0bd5b8";
const TRACE_ID = "17f674154a38769d99972e4c90a071ff";

/** Response bodies in the shape the API returns them. */
const RESPONSES: Record<string, unknown> = {
  "/api/issues": {
    data: [{ id: ISSUE_ID, title: "TypeError: cart", status: "unresolved", count: 2 }],
    total: 1,
  },
  "/api/traces": {
    data: [{ traceId: TRACE_ID, name: "agent run", status: "ok", durationMs: 12 }],
    total: 1,
  },
  "/api/logs": {
    data: { logs: [{ containerName: "api", level: "ERROR", message: "boom", timestamp: 0 }] },
  },
  "/api/alerts": {
    items: [
      {
        id: "a",
        name: "Errors",
        severity: "critical",
        isActive: true,
        condition: { type: "error_rate", operator: "gt", threshold: 5 },
      },
    ],
  },
  "/api/alerts/history": { items: [{ alertId: "a", triggeredAt: "2026-12-27T10:00:00Z" }] },
};

let server: Server;

beforeAll(async () => {
  server = createServer((req, res) => {
    const body = RESPONSES[new URL(req.url ?? "/", "http://x").pathname];
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? { error: "Not found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterAll(() => {
  server.close();
});

function run(...args: string[]): Promise<{ code: number | null; output: string }> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve) => {
    const child = spawn("bun", [CLI, ...args], {
      env: {
        ...process.env,
        HIAI_OBSERVE_URL: `http://127.0.0.1:${port}`,
        HIAI_OBSERVE_API_KEY: "ho_test",
      },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => resolve({ code, output }));
  });
}

describe("hiai-observe CLI", () => {
  it.each([
    ["issues", ISSUE_ID, "TypeError: cart"],
    ["traces", TRACE_ID, "12ms"],
    ["logs", "error", "boom"],
    ["alerts", "error_rate gt 5", "2026-12-27 10:00:00"],
  ])("%s prints the rows the API returns", async (command, ...expected) => {
    const { code, output } = await run(command);
    expect(code).toBe(0);
    for (const text of expected) expect(output).toContain(text);
  });

  it("prints raw JSON with --json", async () => {
    const { output } = await run("issues", "--json");
    expect(JSON.parse(output)).toEqual(RESPONSES["/api/issues"]);
  });

  it("fails with a readable message", async () => {
    const { code, output } = await run("issue", "missing");
    expect(code).toBe(1);
    expect(output).toContain("HTTP 404: Not found");
  });
});
