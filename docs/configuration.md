# HiAi Observe — Configuration Reference

## Environment Variables

All configuration is done through environment variables. Copy `.env.example` to `.env` and set the values for your deployment.

### Core Server

| Variable | Required | Default | Description |
|---|---|---|---|
| `DATABASE_URL` | Yes | — | PostgreSQL connection string (`postgresql://user:password@host:port/database`) |
| `REDIS_URL` | No | `redis://localhost:6379` | Redis connection string |
| `PORT` | No | `8001` | HTTP server port |
| `NODE_ENV` | No | `development` | `development`, `production`, or `test` |
| `LOG_LEVEL` | No | `info` | `debug`, `info`, `warn`, `error` |
| `HIAI_OBSERVE_API_KEY` | No | — | Bootstrap API key for the default admin project. Generate with `openssl rand -hex 24` |
| `CORS_ORIGIN` | No | `false` | Allowed CORS origin URL, or `false` to disable |
| `TRUST_PROXY` | No | — | Set `true` to trust `X-Forwarded-For` / `X-Real-IP` from a reverse proxy |
| `DOCKER_HOST` | No | — | Docker TCP URL (overrides `DOCKER_SOCKET`, e.g. socket proxy) |
| `HIAI_DISABLE_LOG_WORKER` | No | — | Set `1` to disable the Docker log stream worker |
| `OBSERVE_URL` | No | `http://localhost:8001` | Public URL of this instance (plugin/host integration) |

### Docker Compose

These variables exist only in the Compose files.

| Variable | Default | Description |
|---|---|---|
| `OBSERVE_DATABASE_URL` | bundled PostgreSQL | Use your own database. `DATABASE_URL` from `.env` is ignored by Compose |
| `OBSERVE_REDIS_URL` | bundled Redis | Use your own Redis. `REDIS_URL` from `.env` is ignored by Compose |
| `OBSERVE_IMAGE` | `vgalibov/hiai-observe:0.3.3` | Image to run, for example a digest |
| `OBSERVE_BIND` | `127.0.0.1` | Address of the published port (`docker-compose.yml`) |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | `observe`, `observe`, `hiai_observe` | Bundled database (`docker-compose.yml`) |
| `DOMAIN`, `DB_PASS`, `REDIS_PASS` | required | `docker-compose.prod.yml` |

### Docker Monitoring

| Variable | Required | Default | Description |
|---|---|---|---|
| `DOCKER_SOCKET` | No | `/var/run/docker.sock` | Path to Docker daemon socket |
| `DOCKER_API_VERSION` | No | — | Docker Engine API version to pin. Leave blank for auto-negotiation |
| `COLLECTION_INTERVAL_MS` | No | `30000` | Container/host stats collection interval (milliseconds) |
| `CONTAINER_INCLUDE` | No | — | Comma-separated container name **patterns** to include in stats collection |
| `CONTAINER_EXCLUDE` | No | — | Comma-separated container name **patterns** to exclude from stats collection |

> **Pattern matching**: Include and exclude lists use substring matching (`containerName.includes(pattern)`). Exclude takes precedence over include. If `CONTAINER_INCLUDE` is set, only matching containers are processed. If `CONTAINER_EXCLUDE` is set, matching containers are skipped.

### Log Streaming

| Variable | Required | Default | Description |
|---|---|---|---|
| `LOG_MAX_LINES_PER_SEC` | No | `1000` | Per-container log rate limit (lines/second, 0 = unlimited) |
| `LOG_MAX_BUFFER_SIZE` | No | `10000` | Max log entries buffered in memory before backpressure (0 = unlimited) |
| `LOG_BATCH_INTERVAL_MS` | No | `500` | Batch flush interval in milliseconds |
| `LOG_SAMPLE_RATE` | No | `1.0` | Fraction of logs to keep, `0.0`–`1.0` (1.0 = keep all) |
| `LOG_MAX_CONCURRENT_INSERTS` | No | `3` | Max concurrent DB insert promises (0 = unlimited) |
| `LOG_INCLUDE_CONTAINERS` | No | — | Comma-separated container name patterns to stream logs from |
| `LOG_EXCLUDE_CONTAINERS` | No | — | Comma-separated container name patterns to skip from log streaming |

> **Rate limiting**: Each container has an independent token bucket. When the limit is exceeded, log lines are dropped with a once-per-minute warning log. The bucket refills at `LOG_MAX_LINES_PER_SEC` tokens per second.

> **Backpressure**: When the in-memory buffer exceeds `LOG_MAX_BUFFER_SIZE`, reading from the Docker log stream is paused. Once the buffer is flushed to the database, streaming resumes automatically.

> **Sampling**: Applied before rate limiting. If `LOG_SAMPLE_RATE=0.1`, approximately 10% of log lines are kept. Useful for high-volume containers where you don't need every line.

### Notifications

| Variable | Required | Default | Description |
|---|---|---|---|
| `TELEGRAM_BOT_TOKEN` | No | — | Telegram bot token (from @BotFather) |
| `TELEGRAM_CHAT_ID` | No | — | Telegram chat/channel ID for alerts |
| `DISCORD_WEBHOOK_URL` | No | — | Discord webhook URL for alerts |
| `SMTP_HOST` | No | — | SMTP server hostname |
| `SMTP_PORT` | No | `587` | SMTP port. Requires TLS on 465 or STARTTLS on other ports. Use a valid server certificate. |
| `SMTP_USER` | No | — | SMTP username |
| `SMTP_PASS` | No | — | SMTP password |
| `SMTP_FROM` | No | — | From address for alert emails |
| `SLACK_WEBHOOK_URL` | No | — | Slack incoming webhook |
| `WEBHOOK_URL` | No | — | Generic webhook URL |
| `WEBHOOK_SECRET` | No | — | HMAC secret for `X-Hiai-Signature` |
| `PAGERDUTY_ROUTING_KEY` | No | — | PagerDuty Events API v2 routing key |
| `TEAMS_WEBHOOK_URL` | No | — | Microsoft Teams webhook |
| `NTFY_TOPIC` | No | — | ntfy topic |
| `NTFY_SERVER` | No | — | ntfy server URL |
| `GOTIFY_SERVER` | No | — | Gotify server URL |
| `GOTIFY_TOKEN` | No | — | Gotify app token |
| `PUSHOVER_USER_KEY` | No | — | Pushover user key |
| `PUSHOVER_TOKEN` | No | — | Pushover application token |

### Data Retention

| Variable | Required | Default | Description |
|---|---|---|---|
| `RETENTION_DAYS` | No | `30` | Default retention in days. The worker checks for overdue cleanup after startup and every 15 minutes. A successful cycle is valid for 24 hours. |
| `RETENTION_PRESERVE_BEFORE` | No | — | ISO UTC timestamp. Automatic and manual cleanup preserve records dated strictly before this instant. Set before upgrading to protect existing history. Removing it allows expired rows to be deleted on the next run. |

### Security & Auth

| Variable | Required | Default | Description |
|---|---|---|---|
| `ADMIN_API_KEY` | No | — | Separate API key for instance-wide admin endpoints (project CRUD, admin-bridge, health details) |
| `ENCRYPTION_KEY` | No | — | AES-256-GCM key for encrypting notification tokens at rest. Generate with `openssl rand -hex 32` |
| `BETTER_AUTH_SECRET` | No | — | Optional (32+ chars). Enables email/password login for the UI; leave unset for API-key mode |
| `BETTER_AUTH_URL` | No | `http://localhost:8001` | Public base URL used by Better Auth when enabled |
| `BETTER_AUTH_TRUSTED_ORIGINS` | No | — | Comma-separated extra trusted origins for Better Auth |
| `BETTER_AUTH_ALLOW_SIGNUP` | No | `false` | `true` keeps sign-up open after the first account. **Every account can manage the whole instance**, so never use it on a public server |
| `OBSERVE_INTERNAL_MONITOR_ORIGINS` | No | — | Exact origins on private addresses that HTTP monitors may reach, comma-separated, for example `http://api:3000` |
| `EMBED_ALLOWED_ORIGINS` | No | — | Comma-separated origins allowed to frame `/embed/*` and `/status/*` |
| `STATUS_PAGE_CSS` | No | — | Optional custom CSS injected into public status pages |
| `OBSERVE_TRACE_READ_GRANTS` | No | — | SHA-256 hashed project-bound trace metadata read credentials |
| `OBSERVE_ISSUE_READ_GRANTS` | No | — | SHA-256 hashed project-bound issue list read credentials |
| `OBSERVE_SENTRY_INGEST_GRANTS` | No | — | SHA-256 hashed project-bound idempotent Sentry ingest credentials |
| `OBSERVE_CAPACITY_RECOVERY_PROJECT_ID` | No | — | Optional project UUID allowed to recover acknowledged capacity episodes |

### External Integrations

| Variable | Required | Default | Description |
|---|---|---|---|
| `HEALTH_PING_URL` | No | — | URL to ping every 60s with health status (Uptime Kuma, Healthchecks.io, etc.) |
| `MODEL_PRICING` | No | — | JSON map of model pricing for AI cost estimation. Example: `{"my-finetuned-model":{"prompt":3,"completion":15}}` |

## Container Filtering Examples

### Only monitor specific containers

```bash
CONTAINER_INCLUDE=app,worker,api
# Only containers whose names contain "app", "worker", or "api" are monitored
```

### Exclude sidecar containers

```bash
CONTAINER_EXCLUDE=postgres,redis,nginx
# Containers with "postgres", "redis", or "nginx" in their name are skipped
```

### Combined: include app containers but exclude test runners

```bash
CONTAINER_INCLUDE=myproject
CONTAINER_EXCLUDE=test,ci-runner
```

## Log Streaming Tuning Examples

### Development (verbose, no limits)

```bash
LOG_MAX_LINES_PER_SEC=0
LOG_MAX_BUFFER_SIZE=0
LOG_SAMPLE_RATE=1.0
LOG_MAX_CONCURRENT_INSERTS=0
```

### Production (high-volume containers)

```bash
# 500 lines/sec per container
LOG_MAX_LINES_PER_SEC=500
# 5K buffer, 1s flush
LOG_MAX_BUFFER_SIZE=5000
LOG_BATCH_INTERVAL_MS=1000
# Keep 10% of logs for high-volume services
LOG_SAMPLE_RATE=0.1
# 2 concurrent inserts to reduce DB pressure
LOG_MAX_CONCURRENT_INSERTS=2
```

### Small VPS (<512MB RAM)

```bash
# Aggressive rate limiting and small buffer
LOG_MAX_LINES_PER_SEC=100
LOG_MAX_BUFFER_SIZE=1000
LOG_BATCH_INTERVAL_MS=2000
LOG_SAMPLE_RATE=0.1
LOG_MAX_CONCURRENT_INSERTS=1
# Exclude noisy infrastructure containers
LOG_EXCLUDE_CONTAINERS=postgres,redis,mongo,outline
```

## Configuration Validation

On startup, the server validates all numeric configuration values and logs warnings for invalid or out-of-range values, falling back to defaults. Check the startup logs for any configuration issues.

```bash
bun run start
# Look for: "[Config] LOG_MAX_LINES_PER_SEC=1000 (default)"
```

### Monitors for internal services

Uptime monitors cannot reach private addresses by default. Set `OBSERVE_INTERNAL_MONITOR_ORIGINS` to a comma-separated list of exact origins, for example `http://api:3000,http://worker:8080`, to allow HTTP monitors for those services. Scheme, host and port must match. Redirects from them and webhooks still follow the default block.

### Capacity episode recovery

Set `OBSERVE_CAPACITY_RECOVERY_PROJECT_ID` to the UUID of the capacity project to enable recovery for that project. The sender must already hold its scoped Sentry ingest grant. The API accepts fresh recovery observations against the latest acknowledged disk or inode critical event. Leave the variable unset to disable recovery.
