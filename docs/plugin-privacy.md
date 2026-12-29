# HiAi Observe plugin privacy

The HiAi Observe skill, CLI and local MCP server connect your coding agent to the Observe instance you choose. HiAi does not operate a relay for these requests. A self-hosted instance is operated by you or your organization.

## What the plugin handles

The server reads the instance URL and project key from the client configuration or environment. It uses the key to authenticate requests to that instance. Tool arguments can include project identifiers, search text, time ranges and filters. Results can include error messages, stack traces, log excerpts, usage, model costs, traces and infrastructure details. The server does not send the key as a tool result. A local server can change an issue's status if you explicitly enable writes.

## Where data goes

The client receives tool results and may include them in messages to its model provider. Check the client's privacy, history and retention settings before connecting sensitive projects. The local server does not maintain a separate history of tool results. The instance, client, model provider and any proxies may retain data under their own settings. Package installers may contact GitHub, npm or the skills directory during installation.

Use a project key, keep it in the client's secret store or environment and use HTTPS for remote instances. Remove the integration and revoke its key to stop access. Removing a plugin does not erase existing conversations or telemetry. Contact the instance operator for retention or deletion requests and your client provider for conversation history.

For questions, [contact HiAi](https://hiai.gg/contact). Report vulnerabilities through [the security policy](../SECURITY.md). Keep keys, private logs and personal information out of public issues.
