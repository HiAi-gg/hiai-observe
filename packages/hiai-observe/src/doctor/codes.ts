import type { Severity } from "./types.js";

interface CodeInfo {
  severity: Severity;
  explanation: string;
  action: string;
}

const info = (severity: Severity, explanation: string, action: string): CodeInfo => ({
  severity,
  explanation,
  action,
});

/** Problems found by Observe itself. Codes are stable: never reuse one. */
export const OBSERVE_CODES = {
  "AH-1001": info(
    "error",
    "The configuration file has a syntax error, so the client cannot load it.",
    "Fix the syntax at the reported line.",
  ),
  "AH-1002": info(
    "error",
    "The configuration has an unexpected structure.",
    "Check the section against the client's documentation.",
  ),
  "AH-2001": info(
    "info",
    "The folder is in a skills directory but has no SKILL.md.",
    "Add SKILL.md, or move the folder elsewhere.",
  ),
  "AH-2002": info(
    "error",
    "SKILL.md has no valid YAML frontmatter.",
    "Start the file with a valid YAML block between two --- lines.",
  ),
  "AH-2003": info(
    "error",
    "The skill has no name in its frontmatter.",
    "Add a name to the frontmatter.",
  ),
  "AH-2004": info(
    "error",
    "The skill has no description, so the agent cannot tell when to use it.",
    "Add a description to the frontmatter.",
  ),
  "AH-2005": info(
    "info",
    "Identical copies of a skill share one name in the same scope.",
    "Keep one copy.",
  ),
  "AH-2006": info(
    "warning",
    "Different skills share one name in the same scope.",
    "Rename one of them.",
  ),
  "AH-3001": info(
    "error",
    "The MCP server has neither a command nor a URL.",
    "Add a command for a local server or a URL for a remote one.",
  ),
  "AH-3002": info(
    "error",
    "The MCP server has both a command and a URL.",
    "Keep only the field that matches the transport.",
  ),
  "AH-3003": info(
    "error",
    "A field of the MCP server is empty or has the wrong type.",
    "Correct the listed field.",
  ),
  "AH-3004": info(
    "error",
    "The MCP server URL is not valid for its transport.",
    "Use a full http(s) URL, or ws(s) for a WebSocket server.",
  ),
  "AH-3005": info(
    "error",
    "The MCP server uses a field that its transport does not support.",
    "Remove the listed field or change the transport.",
  ),
  "AH-3006": info(
    "warning",
    "The configuration refers to an environment variable that is not set here. The server itself was not contacted.",
    "Set the variable where the client starts, or add a default if the client supports one.",
  ),
  "AH-3007": info(
    "warning",
    "The client reserves this MCP server name and skips the entry.",
    "Rename the server.",
  ),
  "AH-3008": info(
    "error",
    "The MCP server has a URL but no type, so Claude Code reads it as a local command.",
    "Add the type: http, sse or ws.",
  ),
  "AH-3009": info(
    "error",
    "The MCP server type is not one the client supports.",
    "Use stdio, http, sse or ws.",
  ),
  "AH-3010": info(
    "info",
    "The client ignores a field of this MCP server.",
    "Check the spelling, or remove the field.",
  ),
  "AH-4001": info(
    "critical",
    "A link in the plugin points outside the plugin folder.",
    "Replace the link with a real file inside the plugin.",
  ),
  "AH-4002": info(
    "error",
    "The native plugin manifest is not a valid JSON object.",
    "Fix the JSON syntax of the manifest.",
  ),
} as const satisfies Record<string, CodeInfo>;

export type ObserveCode = keyof typeof OBSERVE_CODES;

/**
 * Short texts for Agent Plugins Doctor codes. Doctor's own messages can quote the
 * plugin, so they are never shown.
 */
export const DOCTOR_CODES: Record<string, { explanation: string; action: string }> = {
  "DOC-1001": {
    explanation: "The manifest misses a required field.",
    action: "Add the field to plugin.json.",
  },
  "DOC-1002": { explanation: "The plugin name is not valid.", action: "Correct the name." },
  "DOC-1003": { explanation: "The plugin name is too long.", action: "Shorten the name." },
  "DOC-1004": {
    explanation: "The manifest has an unknown top-level field.",
    action: "Remove the field or move it to extensions.",
  },
  "DOC-1005": {
    explanation: "An extension key has the wrong format.",
    action: "Use a reverse-domain key.",
  },
  "DOC-1006": {
    explanation: "The author object has a field that is not allowed.",
    action: "Remove the field.",
  },
  "DOC-1007": {
    explanation: "The manifest has the wrong $schema URL.",
    action: "Use the URL of the targeted specification version.",
  },
  "DOC-1008": {
    explanation: "The manifest does not match the Agent Plugins schema.",
    action: "Correct plugin.json.",
  },
  "DOC-1009": {
    explanation: "The extensions field is not an object.",
    action: "Make extensions an object.",
  },
  "DOC-2001": {
    explanation: "The skill name differs from its folder name.",
    action: "Make both names equal.",
  },
  "DOC-2002": {
    explanation: "The skill misses a required field.",
    action: "Add the name and the description.",
  },
  "DOC-2003": {
    explanation: "The skill description is too long.",
    action: "Shorten the description.",
  },
  "DOC-2004": {
    explanation: "The skill compatibility text is too long.",
    action: "Shorten the text.",
  },
  "DOC-2005": {
    explanation: "The allowed-tools field is malformed.",
    action: "Correct the field.",
  },
  "DOC-2006": {
    explanation: "The skill body is very large.",
    action: "Move details to reference files.",
  },
  "DOC-2099": {
    explanation: "The skill could not be loaded.",
    action: "Correct the frontmatter of SKILL.md.",
  },
  "DOC-3001": {
    explanation: "The MCP server type is not supported.",
    action: "Use stdio, streamable-http or sse.",
  },
  "DOC-3002": {
    explanation: "The command of a local MCP server is not valid.",
    action: "Correct the command.",
  },
  "DOC-3003": {
    explanation: "The MCP server sets a reserved variable.",
    action: "Remove the variable.",
  },
  "DOC-3004": {
    explanation: "The MCP working directory is not inside the plugin.",
    action: "Use a path relative to the plugin.",
  },
  "DOC-3005": {
    explanation: "The URL of a remote MCP server is not valid.",
    action: "Correct the URL.",
  },
  "DOC-3006": {
    explanation: "The MCP server headers are not valid.",
    action: "Remove duplicates and use text values.",
  },
  "DOC-3007": {
    explanation: "The plugin's mcp.json could not be loaded.",
    action: "Correct mcp.json and its $schema.",
  },
  "DOC-3008": {
    explanation: "An MCP server entry in the plugin is not valid.",
    action: "Correct the entry in mcp.json.",
  },
  "DOC-4001": {
    explanation: "A path in the plugin leaves the plugin folder.",
    action: "Use paths inside the plugin.",
  },
  "DOC-4002": {
    explanation: "A link in the plugin leaves the plugin folder.",
    action: "Replace the link with a real file.",
  },
  "DOC-4003": {
    explanation: "The plugin seems to contain a secret.",
    action: "Remove the secret, then replace it at its provider.",
  },
  "DOC-5001": {
    explanation: "The plugin has no plugin.json.",
    action: "Add plugin.json at the plugin root.",
  },
  "DOC-5002": {
    explanation: "A skill folder name is not valid.",
    action: "Rename the folder.",
  },
  "DOC-5003": {
    explanation: "The plugin root has an unexpected file.",
    action: "Move or remove it if it is not needed.",
  },
  "DOC-6001": {
    explanation: "The specification version is not supported.",
    action: "Target a supported version.",
  },
  "DOC-6002": { explanation: "The plugin uses a deprecated field.", action: "Replace the field." },
  "DOC-7001": {
    explanation: "A JSON file is not in the canonical format.",
    action: "Format it with two spaces.",
  },
  "DOC-7002": {
    explanation: "The skill frontmatter has style issues.",
    action: "Clean up the frontmatter.",
  },
  "DOC-7003": {
    explanation: "SKILL.md has a second frontmatter block.",
    action: "Keep one block.",
  },
  "DOC-8001": {
    explanation: "The plugin's hooks file is not valid.",
    action: "Correct hooks.json.",
  },
};

/** Stands in an upload for a Doctor code that this version does not know. */
export const UNKNOWN_CODE = "DOC-0000";

export const UNKNOWN_DOCTOR_CODE = {
  explanation: "Agent Plugins Doctor reported a problem.",
  action: "Look the code up in the Agent Plugins Doctor documentation.",
};
