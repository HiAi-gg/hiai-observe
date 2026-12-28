import { randomUUID } from "node:crypto";
import { config, getMonitoringConfig } from "../lib/config.js";
import { createLogMessageRedactor } from "../lib/log-redaction.js";
import { logger } from "../lib/logger.js";
import { recordHiAiDockerLog } from "./dependency-signals.js";
import { logMetrics, logStreams, recordDropped, type StreamState } from "./log-health.js";

export interface LogEntry {
  id: string;
  container_id: string;
  container_name: string;
  stream: "stdout" | "stderr";
  message: string;
  timestamp: string;
  level?: string;
}

export interface LogContainer {
  id: string;
  name: string;
  image?: string;
  repository?: string;
}

const hiAiContainer = /^hiai-(?:admin|connect|kit|mail|marketing|mcp|observe|post|video)(?:-|$)/;
const hiAiImage =
  /^ghcr\.io\/hiai-gg\/hiai-(?:admin|connect|kit|mail|marketing|mcp|observe|post|video)(?:[-:@]|$)/;

const hiAiRepository =
  /^https:\/\/github\.com\/hiai-gg\/hiai-(?:admin|connect|kit|mail|marketing|mcp|observe|post|video)\/?$/i;

function isHiAiContainer(container: LogContainer): boolean {
  return (
    hiAiContainer.test(container.name) ||
    hiAiImage.test(container.image ?? "") ||
    hiAiRepository.test(container.repository ?? "")
  );
}

type LogBatchCallback = (entries: LogEntry[]) => void;

const BATCH_INTERVAL_MS = 100;
const BATCH_MAX_SIZE = 50;

export class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private dropCount: number;
  private lastDropLog: number;

  constructor(
    private capacity: number,
    private refillRate: number,
  ) {
    this.tokens = capacity;
    this.lastRefill = Date.now();
    this.dropCount = 0;
    this.lastDropLog = 0;
  }

  consume(): boolean {
    const now = Date.now();
    const elapsed = (now - this.lastRefill) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillRate);
    this.lastRefill = now;

    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }

    this.dropCount++;
    if (now - this.lastDropLog >= 60_000) {
      logger.warn("[log-streamer] Rate limit exceeded, dropping logs", { dropped: this.dropCount });
      this.dropCount = 0;
      this.lastDropLog = now;
    }
    return false;
  }

  reset(): void {
    this.tokens = this.capacity;
    this.lastRefill = Date.now();
    this.dropCount = 0;
  }
}

/**
 * Parse a Docker multiplexed stream frame.
 * Format: [stream_type(1)] [0 0 0] [size(4 big-endian)] [payload]
 * Returns parsed stream type and payload string.
 */
export function parseDockerLogFrame(
  buffer: Buffer,
): { stream: "stdout" | "stderr"; payload: string } | null {
  if (buffer.length < 8) return null;

  const streamType = buffer[0];
  const size = buffer.readUInt32BE(4);

  if (buffer.length < 8 + size) return null;

  const payload = buffer.subarray(8, 8 + size).toString("utf-8");
  const stream = streamType === 1 ? "stdout" : "stderr";

  return { stream, payload };
}

/**
 * Parse raw Docker log lines (non-multiplexed mode, e.g. with timestamps).
 * Lines look like: 2026-05-22T10:00:00.123456789Z message here
 */
export function parseRawLogLine(line: string): {
  timestamp: string;
  message: string;
} {
  const timestampMatch = line.match(
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)[ \t](.*)$/s,
  );
  if (timestampMatch) {
    return {
      timestamp: timestampMatch[1] ?? new Date().toISOString(),
      message: timestampMatch[2] ?? "",
    };
  }
  return { timestamp: new Date().toISOString(), message: line };
}

/**
 * Build fetch options for Docker API calls.
 * Supports both TCP (socket proxy) and unix socket modes.
 * The `unix` property is a Bun extension not in standard TS types.
 */
function dockerFetchOpts(
  dockerSocket: string,
  signal?: AbortSignal,
): { url: string; opts: RequestInit } {
  const cfg = getMonitoringConfig();
  if (cfg.dockerHost) {
    return {
      url: cfg.dockerHost,
      opts: signal ? { signal } : {},
    };
  }
  const unixOpts: RequestInit & { unix: string } = { unix: dockerSocket };
  if (signal) unixOpts.signal = signal;
  return { url: "http://localhost", opts: unixOpts };
}

/**
 * Attach to a container's log stream via Docker Engine API until stopped or disconnected.
 */
async function attachToContainerLogs(
  container: LogContainer,
  dockerSocket: string,
  controller: AbortController,
  onFrame: (entry: LogEntry) => void,
  canAccept: () => boolean,
  since: number,
  onConnect: () => void,
): Promise<void> {
  const { id: containerId, name: containerName } = container;
  const { url: baseUrl, opts } = dockerFetchOpts(dockerSocket, controller.signal);
  const query = new URLSearchParams({
    follow: "1",
    stdout: "1",
    stderr: "1",
    timestamps: "1",
    since: String(Math.floor(since / 1000)),
  });
  const url = `${baseUrl}${getMonitoringConfig().dockerApiPrefix}/containers/${containerId}/logs?${query}`;
  const response = await fetch(url, opts);
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Docker logs HTTP ${response.status}`);
  }
  if (controller.signal.aborted) {
    await response.body.cancel();
    return;
  }
  onConnect();
  const reader = response.body.getReader();
  const cancel = () => void reader.cancel().catch(() => {});
  controller.signal.addEventListener("abort", cancel, { once: true });
  let buffer = Buffer.alloc(0);
  try {
    while (!controller.signal.aborted) {
      const { done, value } = await reader.read();
      if (done || controller.signal.aborted) break;
      buffer = Buffer.concat([buffer, value]);
      while (buffer.length >= 8) {
        const totalSize = 8 + buffer.readUInt32BE(4);
        if (totalSize > 16 * 1024 * 1024) throw new Error("Invalid Docker log frame");
        if (buffer.length < totalSize) break;
        // A single chunk can contain many batches. Bound writes waiting on
        // the database too, not only the current partial batch.
        while (!controller.signal.aborted && !canAccept()) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (controller.signal.aborted) return;
        const parsed = parseDockerLogFrame(buffer);
        buffer = buffer.subarray(totalSize);
        if (!parsed) continue;
        const { timestamp, message } = parseRawLogLine(parsed.payload);
        onFrame({
          id: randomUUID(),
          container_id: containerId,
          container_name: containerName,
          stream: parsed.stream,
          message,
          timestamp,
        });
      }
    }
  } finally {
    controller.signal.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => {});
  }
}

interface Source extends StreamState {
  controller?: AbortController;
  retry?: ReturnType<typeof setTimeout>;
  since: number;
  lastPosition?: string;
  atPosition: number;
  failures: number;
  redact: (message: string) => string;
  bucket: TokenBucket | null;
}

/** One subscription and replay cursor per container, across Docker reconnects. */
export function startLogStreamer(onBatch: LogBatchCallback, dockerSocket = config.DOCKER_SOCKET) {
  const monitoringCfg = getMonitoringConfig();
  const sources = new Map<string, Source>();
  const batch: LogEntry[] = [];
  let stopped = false;
  const flush = () => {
    if (batch.length > 0) onBatch(batch.splice(0, batch.length));
  };
  const interval = setInterval(flush, monitoringCfg.logBatchIntervalMs || BATCH_INTERVAL_MS);

  const canAccept = () =>
    monitoringCfg.logMaxBufferSize <= 0 ||
    batch.length + logMetrics.pendingWrites < monitoringCfg.logMaxBufferSize;

  // Some proxies hold response headers until the first log arrives. When
  // follow is silent, check the restricted reader's non-follow endpoint.
  // Never publish the probe response or advance the replay cursor with it.
  async function probeQuietSource(id: string, source: Source, signal: AbortSignal) {
    if (source.connected || signal.aborted) return;
    const { url, opts } = dockerFetchOpts(
      dockerSocket,
      AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    );
    try {
      const probe = await fetch(
        `${url}${monitoringCfg.dockerApiPrefix}/containers/${id}/logs?stdout=1&stderr=1&tail=1`,
        opts,
      );
      await probe.body?.cancel();
      if (!probe.ok) throw new Error(`Docker logs probe HTTP ${probe.status}`);
      if (!signal.aborted) source.failedAt = 0;
    } catch (error) {
      if (signal.aborted || source.connected) return;
      source.failedAt ||= Date.now();
      logMetrics.lastFailureAt = Date.now();
      logger.warn("[log-streamer] Quiet stream probe failed", {
        containerId: id,
        error: String(error),
      });
    }
  }

  async function connect(container: LogContainer, current: Source) {
    if (stopped || sources.get(container.id) !== current) return;
    const controller = new AbortController();
    current.controller = controller;
    const started = Date.now();
    const isHiAi = isHiAiContainer(container);
    const resumeAfter = current.lastPosition;
    let remaining = current.atPosition;
    // Renew an idle subscription within the restricted reader's 300s replay
    // window. Stagger renewals so quiet containers don't reconnect together.
    let lastDataAt = started;
    const idleMs = 210_000 + Math.floor(Math.random() * 30_000);
    const renew = () => {
      const wait = idleMs - (Date.now() - lastDataAt);
      if (wait > 0) timer = setTimeout(renew, wait);
      else controller.abort();
    };
    let timer = setTimeout(renew, idleMs);
    const probe = setTimeout(
      () => void probeQuietSource(container.id, current, controller.signal),
      30_000,
    );
    let stable: ReturnType<typeof setTimeout> | undefined;
    let error = "Unexpected end of stream";
    try {
      await attachToContainerLogs(
        container,
        dockerSocket,
        controller,
        (entry) => {
          lastDataAt = Date.now();
          const timestamp = Date.parse(entry.timestamp);
          // The API resumes at whole seconds. A reconnect may split multiple
          // frames sharing a timestamp, so skip only the already seen prefix.
          const position = /^([\d-]+T[\d:]+)(?:\.(\d{1,9}))?Z$/.exec(entry.timestamp);
          if (position) {
            const value = position[1] + (position[2] ?? "").padEnd(9, "0");
            if (resumeAfter && (value < resumeAfter || (value === resumeAfter && remaining > 0))) {
              if (value === resumeAfter) remaining--;
              logMetrics.duplicates++;
              return;
            }
            if (!current.lastPosition || value > current.lastPosition) {
              current.lastPosition = value;
              current.atPosition = 1;
            } else if (value === current.lastPosition) current.atPosition++;
          }
          if (Number.isFinite(timestamp)) current.since = Math.max(current.since, timestamp);
          current.failures = 0;
          current.failedAt = 0;
          const message = current.redact(entry.message);
          if (isHiAi) recordHiAiDockerLog(message);
          if (monitoringCfg.logSampleRate < 1 && Math.random() >= monitoringCfg.logSampleRate) {
            logMetrics.sampledOut++;
            return;
          }
          if (current.bucket && !current.bucket.consume()) {
            recordDropped(1);
            return;
          }
          batch.push({ ...entry, message });
          if (batch.length >= BATCH_MAX_SIZE) flush();
        },
        canAccept,
        current.since,
        () => {
          current.connected = true;
          // A stable reconnect is sufficient for a quiet service. A server
          // repeatedly returning empty bodies must still become degraded.
          stable = setTimeout(() => {
            current.failedAt = 0;
            current.failures = 0;
          }, 15_000);
        },
      );
    } catch (err) {
      error = err instanceof Error ? err.message : "Docker connection failed";
    } finally {
      clearTimeout(timer);
      clearTimeout(probe);
      if (stable) clearTimeout(stable);
    }
    current.connected = false;
    if (stopped || sources.get(container.id) !== current) return;
    let delay = 0;
    if (!controller.signal.aborted) {
      controller.abort();
      if (Date.now() - started > 60_000) current.failures = 0;
      current.failedAt ||= Date.now();
      current.failures++;
      logMetrics.lastFailureAt = Date.now();
      logMetrics.reconnects++;
      delay =
        Math.min(30_000, 1_000 * 2 ** Math.min(current.failures - 1, 5)) +
        Math.floor(Math.random() * 500);
      if (current.failures === 1 || current.failures % 5 === 0) {
        logger.warn("[log-streamer] Docker stream interrupted", {
          containerId: container.id,
          error,
          attempts: current.failures,
          retryMs: delay,
        });
      }
    }
    current.retry = setTimeout(() => void connect(container, current), delay);
  }

  function remove(id: string, source: Source) {
    sources.delete(id);
    logStreams.delete(id);
    if (source.retry) clearTimeout(source.retry);
    source.controller?.abort();
  }

  function syncContainers(containers: LogContainer[], since?: number) {
    if (stopped) return;
    const running = new Set(containers.map(({ id }) => id));
    for (const [id, source] of sources) {
      if (!running.has(id)) remove(id, source);
    }
    for (const container of containers) {
      if (sources.has(container.id)) continue;
      const max = monitoringCfg.logMaxLinesPerSec;
      const current: Source = {
        since: since ?? Date.now(),
        atPosition: 0,
        failedAt: 0,
        connected: false,
        failures: 0,
        redact: createLogMessageRedactor(),
        bucket: max > 0 ? new TokenBucket(max, max) : null,
      };
      sources.set(container.id, current);
      logStreams.set(container.id, current);
      void connect(container, current);
    }
  }

  function stop() {
    stopped = true;
    clearInterval(interval);
    for (const [id, source] of sources) remove(id, source);
    flush();
  }
  return { syncContainers, stop };
}

/** A temporary Docker API failure is distinct from a successful empty listing. */
export async function listContainers(dockerSocket = config.DOCKER_SOCKET): Promise<LogContainer[]> {
  const { url: baseUrl, opts } = dockerFetchOpts(dockerSocket, AbortSignal.timeout(5_000));
  const response = await fetch(
    `${baseUrl}${getMonitoringConfig().dockerApiPrefix}/containers/json`,
    opts,
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Docker container discovery HTTP ${response.status}`);
  }
  const containers = (await response.json()) as Array<{
    Id: string;
    Names: string[];
    Image?: string;
    Labels?: Record<string, string>;
  }>;
  return containers.map((container) => ({
    id: container.Id,
    name: container.Names?.[0]?.replace(/^\//, "") ?? container.Id.substring(0, 12),
    image: container.Image,
    repository: container.Labels?.["org.opencontainers.image.source"],
  }));
}
