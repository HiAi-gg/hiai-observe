#!/usr/bin/env node
import { collectContainers } from "./agent-docker.js";
import { collectGpu } from "./agent-gpu.js";
/**
 * @hiai-gg/hiai-observe (hiai-observe-agent) — lightweight host metrics collector for HiAi Observe.
 *
 * Reads CPU, memory, disk, network and uptime of the host (from /proc on
 * Linux), then POSTs a snapshot to
 * `${HIAI_OBSERVE_URL}/api/agent/ingest` every `INTERVAL` seconds.
 *
 * Configuration (env):
 *   HIAI_OBSERVE_URL — base URL of the HiAi Observe server (default: http://localhost:8001)
 *   HOST_ID     — stable identifier for this host (default: os.hostname())
 *   INTERVAL    — seconds between reports (default: 30)
 *   HIAI_OBSERVE_API_KEY — project API key
 *
 * OBSERVE_URL and API_KEY are accepted as older names.
 */

import { statfs } from "node:fs/promises";
import os from "node:os";

// ── Config ──────────────────────────────────────────────────────────────────

const OBSERVE_URL = (
  process.env.HIAI_OBSERVE_URL ??
  process.env.OBSERVE_URL ??
  "http://localhost:8001"
).replace(/\/+$/, "");
const HOST_ID = process.env.HOST_ID ?? os.hostname();
const INTERVAL = Math.max(1, Number.parseInt(process.env.INTERVAL ?? "30", 10) || 30);
const API_KEY = process.env.API_KEY ?? process.env.HIAI_OBSERVE_API_KEY ?? "";
const ENDPOINT = `${OBSERVE_URL}/api/agent/ingest`;

// ── Stat collection ─────────────────────────────────────────────────────────

interface ProcStat {
  idle: number;
  total: number;
}

const prevCpu: ProcStat = { idle: 0, total: 0 };

async function readCpuPercent(): Promise<number> {
  try {
    const content = await Bun.file("/proc/stat").text();
    const line = content.split("\n")[0] ?? "";
    const parts = line.split(/\s+/).slice(1).map(Number);
    const idle = (parts[3] ?? 0) + (parts[4] ?? 0);
    const total = parts.reduce((a, b) => a + b, 0);
    const diffIdle = idle - prevCpu.idle;
    const diffTotal = total - prevCpu.total;
    prevCpu.idle = idle;
    prevCpu.total = total;
    if (diffTotal <= 0) return 0;
    return Math.round((1 - diffIdle / diffTotal) * 10000) / 100;
  } catch {
    return 0;
  }
}

async function readLoadAvg(): Promise<[number, number, number]> {
  try {
    const content = await Bun.file("/proc/loadavg").text();
    const parts = content.trim().split(/\s+/);
    return [parseFloat(parts[0] ?? "0"), parseFloat(parts[1] ?? "0"), parseFloat(parts[2] ?? "0")];
  } catch {
    return [0, 0, 0];
  }
}

async function readDiskGb(): Promise<{ used: number; total: number }> {
  try {
    const { blocks, bfree, bsize } = await statfs("/");
    const gb = (n: number) => Math.round(((n * bsize) / 1024 ** 3) * 100) / 100;
    return { used: gb(blocks - bfree), total: gb(blocks) };
  } catch {
    return { used: 0, total: 0 };
  }
}

async function readNetworkBytes(): Promise<{ rx: number; tx: number }> {
  try {
    const content = await Bun.file("/proc/net/dev").text();
    let rx = 0;
    let tx = 0;
    for (const line of content.split("\n").slice(2)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 10) continue;
      const iface = (parts[0] ?? "").replace(":", "");
      if (iface === "lo") continue;
      rx += parseInt(parts[1] ?? "0", 10);
      tx += parseInt(parts[9] ?? "0", 10);
    }
    return { rx, tx };
  } catch {
    return { rx: 0, tx: 0 };
  }
}

async function readMemoryMb(): Promise<{ used: number; total: number }> {
  const total = os.totalmem();
  let available = os.freemem();
  try {
    // MemAvailable counts reclaimable page cache as free; plain "free" does not.
    const match = /^MemAvailable:\s+(\d+) kB/m.exec(await Bun.file("/proc/meminfo").text());
    if (match) available = Number(match[1]) * 1024;
  } catch {
    // Not Linux: os.freemem() is the best answer.
  }
  return {
    used: Math.round((total - available) / 1024 ** 2),
    total: Math.round(total / 1024 ** 2),
  };
}

async function readKernelRelease(): Promise<string> {
  try {
    return (await Bun.file("/proc/sys/kernel/osrelease").text()).trim();
  } catch {
    return os.release();
  }
}

async function collectSnapshot(): Promise<Record<string, unknown>> {
  const [cpu, load, disk, net, kernel, memory, containers, gpu] = await Promise.all([
    readCpuPercent(),
    readLoadAvg(),
    readDiskGb(),
    readNetworkBytes(),
    readKernelRelease(),
    readMemoryMb(),
    collectContainers(),
    collectGpu(),
  ]);

  return {
    hostId: HOST_ID,
    hostStats: {
      cpu,
      memory: memory.used,
      memoryTotal: memory.total,
      disk: disk.used,
      diskTotal: disk.total,
      load,
      network: net,
    },
    containers,
    ...(gpu.length ? { gpu } : {}),
    hostInfo: {
      os: `${os.type()} ${os.release()}`,
      kernel,
      cpuModel: os.cpus()[0]?.model ?? "unknown",
      cores: os.cpus().length,
      arch: os.arch(),
      uptime: Math.round(os.uptime()),
    },
  };
}

// ── HTTP report loop ────────────────────────────────────────────────────────

interface ReportResult {
  ok: boolean;
  status: number;
  error?: string;
}

async function reportOnce(): Promise<ReportResult> {
  const body = await collectSnapshot();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (API_KEY) {
    headers["X-API-Key"] = API_KEY;
  }

  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      return { ok: false, status: response.status, error: text || response.statusText };
    }
    return { ok: true, status: response.status };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

function log(level: "info" | "warn" | "error", msg: string, extra?: Record<string, unknown>): void {
  const ts = new Date().toISOString();
  const tail = extra ? ` ${JSON.stringify(extra)}` : "";
  const line = `[${ts}] [${level.toUpperCase()}] [hiai-agent] ${msg}${tail}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

// ── Entry ───────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  log("info", "starting hiai-agent", {
    hostId: HOST_ID,
    endpoint: ENDPOINT,
    intervalSeconds: INTERVAL,
    pid: process.pid,
    bun: typeof Bun !== "undefined" ? Bun.version : "node",
  });

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log("info", "received signal, shutting down", { signal });
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  // Initial report immediately, then on interval.
  const tick = async () => {
    const result = await reportOnce();
    if (result.ok) {
      log("info", "reported host stats", { hostId: HOST_ID, status: result.status });
    } else {
      log("warn", "report failed", { hostId: HOST_ID, status: result.status, error: result.error });
    }
  };

  // /proc/stat counts since boot: take a first reading so CPU is a current value.
  await readCpuPercent();
  await Bun.sleep(1000);

  await tick();
  setInterval(() => void tick(), INTERVAL * 1000);
}

// This collector reads host metrics via Bun APIs (Bun.file).
// On Node it can't run — fail with a clear message instead of a cryptic crash.
if (typeof Bun === "undefined") {
  console.error(
    "hiai-observe-agent requires the Bun runtime (it reads host metrics via Bun APIs).\n" +
      "Install Bun (https://bun.sh), then: bunx --bun -p @hiai-gg/hiai-observe hiai-observe-agent",
  );
  process.exit(1);
}

main().catch((err) => {
  log("error", "fatal", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
