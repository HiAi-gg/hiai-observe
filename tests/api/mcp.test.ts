import { describe, expect, it, vi } from "vitest";
import { mcpRoutes } from "../../src/api/mcp.js";

const HEADERS = {
  authorization: "Bearer ho_test",
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

function rpc(method: string, params: unknown = {}, headers: Record<string, string> = HEADERS) {
  return new Request("http://observe.test/api/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

describe("/api/mcp", () => {
  it("lists only read-only tools", async () => {
    const response = await mcpRoutes(vi.fn()).handle(rpc("tools/list"));
    const { result } = (await response.json()) as {
      result: {
        tools: Array<{
          name: string;
          annotations: { readOnlyHint: boolean; openWorldHint: boolean; destructiveHint: boolean };
        }>;
      };
    };
    expect(result.tools).toHaveLength(21);
    for (const tool of result.tools) {
      expect(tool.annotations).toMatchObject({
        readOnlyHint: true,
        openWorldHint: false,
        destructiveHint: false,
      });
    }
    expect(result.tools.map((tool) => tool.name)).not.toContain("observe_update_issue");
  });

  it("calls the API with the caller's own key", async () => {
    const dispatch = vi.fn(async () => Response.json({ data: [], total: 0 }));
    const response = await mcpRoutes(dispatch).handle(
      rpc("tools/call", { name: "observe_list_issues", arguments: { limit: 3 } }),
    );
    expect(response.status).toBe(200);
    const [request] = dispatch.mock.calls[0] as unknown as [Request];
    expect(new URL(request.url).pathname + new URL(request.url).search).toBe("/api/issues?limit=3");
    expect(request.headers.get("authorization")).toBe("Bearer ho_test");
  });

  it("reports an API failure as a tool error", async () => {
    const dispatch = async () => Response.json({ error: "Forbidden" }, { status: 403 });
    const response = await mcpRoutes(dispatch).handle(
      rpc("tools/call", { name: "observe_dashboard", arguments: {} }),
    );
    const { result } = (await response.json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("403");
  });

  it("keeps the credentials of a monitor away from the model", async () => {
    const monitor = {
      name: "Shop",
      authValue: "s3cret",
      headers: { cookie: "s3cret" },
      body: "s3cret",
    };
    const dispatch = async () => Response.json({ monitors: [monitor] });
    const response = await mcpRoutes(dispatch).handle(
      rpc("tools/call", { name: "observe_uptime", arguments: {} }),
    );
    const text = await response.text();
    expect(text).toContain("Shop");
    expect(text).not.toContain("s3cret");
  });

  it("requires a key and answers GET with 405", async () => {
    const app = mcpRoutes(vi.fn());
    const { authorization: _, ...noKey } = HEADERS;
    expect((await app.handle(rpc("tools/list", {}, noKey))).status).toBe(401);
    const get = new Request("http://observe.test/api/mcp", {
      headers: { authorization: "Bearer ho_test" },
    });
    expect((await app.handle(get)).status).toBe(405);
  });
});
