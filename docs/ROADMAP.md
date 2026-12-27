# Roadmap

What we want to build next, in rough order. Open an issue to propose something or to say what matters to you. Shipped work is in the [changelog](../CHANGELOG.md).

## Next

| Area | Item |
|---|---|
| Access | User roles, invitations, single sign-on (OIDC), audit log |
| Access | Write-only ingest keys that are safe in a browser |
| Errors | Apply uploaded source maps to stack traces |
| Hosts | Containers, temperature and GPU in the ready-made host agent |
| Uptime | Heartbeat (push) monitors, Docker health, several status pages per project |

## Later

| Area | Item |
|---|---|
| AI | Compare models by cost, latency and errors; import evaluation scores |
| Errors | Session health, user feedback, resolve an issue from a notification |
| Logs | Syslog and Vector input, side-by-side live view of several containers |
| Traces | OTLP over gRPC, tail sampling |
| Dashboards | Custom widgets, views across projects |
| Alerts | Detection of unusual error rates and latency |

## Under consideration

| Area | Item |
|---|---|
| Scale | Separate worker process, read replicas, ClickHouse or TimescaleDB storage |
