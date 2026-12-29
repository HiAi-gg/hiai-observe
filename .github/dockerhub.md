# HiAi Observe

**Ask your coding agent what broke, why, and what it cost.**

Self-hosted monitoring for small teams that build with AI: errors, LLM traces and cost, logs, uptime and servers in one place. Claude Code, Codex and any MCP client can query it. Data comes in from Sentry SDKs and OpenTelemetry.

## Quick start

The image needs PostgreSQL and Redis. The Compose file in the repository starts everything:

```bash
git clone https://github.com/HiAi-gg/hiai-observe.git
cd hiai-observe
echo "HIAI_OBSERVE_API_KEY=ho_$(openssl rand -hex 24)" > .env
docker compose up -d --wait
```

Open http://localhost:8001. To look around with sample data, run `docker compose exec app bun dist/demo.js`.

## Connect an agent

The [Claude Code and Codex plugins](https://github.com/HiAi-gg/hiai-observe#claude-code-and-codex-plugins) include the HiAi Observe skill. For other Agent Skills clients, run `npx skills add HiAi-gg/hiai-observe --skill hiai-observe` and [connect the MCP server](https://github.com/HiAi-gg/hiai-observe/blob/main/docs/integration.md#mcp) using a project key.

## With your own PostgreSQL and Redis

```bash
docker run -d -p 127.0.0.1:8001:8001 \
  -e DATABASE_URL=postgresql://user:password@db:5432/hiai_observe \
  -e REDIS_URL=redis://redis:6379 \
  -e HIAI_OBSERVE_API_KEY=ho_your_key \
  -v sourcemaps:/app/sourcemaps \
  vgalibov/hiai-observe
```

## Tags

- `0.3.5`: one release. Use this in production.
- `0.3`: the newest patch of a minor version.
- `latest`: the current `main` branch.

Platforms: `linux/amd64`, `linux/arm64`.

[Source and documentation](https://github.com/HiAi-gg/hiai-observe) · [Configuration](https://github.com/HiAi-gg/hiai-observe/blob/main/docs/configuration.md) · [Changelog](https://github.com/HiAi-gg/hiai-observe/blob/main/CHANGELOG.md) · MIT license
