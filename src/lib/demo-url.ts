import type { Config } from "./config.js";

const DEFAULT_DEMO_URL = "http://localhost:8001";

type DemoUrlConfig = Pick<Config, "PORT" | "OBSERVE_URL" | "BETTER_AUTH_URL">;

function normalizeHttpUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid --url value: "${raw}" (expected an http:// or https:// URL)`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Invalid --url protocol: "${parsed.protocol}" (expected http: or https:)`);
  }
  return raw.replace(/\/+$/, "");
}

function parseUrlFlag(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--url") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("--url requires a value (for example: --url https://observe.example.com)");
      }
      return normalizeHttpUrl(next);
    }
    if (arg?.startsWith("--url=")) {
      const value = arg.slice("--url=".length);
      if (!value) {
        throw new Error("--url requires a value (for example: --url=https://observe.example.com)");
      }
      return normalizeHttpUrl(value);
    }
  }
  return undefined;
}

/**
 * Resolve the dashboard base URL printed by `scripts/demo.ts`.
 * Precedence: `--url` CLI flag > non-default `OBSERVE_URL` > non-default `BETTER_AUTH_URL` > `http://localhost:${PORT}`.
 */
export function resolveDemoUrl(argv: readonly string[], cfg: DemoUrlConfig): string {
  const fromFlag = parseUrlFlag(argv);
  if (fromFlag) return fromFlag;

  const observeUrl = cfg.OBSERVE_URL.replace(/\/+$/, "");
  if (observeUrl !== DEFAULT_DEMO_URL) return observeUrl;

  const authUrl = cfg.BETTER_AUTH_URL.replace(/\/+$/, "");
  if (authUrl !== DEFAULT_DEMO_URL) return authUrl;

  return `http://localhost:${cfg.PORT}`;
}
