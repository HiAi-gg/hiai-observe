/** Structure of MCP server entries. Rules follow Codex 0.180 and Claude Code 2.1. */
import { type Place, type Recorder, safeName, safeVariable } from "./recorder.js";

type Table = Record<string, unknown>;

export const isTable = (value: unknown): value is Table =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";
const isTextList = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const isTextTable = (value: unknown): value is Record<string, string> =>
  isTable(value) && Object.values(value).every((item) => typeof item === "string");

const isUrl = (value: string, schemes: string[]) => {
  try {
    return schemes.includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

type Env = Record<string, string | undefined>;

class Entry {
  constructor(
    private readonly out: Recorder,
    private readonly place: Place,
    readonly id: string,
    private readonly env: Env,
  ) {}

  find(code: Parameters<Recorder["find"]>[1], detail?: string): void {
    this.out.find(this.place, code, this.id, { detail });
  }

  /** Report a field that is present with a wrong type. */
  field(server: Table, name: string, valid: (value: unknown) => boolean): void {
    if (server[name] !== undefined && !valid(server[name])) this.find("AH-3003", name);
  }

  variable(name: string): void {
    // An empty value counts as set in both clients.
    if (this.env[name] === undefined) this.find("AH-3006", safeVariable(name));
  }
}

function forEachServer(
  servers: Table,
  out: Recorder,
  place: Place,
  env: Env,
  check: (server: Table, entry: Entry, name: string) => void,
): void {
  for (const [index, [name, server]] of Object.entries(servers).entries()) {
    const entry = new Entry(out, place, safeName(name, `server ${index + 1}`), env);
    if (isTable(server)) check(server, entry, name);
    else entry.find("AH-1002");
  }
}

const CODEX_STDIO = ["args", "env", "env_vars", "cwd"];
const CODEX_HTTP = [
  "bearer_token_env_var",
  "http_headers",
  "env_http_headers",
  "http_headers_helper",
  "http_headers_helper_env_vars",
  "oauth",
  "oauth_resource",
  "auth",
];
const CODEX_FIELDS = new Set([
  ...CODEX_STDIO,
  ...CODEX_HTTP,
  "command",
  "url",
  "bearer_token",
  "default_tools_approval_mode",
  "disabled_tools",
  "enabled",
  "enabled_tools",
  "environment_id",
  "name",
  "omit_tools_from",
  "required",
  "scopes",
  "startup_readiness",
  "startup_timeout_ms",
  "startup_timeout_sec",
  "supports_parallel_tool_calls",
  "tool_input_schema_max_bytes",
  "tool_timeout_sec",
  "tools",
]);

export function checkCodexServers(servers: Table, out: Recorder, place: Place, env: Env): void {
  forEachServer(servers, out, place, env, (server, entry) => {
    for (const name of Object.keys(server)) {
      if (!CODEX_FIELDS.has(name)) entry.find("AH-3010", safeName(name, "(hidden)"));
    }
    entry.field(server, "enabled", (value) => typeof value === "boolean");
    const remote = server.url !== undefined;
    if (server.command !== undefined && remote) return entry.find("AH-3002");
    if (server.command === undefined && !remote) return entry.find("AH-3001");
    // Codex refuses to start on these.
    for (const name of [...(remote ? CODEX_STDIO : CODEX_HTTP), "bearer_token"]) {
      if (server[name] !== undefined) entry.find("AH-3005", name);
    }

    if (!remote) {
      entry.field(server, "command", isText);
      entry.field(server, "args", isTextList);
      entry.field(server, "env", isTextTable);
      entry.field(server, "cwd", isText);
      const { env_vars: list } = server;
      if (list === undefined) return;
      if (!Array.isArray(list)) return entry.find("AH-3003", "env_vars");
      for (const item of list) {
        const name = isTable(item) ? item.name : item;
        if (!isText(name)) entry.find("AH-3003", "env_vars");
        // Other sources are remote: the variable does not have to exist here.
        else if (!isTable(item) || item.source === undefined || item.source === "local") {
          entry.variable(name);
        }
      }
      return;
    }

    if (!isText(server.url)) entry.find("AH-3003", "url");
    else if (!isUrl(server.url, ["http:", "https:"])) entry.find("AH-3004");
    entry.field(server, "http_headers", isTextTable);
    entry.field(server, "bearer_token_env_var", isText);
    entry.field(server, "env_http_headers", isTextTable);
    if (isText(server.bearer_token_env_var)) entry.variable(server.bearer_token_env_var);
    if (isTextTable(server.env_http_headers)) {
      for (const name of Object.values(server.env_http_headers)) entry.variable(name);
    }
  });
}

const CLAUDE_RESERVED = new Set([
  "workspace",
  "claude-in-chrome",
  "computer-use",
  "Claude Preview",
  "Claude Browser",
]);
const CLAUDE_REMOTE = new Set(["http", "streamable-http", "sse", "ws"]);
const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}/g;

export function checkClaudeServers(servers: Table, out: Recorder, place: Place, env: Env): void {
  forEachServer(servers, out, place, env, (server, entry, name) => {
    if (CLAUDE_RESERVED.has(name)) return entry.find("AH-3007");
    const { type = "stdio", command, url } = server;

    if (server.type === undefined && url !== undefined) {
      return entry.find(command === undefined ? "AH-3008" : "AH-3002");
    }
    if (type === "stdio") {
      if (command === undefined) return entry.find("AH-3001");
      entry.field(server, "command", isText);
      entry.field(server, "args", isTextList);
      entry.field(server, "env", isTextTable);
    } else if (typeof type === "string" && CLAUDE_REMOTE.has(type)) {
      if (url === undefined) return entry.find("AH-3001");
      const schemes = type === "ws" ? ["ws:", "wss:"] : ["http:", "https:"];
      if (!isText(url)) entry.find("AH-3003", "url");
      // The value of a variable is unknown here, and it can hold the whole address.
      else if (!url.includes("${") && !isUrl(url, schemes)) entry.find("AH-3004");
      entry.field(server, "headers", isTextTable);
      entry.field(server, "headersHelper", isText);
    } else return entry.find("AH-3009");

    const texts = [command, url, server.args, server.env, server.headers].flatMap((value) =>
      isTable(value) ? Object.values(value) : value,
    );
    for (const text of texts) {
      if (typeof text !== "string") continue;
      for (const [, variable, fallback] of text.matchAll(REFERENCE)) {
        if (variable && fallback === undefined) entry.variable(variable);
      }
    }
  });
}
