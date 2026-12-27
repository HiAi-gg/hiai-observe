/**
 * MCP over Streamable HTTP at /api/mcp, so an agent needs only the URL and a key.
 *
 * Stateless and read-only. Each tool call goes back through the app with the
 * caller's own key, so scoping and rate limits are those of the REST API.
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Elysia } from "elysia";
import { createObserveMcpServer } from "../../packages/hiai-observe/src/mcp-server.js";
import { config } from "../lib/config.js";

const MCP_PATH = "/api/mcp";

type Dispatch = (request: Request) => Response | Promise<Response>;

function requestKey(request: Request): string | undefined {
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  return bearer ?? request.headers.get("x-api-key")?.trim();
}

export function mcpRoutes(dispatch: Dispatch) {
  return new Elysia().all(
    MCP_PATH,
    async ({ request }) => {
      // A browser session is not enough: MCP clients always send a key.
      const apiKey = requestKey(request);
      if (!apiKey) return Response.json({ error: "Unauthorized" }, { status: 401 });
      if (request.method !== "POST") {
        // No server-sent stream and no session to delete.
        return new Response(null, { status: 405, headers: { Allow: "POST" } });
      }

      const server = createObserveMcpServer({
        baseUrl: config.BETTER_AUTH_URL || new URL(request.url).origin,
        apiKey,
        fetch: async (url, init) => dispatch(new Request(url, init)),
      });
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      return transport.handleRequest(request);
    },
    { parse: "none" },
  );
}
