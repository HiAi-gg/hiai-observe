/** The published spec and the routes the server registers must describe the same API. */
import { readdirSync } from "node:fs";
import { Elysia } from "elysia";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/store/db.js", () => ({ db: {} }));
vi.mock("../../src/store/redis.js", () => ({ redis: {} }));

const { buildSpec } = await import("../../src/lib/openapi.js");

/** Served, but not part of the public API. */
const UNDOCUMENTED = [
  /^GET \/(?:health|embed|status\/:x)$/, // legacy alias and HTML pages
  /^GET \/api\/health\/details$/,
  /^GET \/api\/logs\/stream$/, // server-sent events for the console
  /receipts/, // operator recovery of ingest receipts
  /^ALL \/api\/auth\/\*$/, // Better Auth's own endpoints
];

async function registeredRoutes() {
  const found = new Set<string>();
  for (const file of readdirSync("src/api").filter((name) => name.endsWith(".ts"))) {
    const module = (await import(`../../src/api/${file}`)) as Record<string, unknown>;
    for (const value of Object.values(module)) {
      if (!(value instanceof Elysia)) continue;
      for (const route of value.routes) {
        const path = route.path.replace(/:\w+/g, ":x").replace(/(.)\/$/, "$1");
        found.add(`${route.method} ${path}`);
      }
    }
  }
  return found;
}

describe("OpenAPI spec", () => {
  it("lists every public route and nothing else", async () => {
    const routes = await registeredRoutes();
    const documented = new Set(
      Object.entries(buildSpec().paths as Record<string, object>).flatMap(([path, methods]) =>
        Object.keys(methods).map(
          (method) => `${method.toUpperCase()} ${path.replace(/\{\w+\}/g, ":x")}`,
        ),
      ),
    );
    const missing = [...routes].filter(
      (route) => !documented.has(route) && !UNDOCUMENTED.some((pattern) => pattern.test(route)),
    );
    // Built in src/index.ts, or registered only under Bun.
    const elsewhere = ["GET /metrics", "GET /ws/logs", "POST /api/mcp"];
    const stale = [...documented].filter((r) => !routes.has(r) && !elsewhere.includes(r));
    expect({ missing, stale }).toEqual({ missing: [], stale: [] });
  });
});
