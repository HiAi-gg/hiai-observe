# Agent ingest protocol

`POST /api/agent/ingest` with a project API key accepts one report from one host.

| Field | Content |
|---|---|
| `hostId` | Your name for the host. Stored as `<projectId>:<hostId>`, so projects cannot overwrite each other |
| `hostStats` | `cpu` (%), `memory` and `memoryTotal` (MB), `disk` and `diskTotal` (GB), `load` (three numbers), `network` (`rx`, `tx` bytes), `cores` (% per core) |
| `containers` | Optional container snapshots |
| `gpu` | Optional array of NVIDIA snapshots. Each has `gpuIndex`, `utilizationPercent`, `memoryUsedMb`, `memoryTotalMb` and `temperatureC` (null if unavailable). The host agent skips GPU reporting if `nvidia-smi` fails or exceeds 800 ms. |
| `hostInfo` | Optional OS, kernel, CPU model, architecture, uptime |

`memoryTotal`, `diskTotal` and `cores` are optional, but the dashboard needs the totals to show percentages. The limit is 60 reports per minute per host. [api.md](api.md#agent-ingest-b13b) has a full example.

When the local Docker socket is readable, the agent also reports running container IDs,
names, status, CPU percentage and memory in MiB. It reads only the container list and
stats via `/var/run/docker.sock`. A missing or restricted socket leaves host reporting
enabled. **Docker socket access is effectively root access**, even with a read-only
socket mount. Do not grant the agent Docker access solely for host metrics.

The ready-made client is `hiai-observe-agent` in `@hiai-gg/hiai-observe`. It needs Bun and Linux:

| Variable | Default | |
|---|---|---|
| `HIAI_OBSERVE_URL` | `http://localhost:8001` | Address of Observe |
| `HIAI_OBSERVE_API_KEY` | none | Project key |
| `HOST_ID` | host name | Name of this host |
| `INTERVAL` | `30` | Seconds between reports |
