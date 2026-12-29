/**
 * MCP tools over the Observe API. Used by the `hiai-observe-mcp` stdio command
 * and by the server's own `/api/mcp` endpoint, so both offer the same tools.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export interface ObserveMcpOptions {
  /** Base URL of the Observe instance. */
  baseUrl: string;
  /** Project key or instance admin key. */
  apiKey: string | undefined;
  /** Adds the tools that change data. */
  allowWrites?: boolean;
  /** Replaces the global fetch, for example to call the API in process. */
  fetch?: (url: URL, init: RequestInit) => Promise<Response>;
}

type Query = Record<string, string | number | undefined>;

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

const projectId = z
  .string()
  .describe("Project id (optional; defaults to the key's project)")
  .optional();

export function createObserveMcpServer(options: ObserveMcpOptions): McpServer {
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  const send = options.fetch ?? ((url: URL, init: RequestInit) => fetch(url, init));
  const server = new McpServer({ name: "hiai-observe", version: "0.3.5" });

  /** Call the Observe API and return parsed JSON (or throw with a readable message). */
  async function call(path: string, query?: Query, patch?: unknown): Promise<unknown> {
    if (!options.apiKey) {
      throw new Error(
        "HIAI_OBSERVE_API_KEY is not set. Create a key in Observe under Settings, then set it for this MCP server.",
      );
    }
    const url = new URL(`${baseUrl}${path}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
      }
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${options.apiKey}` };
    if (patch) headers["Content-Type"] = "application/json";
    const res = await send(
      url,
      patch ? { method: "PATCH", headers, body: JSON.stringify(patch) } : { headers },
    );
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Observe API ${res.status} on ${path}: ${text.slice(0, 300)}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  /** Resolve a project id: use the explicit one, else the first project the key can see. */
  let cachedProjectId: string | undefined;
  async function resolveProjectId(explicit?: string): Promise<string> {
    if (explicit) return explicit;
    if (cachedProjectId) return cachedProjectId;
    const res = (await call("/api/projects")) as { projects?: Array<{ id: string }> };
    const id = res.projects?.[0]?.id;
    if (!id) throw new Error("No project found — pass projectId explicitly.");
    cachedProjectId = id;
    return id;
  }

  /** Register a tool that maps args to an API call and returns JSON text. */
  function tool(
    name: string,
    description: string,
    inputSchema: z.ZodRawShape,
    run: (args: Record<string, unknown>) => Promise<unknown>,
    readOnly = true,
  ) {
    // MCP SDK + Zod infers a recursive input type that TS 5.8 cannot instantiate
    // (TS2589). The runtime contract is still { description, inputSchema, handler }.
    const register = server.registerTool.bind(server) as (
      n: string,
      config: {
        description: string;
        inputSchema: z.ZodRawShape;
        annotations: { readOnlyHint: boolean; openWorldHint: boolean; destructiveHint: boolean };
      },
      handler: (args: Record<string, unknown>) => Promise<ToolResult>,
    ) => void;
    const annotations = {
      readOnlyHint: readOnly,
      openWorldHint: false,
      destructiveHint: !readOnly,
    };
    register(
      name,
      { description, inputSchema, annotations },
      async (args: Record<string, unknown>) => {
        try {
          const data = await run(args ?? {});
          return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
        } catch (err) {
          return {
            isError: true,
            content: [
              { type: "text" as const, text: err instanceof Error ? err.message : String(err) },
            ],
          };
        }
      },
    );
  }

  tool(
    "observe_dashboard",
    "Unified overview: 24h error count, uptime %, active containers, trace count, recent issues.",
    {},
    () => call("/api/dashboard"),
  );

  tool(
    "observe_list_issues",
    "List error-tracking issues, newest first. Filter by status/level and full-text search.",
    {
      status: z.enum(["unresolved", "resolved", "ignored"]).optional(),
      level: z.enum(["error", "warning", "info", "debug"]).optional(),
      search: z.string().optional(),
      limit: z.number().int().min(1).max(100).default(20),
    },
    (a) =>
      call("/api/issues", {
        status: a.status as string,
        level: a.level as string,
        search: a.search as string,
        limit: a.limit as number,
      }),
  );

  tool(
    "observe_get_issue",
    "Full detail for one issue: stack trace, metadata, and recent events. Pass the traceId of an event with traceStored=true to observe_get_trace to see what led to the error.",
    { id: z.string().describe("Issue id") },
    (a) => call(`/api/issues/${encodeURIComponent(String(a.id))}`),
  );

  tool(
    "observe_ai_cost",
    "AI/LLM token usage and estimated cost, grouped by model, agent, or workflow.",
    {
      projectId,
      groupBy: z.enum(["model", "agent", "workflow"]).default("model"),
      from: z.string().describe("ISO start time (optional)").optional(),
      to: z.string().describe("ISO end time (optional)").optional(),
    },
    async (a) =>
      call("/api/traces/stats", {
        projectId: await resolveProjectId(a.projectId as string),
        groupBy: a.groupBy as string,
        from: a.from as string,
        to: a.to as string,
      }),
  );

  tool(
    "observe_list_traces",
    "List recent AI/agent traces. Filter by workflow, agent, or status.",
    {
      workflowName: z.string().optional(),
      agentName: z.string().optional(),
      status: z.string().optional(),
      limit: z.number().int().min(1).max(100).default(20),
    },
    (a) =>
      call("/api/traces", {
        workflowName: a.workflowName as string,
        agentName: a.agentName as string,
        status: a.status as string,
        limit: a.limit as number,
      }),
  );

  tool(
    "observe_get_trace",
    "All spans of one trace with timing, status, model, tokens, and attributes, plus the issues reported inside it. Pass the traceId to observe_search_logs for its logs.",
    { traceId: z.string().min(1).describe("Trace id, as returned by observe_list_traces") },
    (a) => call(`/api/traces/${encodeURIComponent(String(a.traceId))}`),
  );

  tool(
    "observe_uptime",
    "Uptime monitors and their current status (HTTP/DNS/Ping/Keyword/gRPC).",
    { projectId },
    async (a) => {
      const { monitors } = (await call("/api/monitors", {
        project_id: a.projectId as string,
      })) as { monitors: Record<string, unknown>[] };
      // Request headers, body and credentials of a monitor are not for the model.
      return {
        monitors: monitors.map(({ headers, body, authValue, ...monitor }) => monitor),
      };
    },
  );

  tool(
    "observe_search_logs",
    "Search stored container and OTLP logs by text, level, container, or traceId.",
    {
      search: z.string().optional(),
      level: z.string().optional(),
      container: z.string().optional(),
      traceId: z
        .string()
        .regex(/^(?!0{32}$)[A-Fa-f0-9]{32}$/)
        .optional(),
      limit: z.number().int().min(1).max(200).default(50),
    },
    (a) =>
      call("/api/logs", {
        search: a.search as string,
        level: a.level as string,
        container: a.container as string,
        traceId: a.traceId as string,
        limit: a.limit as number,
      }),
  );

  tool(
    "observe_infrastructure",
    "Current host resources (CPU/RAM/disk), running containers, and GPU stats.",
    {},
    async () => {
      const [hosts, containers, gpu] = await Promise.all([
        call("/api/infrastructure/hosts").catch((e) => ({ error: String(e) })),
        call("/api/infrastructure/containers").catch((e) => ({ error: String(e) })),
        call("/api/infrastructure/gpu").catch((e) => ({ error: String(e) })),
      ]);
      return { hosts, containers, gpu };
    },
  );

  tool(
    "observe_alerts",
    "Configured alert rules and recent alert history.",
    { limit: z.number().int().min(1).max(100).default(20) },
    async (a) => {
      const [rules, history] = await Promise.all([
        call("/api/alerts"),
        call("/api/alerts/history", { limit: a.limit as number }).catch((e) => ({
          error: String(e),
        })),
      ]);
      return { rules, history };
    },
  );

  tool(
    "observe_search",
    "Full-text search across issues, traces, events, and logs. Cross-entity type filter.",
    {
      q: z.string().describe("Search query (required)"),
      type: z.enum(["issues", "traces", "events", "logs"]).optional(),
      projectId,
    },
    async (a) =>
      call("/api/search", {
        q: a.q as string,
        type: a.type as string,
        projectId: await resolveProjectId(a.projectId as string),
      }),
  );

  tool(
    "observe_list_releases",
    "List releases with deployment health and status, newest first.",
    {
      projectId,
      limit: z.number().int().min(1).max(100).default(20),
    },
    async (a) =>
      call("/api/releases", {
        projectId: await resolveProjectId(a.projectId as string),
        limit: a.limit as number,
      }),
  );

  tool("observe_list_team", "List team members for a project.", { projectId }, async (a) =>
    call("/api/team", { projectId: await resolveProjectId(a.projectId as string) }),
  );

  tool(
    "observe_list_incidents",
    "List incidents, newest first. Filter by status (investigating/identified/monitoring/resolved).",
    {
      status: z.enum(["investigating", "identified", "monitoring", "resolved"]).optional(),
      limit: z.number().int().min(1).max(100).default(20),
    },
    (a) =>
      call("/api/incidents", {
        status: a.status as string,
        limit: a.limit as number,
      }),
  );

  tool(
    "observe_get_notifications",
    "Get notification channel configuration for a project (Telegram, Discord, SMTP, webhooks).",
    { projectId },
    async (a) =>
      call("/api/notifications", {
        projectId: await resolveProjectId(a.projectId as string),
      }),
  );

  tool(
    "observe_list_events",
    "List error events for a specific issue, newest first.",
    {
      issueId: z.string().describe("Issue id (required)"),
      limit: z.number().int().min(1).max(100).default(20),
    },
    (a) =>
      call("/api/events", {
        issueId: a.issueId as string,
        limit: a.limit as number,
      }),
  );

  tool(
    "observe_log_stats",
    "Aggregated log statistics (counts by level, container, time bucket).",
    { projectId },
    async (a) =>
      call("/api/logs/stats", {
        projectId: await resolveProjectId(a.projectId as string),
      }),
  );

  tool(
    "observe_get_badge",
    "Public SVG badge URL for a project's current status or uptime, with Markdown to embed it.",
    {
      slug: z.string().describe("Project slug"),
      type: z.enum(["status", "uptime"]).default("status"),
    },
    async (a) => {
      const url = `${baseUrl}/api/badges/${encodeURIComponent(String(a.slug))}/${a.type}`;
      return { url, markdown: `![${a.type}](${url})` };
    },
  );

  tool(
    "observe_list_saved_searches",
    "List saved search queries for a project.",
    { projectId },
    async (a) =>
      call("/api/saved-searches", {
        projectId: await resolveProjectId(a.projectId as string),
      }),
  );

  tool(
    "observe_get_maintenance",
    "List scheduled maintenance windows for a project.",
    { projectId },
    async (a) =>
      call("/api/maintenance", {
        projectId: await resolveProjectId(a.projectId as string),
      }),
  );

  tool(
    "observe_export",
    "Export issues/traces/logs data for offline analysis (CSV or JSON).",
    {
      type: z.enum(["issues", "traces", "logs"]).describe("Data type to export"),
      format: z.enum(["csv", "json"]).default("json"),
      from: z.string().describe("ISO start time (optional)").optional(),
      to: z.string().describe("ISO end time (optional)").optional(),
    },
    (a) =>
      call(`/api/export/${a.type}`, {
        format: a.format as string,
        from: a.from as string,
        to: a.to as string,
      }),
  );

  if (options.allowWrites) {
    tool(
      "observe_update_issue",
      "Change the status of an issue, for example to resolved after a fix is verified.",
      {
        id: z.string().describe("Issue id"),
        status: z.enum(["unresolved", "resolved", "ignored"]),
      },
      (a) =>
        call(`/api/issues/${encodeURIComponent(String(a.id))}`, undefined, { status: a.status }),
      false,
    );
  }

  return server;
}
