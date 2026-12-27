# HiAi Observe — Production Deployment Guide

This guide covers deploying HiAi Observe in production with proper security, TLS, and operational best practices.

## Prerequisites

- Docker with Compose 2.24 or newer
- A domain name (for TLS) or internal network setup
- `openssl` for key generation

## 1. Create `.env`

```bash
git clone https://github.com/HiAi-gg/hiai-observe.git && cd hiai-observe

cat > .env <<EOF
DOMAIN=observe.example.com
DB_PASS=$(openssl rand -hex 24)
REDIS_PASS=$(openssl rand -hex 24)
HIAI_OBSERVE_API_KEY=ho_$(openssl rand -hex 24)
ADMIN_API_KEY=$(openssl rand -hex 32)
ENCRYPTION_KEY=$(openssl rand -hex 32)
EOF
chmod 600 .env
```

Keep a copy of this file in a safe place. Without `ENCRYPTION_KEY`, saved notification credentials cannot be read.

`DB_PASS` applies when the database is created. To change it later, change it in PostgreSQL first.

To use your own PostgreSQL or Redis, add `OBSERVE_DATABASE_URL` or `OBSERVE_REDIS_URL`. See [configuration.md](configuration.md) for the rest.

## 2. Choose how people sign in

By default the dashboard asks for an API key. For email and password accounts, add:

```bash
echo "BETTER_AUTH_SECRET=$(openssl rand -hex 32)" >> .env
```

**Create the first account right after the start.** Until it exists, anyone who opens the site can create it. After that, sign-up closes. Every account can manage the whole instance.

## 3. Start

Point the DNS record of `DOMAIN` at the server and open ports 80 and 443. Then:

```bash
docker compose -f docker-compose.prod.yml up -d --wait
curl -fsS https://observe.example.com/api/health
```

This starts the app, PostgreSQL 18, Redis 8, a read-only Docker socket proxy, and Caddy, which gets a TLS certificate. Only Caddy publishes ports.

## 4. TLS and Reverse Proxy

### Caddy (included)

The production compose includes Caddy which automatically handles:
- TLS certificate provisioning (Let's Encrypt)
- TLS certificate renewal
- HTTP→HTTPS redirect
- Security headers (nosniff, DENY frame, strict referrer)

### Custom Reverse Proxy

If using nginx or another proxy instead of Caddy, ensure:

1. **WebSocket support** — the log viewer uses WebSocket (`/ws/logs`):
   ```nginx
   location /ws/ {
       proxy_pass http://app:8001;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_set_header Host $host;
       proxy_read_timeout 86400;
   }
   ```

2. **Security headers**:
   ```nginx
   add_header X-Content-Type-Options nosniff;
   add_header X-Frame-Options DENY;
   add_header Referrer-Policy strict-origin-when-cross-origin;
   ```

3. **Health check endpoint** — expose `/api/health` for uptime monitoring.

## 5. Docker Socket Security

HiAi Observe monitors Docker containers by reading the Docker socket. This is a **security-sensitive configuration**.

### Docker Socket Proxy

HiAi Observe monitors containers through a read-only `tecnativa/docker-socket-proxy` service configured in `docker-compose.yml` and `docker-compose.prod.yml`. Only `CONTAINERS`, `EVENTS`, and `SYSTEM` GET endpoints are enabled (`POST=0`, `EXEC=0`, `IMAGES=0`, `NETWORKS=0`, etc.). Never expose port `2375` outside the internal Compose network.

### What HiAi Observe Uses the Socket For

- Listing running containers (`docker ps`)
- Reading container stats (`docker stats` — non-blocking snapshot)
- Streaming container logs (`docker logs --follow`)

All operations are read-only. HiAi Observe never creates, stops, or modifies containers.

## 6. Backups

```bash
# PostgreSQL
docker compose -f docker-compose.prod.yml exec postgres \
  pg_dump -U observe hiai_observe > backup-$(date +%Y%m%d).sql

# Restore
docker compose -f docker-compose.prod.yml exec -T postgres \
  psql -U observe hiai_observe < backup-20260607.sql
```

Automated backup guidance: see [docs/backup.md](backup.md).

## 7. Network Security

### Don't Expose Ports Directly

The production compose binds the app to `8001` internally. Only Caddy should be publicly accessible on ports 80/443.

### Internal-Only Services

PostgreSQL and Redis should **never** be exposed to the public internet. They run on the internal `observe` Docker network.

### Firewall Rules

If running on a VPS, restrict inbound traffic:

```bash
# Allow only HTTPS
ufw allow 443/tcp
ufw allow 80/tcp   # For HTTP→HTTPS redirect
ufw deny 8001/tcp  # Block direct app access
```

## 8. Monitoring HiAi Observe Itself

HiAi Observe exposes its own metrics:

```bash
# Health check
curl -fsS https://observe.example.com/api/health

# Prometheus metrics
curl -fsS https://observe.example.com/metrics
```

For self-monitoring, configure an external uptime check (e.g., cron job, Uptime Kuma, or Healthchecks.io) to ping `/api/health` every 60 seconds.

Set `HEALTH_PING_URL` in `.env` to enable external health pings.

### Dependency telemetry evidence

- `hiai_observe_dependency_samples_total` measures telemetry received from each fixed source. Check this series before interpreting a zero error count.
- `hiai_observe_dependency_failures_total` counts explicit HTTP 401, HTTP 502 and Redis NOPERM observations. OTLP uses accepted client spans with standard status attributes. The Docker log worker uses explicit HTTP status fields and known Redis ACL error shapes from matching service containers. The Observe rate limiter has a separate source for its own Redis ACL failures.
- Sources can report the same operation. Compare their rates separately. The counters reset with the process and do not imply that an uninstrumented dependency is healthy. They contain fixed labels only.
- Docker discovery refreshes the existing stream set every 30 seconds. A failed discovery keeps active streams, and a replacement container includes its startup logs since the preceding successful discovery. The counters observe frames before log sampling; storage controls still apply to log contents. This does not start outbound dependency probes.


## 9. Resource Limits

The production compose sets memory limits:

| Service | Limit | Reservation |
|---|---|---|
| app | 512MB | 128MB |
| postgres | 256MB | — |
| redis | 256MB | — |
| caddy | — | — |

Adjust based on your traffic. For high-volume ingestion, increase the app limit to 1GB.

### Log Streaming Limits (Critical for Small VPS)

If your VPS has <512MB RAM or you run many containers, add these aggressive limits to `.env`:

```bash
# Per-container: max 100 lines/sec (default 1000)
LOG_MAX_LINES_PER_SEC=100
# Keep only 10% of logs (default 100%)
LOG_SAMPLE_RATE=0.1
# Small buffer before backpressure (default 10000)
LOG_MAX_BUFFER_SIZE=1000
# Flush every 2 seconds instead of 500ms
LOG_BATCH_INTERVAL_MS=2000
# Only 1 concurrent DB insert (default 3)
LOG_MAX_CONCURRENT_INSERTS=1
# Exclude noisy containers entirely
LOG_EXCLUDE_CONTAINERS=postgres,redis,mongo,outline
```

These settings reduce log worker memory usage by ~500x compared to defaults. The rate limiter and backpressure prevent runaway memory growth even during log storms.

## 10. Updating

Read the upgrade notes in the [changelog](../CHANGELOG.md), then back up the database (section 6) and run:

```bash
git pull
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d --wait
curl -fsS https://observe.example.com/api/health
```

Migrations run when the app starts. The app is down for a few seconds. To go back, set `OBSERVE_IMAGE` to the previous image and start again.

## Security Checklist

- [ ] API key, database password and Redis password are random
- [ ] The first account exists, if you use `BETTER_AUTH_SECRET`
- [ ] `BETTER_AUTH_ALLOW_SIGNUP` is not `true`
- [ ] No project key (`ho_…`) is in a browser bundle; ingest keys (`hoi_…`) are fine
- [ ] TLS configured via Caddy or reverse proxy
- [ ] Docker socket mounted read-only or via socket proxy
- [ ] `.env` is gitignored and never committed
- [ ] Ports 8001, 5432, 6379 not exposed publicly
- [ ] `ENCRYPTION_KEY` set for notification token encryption
- [ ] `CORS_ORIGIN` restricted to your domain

## Troubleshooting

### Startup Warnings

If you see warnings about missing `REDIS_URL`, `HIAI_OBSERVE_API_KEY`, or weak keys, check your `.env` configuration. Warnings only appear when `NODE_ENV=production`.

### TLS Certificate Errors

- Ensure `DOMAIN` is set and DNS points to your server
- Check Caddy logs: `docker compose -f docker-compose.prod.yml logs caddy`
- Caddy needs port 80 open for ACME challenge

### Connection Refused

- Verify PostgreSQL and Redis are healthy: `docker compose -f docker-compose.prod.yml ps`
- Check internal DNS resolution from the app container
- With your own database, check that `OBSERVE_DATABASE_URL` is reachable from inside the container; `localhost` there means the container

### Minimal Docker API profile for Observe

Keep the gateway on Observe's private network and expose no host port.

| Method and path | Consumer | Accepted query |
| --- | --- | --- |
| `GET /containers/json` | Docker log discovery and statistics | Empty |
| `GET /containers/<64 lowercase hex characters>/logs` | Docker log stream | `follow=1&stdout=1&stderr=1&timestamps=1`, with optional numeric `since` |
| `GET /containers/<64 lowercase hex characters>/stats` | Container statistics | `stream=false` |
| `GET /_ping` | Optional proxy health check | Empty |

The collector accepts Docker's optional version prefix `/v<major>.<minor>`. Enforce exact methods and canonical paths at the gateway and reject duplicate or extra query parameters. For a one-line manual log check, permit exactly `stdout=1&stderr=1&tail=1` on an operator-scoped path. Docker's `details` parameter must stay disabled because it can add environment variables and labels to the stream.

The general-purpose `CONTAINERS=1` switch also admits inspect, archive, and export. Enforce the path allowlist in front of the Docker socket. Container inspect exposes `Config.Env`. Keep Docker list responses private because their summary includes command and label metadata. Observe selects the fields it needs from the list.

Observe masks recognized credentials and environment dumps before new log records reach PostgreSQL or Redis and when retained logs are served. Keep secrets out of application logging at the source. Historical data at rest follows the existing retention policy.
