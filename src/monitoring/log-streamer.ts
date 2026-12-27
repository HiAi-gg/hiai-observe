import { randomUUID } from "node:crypto";
import { config, getMonitoringConfig } from "../lib/config.js";
import { createLogMessageRedactor } from "../lib/log-redaction.js";
import { logger } from "../lib/logger.js";
import { recordHiAiDockerLog } from "./dependency-signals.js";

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
  const timestampMatch = line.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)\s+(.*)$/);
  if (timestampMatch) {
    return { timestamp: timestampMatch[1]!, message: timestampMatch[2]! };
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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const unixOpts: any = { unix: dockerSocket };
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
  since?: number,
): Promise<void> {
  const { id: containerId, name: containerName } = container;
  const { url: baseUrl, opts } = dockerFetchOpts(dockerSocket, controller.signal);
  const query = new URLSearchParams({ follow: "1", stdout: "1", stderr: "1", timestamps: "1" });
  if (since !== undefined) query.set("since", String(Math.floor(since / 1000)));
  const url = `${baseUrl}${getMonitoringConfig().dockerApiPrefix}/containers/${containerId}/logs?${query}`;

  try {
    const response = await fetch(url, opts);

    if (!response.ok || !response.body) {
      logger.error(`[log-streamer] Failed to attach to ${containerId}: ${response.status}`);
      return;
    }

    const reader = response.body.getReader();
    let buffer = Buffer.alloc(0);

    const processBuffer = () => {
      while (buffer.length >= 8) {
        const frameSize = buffer.readUInt32BE(4);
        const totalSize = 8 + frameSize;
        if (buffer.length < totalSize) break;

        const frame = buffer.subarray(0, totalSize);
        buffer = buffer.subarray(totalSize);

        const parsed = parseDockerLogFrame(frame);
        if (parsed) {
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
    };

    const pump = async () => {
      try {
        while (!controller.signal.aborted) {
          if (!canAccept()) {
            await new Promise((r) => setTimeout(r, 50));
            continue;
          }
          const { done, value } = await reader.read();
          if (done || controller.signal.aborted) break;
          buffer = Buffer.concat([buffer, value]);
          processBuffer();
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.name !== "AbortError") {
          logger.error(`[log-streamer] Stream error for ${containerId}: ${err.message}`);
        }
      }
    };

    await pump();
  } catch (err: unknown) {
    if (err instanceof Error && err.name !== "AbortError") {
      logger.error(`[log-streamer] Connection error for ${containerId}: ${err.message}`);
    }
  }
}

/**
 * Reconcile Docker log streams with the latest successful container listing.
 * A shared bounded queue preserves the existing batch and rate controls.
 */
export function startLogStreamer(onBatch: LogBatchCallback, dockerSocket = config.DOCKER_SOCKET) {
  const monitoringCfg = getMonitoringConfig();
  const sources = new Map<
    string,
    {
      controller?: AbortController;
      since?: number;
      lastPosition?: string;
      redact: (message: string) => string;
    }
  >();
  const batch: LogEntry[] = [];
  let stopped = false;

  const flush = () => {
    if (batch.length > 0) onBatch(batch.splice(0, batch.length));
  };
  const interval = setInterval(flush, monitoringCfg.logBatchIntervalMs || BATCH_INTERVAL_MS);

  function syncContainers(containers: LogContainer[], since?: number) {
    if (stopped) return;
    const running = new Set(containers.map(({ id }) => id));
    for (const [id, source] of sources) {
      if (running.has(id)) continue;
      source.controller?.abort();
      sources.delete(id);
    }

    for (const container of containers) {
      const current = sources.get(container.id) ?? { since, redact: createLogMessageRedactor() };
      if (current.controller) continue;
      const controller = new AbortController();
      current.controller = controller;
      sources.set(container.id, current);
      const isHiAi = isHiAiContainer(container);
      const max = monitoringCfg.logMaxLinesPerSec;
      const bucket = max > 0 ? new TokenBucket(max, max) : null;
      const canAccept = () =>
        monitoringCfg.logMaxBufferSize <= 0 || batch.length < monitoringCfg.logMaxBufferSize;
      const resumeAfter = current.lastPosition;
      void attachToContainerLogs(
        container,
        dockerSocket,
        controller,
        (entry) => {
          if (controller.signal.aborted) return;
          const timestamp = Date.parse(entry.timestamp);
          // Docker's "since" cursor has second granularity. Compare the full
          // UTC timestamp to drop replayed frames when the same stream resumes.
          const position = /^([\d-]+T[\d:]+)(?:\.(\d{1,9}))?Z$/.exec(entry.timestamp);
          if (position) {
            const value = position[1] + (position[2] ?? "").padEnd(9, "0");
            if (resumeAfter && value <= resumeAfter) return;
            if (!current.lastPosition || value > current.lastPosition) current.lastPosition = value;
          }
          if (Number.isFinite(timestamp))
            current.since = Math.max(current.since ?? timestamp, timestamp);
          const message = current.redact(entry.message);
          if (isHiAi) recordHiAiDockerLog(message);
          if (monitoringCfg.logSampleRate < 1 && Math.random() >= monitoringCfg.logSampleRate)
            return;
          if (bucket && !bucket.consume()) return;
          batch.push({ ...entry, message });
          if (batch.length >= BATCH_MAX_SIZE) flush();
        },
        canAccept,
        current.since,
      ).finally(() => {
        if (current.controller === controller) current.controller = undefined;
      });
    }
  }

  function stop() {
    stopped = true;
    clearInterval(interval);
    for (const source of sources.values()) source.controller?.abort();
    sources.clear();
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
