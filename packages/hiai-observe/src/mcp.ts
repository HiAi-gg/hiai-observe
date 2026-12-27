#!/usr/bin/env node
/**
 * HiAi Observe MCP server over stdio.
 *
 *   HIAI_OBSERVE_URL        base URL (default http://localhost:8001)
 *   HIAI_OBSERVE_API_KEY    project key (required)
 *   HIAI_OBSERVE_MCP_WRITE  "true" adds the tools that change data
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createObserveMcpServer } from "./mcp-server.js";

// Plugin hosts pass unset options as empty strings.
const baseUrl = process.env.HIAI_OBSERVE_URL || "http://localhost:8001";
const server = createObserveMcpServer({
  baseUrl,
  apiKey: process.env.HIAI_OBSERVE_API_KEY || undefined,
  allowWrites: process.env.HIAI_OBSERVE_MCP_WRITE === "true",
});

await server.connect(new StdioServerTransport());
console.error(`hiai-observe MCP server connected (${baseUrl})`);
