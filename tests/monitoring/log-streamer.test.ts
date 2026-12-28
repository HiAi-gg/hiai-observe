import { describe, expect, it, vi } from "vitest";
import { getLogHealth } from "../../src/monitoring/log-health.js";
import {
  listContainers,
  parseDockerLogFrame,
  parseRawLogLine,
  startLogStreamer,
} from "../../src/monitoring/log-streamer.js";

describe("parseDockerLogFrame", () => {
  it("parses a stdout frame correctly", () => {
    const message = "hello world";
    const header = Buffer.alloc(8);
    header[0] = 1; // stdout
    header.writeUInt32BE(message.length, 4);

    const buffer = Buffer.concat([header, Buffer.from(message)]);
    const result = parseDockerLogFrame(buffer);

    expect(result).toEqual({ stream: "stdout", payload: "hello world" });
  });

  it("parses a stderr frame correctly", () => {
    const message = "error message";
    const header = Buffer.alloc(8);
    header[0] = 2; // stderr
    header.writeUInt32BE(message.length, 4);

    const buffer = Buffer.concat([header, Buffer.from(message)]);
    const result = parseDockerLogFrame(buffer);

    expect(result).toEqual({ stream: "stderr", payload: "error message" });
  });

  it("returns null when buffer is too small for header", () => {
    const buffer = Buffer.alloc(4);
    expect(parseDockerLogFrame(buffer)).toBeNull();
  });

  it("returns null when buffer is too small for payload", () => {
    const header = Buffer.alloc(8);
    header[0] = 1;
    header.writeUInt32BE(100, 4); // claims 100 bytes payload

    const buffer = Buffer.concat([header, Buffer.from("short")]);
    expect(parseDockerLogFrame(buffer)).toBeNull();
  });
});

describe("parseRawLogLine", () => {
  it("parses timestamped line", () => {
    const result = parseRawLogLine("2026-05-22T10:00:00.123456789Z hello world");
    expect(result.timestamp).toBe("2026-05-22T10:00:00.123456789Z");
    expect(result.message).toBe("hello world");
  });

  it("handles line without timestamp", () => {
    const result = parseRawLogLine("no timestamp here");
    expect(result.message).toBe("no timestamp here");
    expect(result.timestamp).toBeTruthy(); // uses current time
  });

  it("handles empty message after timestamp", () => {
    const result = parseRawLogLine("2026-05-22T10:00:00Z ");
    expect(result.timestamp).toBe("2026-05-22T10:00:00Z");
    expect(result.message).toBe("");
  });
});

describe("log container renewal", () => {
  it("keeps unchanged streams, aborts an old ID and watches the replacement from discovery time", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(new ReadableStream({ start() {} })));
    vi.stubGlobal("fetch", fetcher);
    const stream = startLogStreamer(vi.fn(), "/synthetic/docker.sock");
    const current = { id: "admin-old", name: "hiai-admin-api" };
    const replacement = { id: "admin-new", name: "hiai-admin-api" };
    try {
      stream.syncContainers([current]);
      stream.syncContainers([current]);
      expect(fetcher).toHaveBeenCalledTimes(1);

      const since = Date.parse("2026-12-11T21:06:44Z");
      const firstSignal = fetcher.mock.calls[0]?.[1]?.signal;
      stream.syncContainers([replacement], since);
      expect(firstSignal?.aborted).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(String(fetcher.mock.calls[1]?.[0])).toContain("/containers/admin-new/logs?");
      expect(new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get("since")).toBe(
        String(since / 1000),
      );
      stream.stop();
      expect(fetcher.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
      stream.syncContainers([current]);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      stream.stop();
      vi.unstubAllGlobals();
    }
  });
});

it("retains the OCI repository for a generated Coolify container name", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
    Response.json([
      {
        Id: "kit",
        Names: ["/app-runtime"],
        Image: "sha256:digest",
        Labels: { "org.opencontainers.image.source": "https://github.com/HiAi-gg/hiai-kit" },
      },
    ]),
  );
  vi.stubGlobal("fetch", fetcher);
  try {
    expect(await listContainers("/synthetic/docker.sock")).toEqual([
      {
        id: "kit",
        name: "app-runtime",
        image: "sha256:digest",
        repository: "https://github.com/HiAi-gg/hiai-kit",
      },
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("redacts Docker frames before they reach the batch callback", async () => {
  const payload = Buffer.from(
    '2026-12-11T21:59:54Z {"upstreamStatus":502,"Env":["PRIVATE_TOKEN=fixture-secret"]}',
    "utf8",
  );
  const header = Buffer.alloc(8);
  header[0] = 2;
  header.writeUInt32BE(payload.length, 4);
  const bytes = Uint8Array.from(Buffer.concat([header, payload]));
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
    ),
  );
  vi.stubGlobal("fetch", fetcher);
  const onBatch = vi.fn();
  const stream = startLogStreamer(onBatch, "/synthetic/docker.sock");
  try {
    stream.syncContainers([{ id: "fixture-container", name: "hiai-kit" }]);
    await vi.waitFor(() => expect(onBatch).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(onBatch.mock.calls)).not.toContain("fixture-secret");
    const result = JSON.parse(onBatch.mock.calls[0]?.[0][0].message);
    expect(result).toEqual({ upstreamStatus: 502, Env: "[REDACTED]" });
  } finally {
    stream.stop();
    vi.unstubAllGlobals();
  }
});

function frame(timestamp: string, message: string) {
  const payload = Buffer.from(`${timestamp} ${message}\n`);
  const header = Buffer.alloc(8);
  header[0] = 1;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

it("resumes a split Docker stream before discovery, skipping only the replayed prefix", async () => {
  vi.useFakeTimers();
  const time = "2026-12-11T21:59:54.123456789Z";
  const first = frame(time, "line 1");
  const second = frame(time, "line 2");
  const third = frame("2026-12-11T21:59:54.123456790Z", "line 3");
  const chunk = Buffer.concat([first, second, third]);
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(Uint8Array.from(chunk.subarray(0, first.length + 4))))
    .mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(chunk.subarray(0, 6));
            controller.enqueue(chunk.subarray(6));
          },
        }),
      ),
    );
  vi.stubGlobal("fetch", fetcher);
  const lines: string[] = [];
  const old = getLogHealth();
  const stream = startLogStreamer((batch) => lines.push(...batch.map((e) => e.message.trim())));
  try {
    stream.syncContainers([{ id: "1", name: "container" }], Date.parse(time) - 20_000);
    await vi.advanceTimersByTimeAsync(2500);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get("since")).toBe(
      String(Math.floor(Date.parse(time) / 1000)),
    );
    expect(lines).toEqual(["line 1", "line 2", "line 3"]);
    expect(getLogHealth()).toMatchObject({
      activeStreams: 1,
      expectedStreams: 1,
      reconnects: old.reconnects + 1,
      duplicates: old.duplicates + 1,
    });
  } finally {
    stream.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("backs off on proxy errors, reports degraded health, cancels retries on removal", async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  const stream = startLogStreamer(vi.fn());
  try {
    stream.syncContainers([{ id: "1", name: "offline" }]);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(getLogHealth()).toMatchObject({
      status: "degraded",
      activeStreams: 0,
      expectedStreams: 1,
      failedStreams: 1,
    });
    const attempts = fetcher.mock.calls.length;
    expect(attempts).toBeGreaterThan(1);
    expect(attempts).toBeLessThan(10);
    stream.syncContainers([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher).toHaveBeenCalledTimes(attempts);
    expect(getLogHealth().expectedStreams).toBe(0);
  } finally {
    stream.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("renews a quiet subscription within the proxy replay window without reporting a failure", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(
    async (_url, opts) =>
      new Response(
        new ReadableStream({
          start(controller) {
            opts?.signal?.addEventListener("abort", () => controller.close());
          },
        }),
      ),
  );
  vi.stubGlobal("fetch", fetcher);
  const stream = startLogStreamer(vi.fn());
  const old = getLogHealth();
  try {
    stream.syncContainers([{ id: "1", name: "quiet" }]);
    await vi.advanceTimersByTimeAsync(241_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(getLogHealth()).toMatchObject({
      activeStreams: 1,
      reconnects: old.reconnects,
      lastFailureAt: old.lastFailureAt,
    });
  } finally {
    stream.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("checks a stalled reader independently when Docker discovery remains available", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, opts) => {
    const params = new URL(String(url)).searchParams;
    if (params.get("tail") === "1") return new Response(null, { status: 502 });
    return new Promise<Response>((_, reject) => {
      opts?.signal?.addEventListener("abort", () => reject(new Error("cancelled")));
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const onBatch = vi.fn();
  const stream = startLogStreamer(onBatch);
  try {
    stream.syncContainers([{ id: "1", name: "stalled" }]);
    await vi.advanceTimersByTimeAsync(91_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(getLogHealth()).toMatchObject({
      status: "degraded",
      activeStreams: 0,
      expectedStreams: 1,
      failedStreams: 1,
    });
    expect(onBatch).not.toHaveBeenCalled();
  } finally {
    stream.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
