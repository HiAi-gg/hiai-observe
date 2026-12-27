# Agent ingest protocol

`POST /api/agent/ingest` with a project API key accepts one report from one host.

| Field | Content |
|---|---|
| `hostId` | Your name for the host. Stored as `<projectId>:<hostId>`, so projects cannot overwrite each other |
| `hostStats` | `cpu` (%), `memory` and `memoryTotal` (MB), `disk` and `diskTotal` (GB), `load` (three numbers), `network` (`rx`, `tx` bytes), `cores` (% per core) |
| `containers` | Optional container snapshots |
| `gpu` | Optional GPU snapshots |
| `hostInfo` | Optional OS, kernel, CPU model, architecture, uptime |

`memoryTotal`, `diskTotal` and `cores` are optional, but the dashboard needs the totals to show percentages. The limit is 60 reports per minute per host. [api.md](api.md#agent-ingest-b13b) has a full example.

The ready-made client is `hiai-observe-agent` in `@hiai-gg/hiai-observe`. It needs Bun and Linux:

| Variable | Default | |
|---|---|---|
| `HIAI_OBSERVE_URL` | `http://localhost:8001` | Address of Observe |
| `HIAI_OBSERVE_API_KEY` | none | Project key |
| `HOST_ID` | host name | Name of this host |
| `INTERVAL` | `30` | Seconds between reports |
