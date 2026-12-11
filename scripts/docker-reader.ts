// Dedicated process for the existing private docker-socket-proxy service.
// Never forward a caller URL, headers, body or arbitrary Docker parameters.
import { isIP } from "node:net";

const allowedImage =
  /^ghcr\.io\/hiai-gg\/hiai-(?:admin-(?:frontend|backend)|connect|kit|mail-(?:api|mcp)|marketing|mcp-http|observe|post-(?:api|frontend)|video-control(?:-mcp)?)(?:@sha256:[a-f0-9]{64}|:(?:main|sha)-[a-f0-9]{40})$/;
const observeImage = /^ghcr\.io\/hiai-gg\/hiai-observe@sha256:/;
const hexId = /^[a-f0-9]{64}$/;
type Row = {
  Id: string;
  Image: string;
  Names: string[];
  State: string;
  Status: string;
  StartedAt?: string;
  NetworkSettings?: { Networks?: Record<string, { IPAddress?: string }> };
};
type Engine = (path: string, signal: AbortSignal) => Promise<Response>;
const deny = (status = 403) => new Response(null, { status });

export function reader(project: string, engine: Engine) {
  if (!/^[a-z0-9]{12,40}$/.test(project)) throw new Error("Missing Observe project binding");
  const list = async () => {
    const response = await engine("/containers/json", AbortSignal.timeout(3000));
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Docker unavailable");
    }
    const rows = ((await response.json()) as Row[]).filter(
      (r) =>
        r.State === "running" &&
        hexId.test(r.Id) &&
        allowedImage.test(r.Image) &&
        r.Names?.[0] &&
        !r.Names[0].startsWith("/docker-socket-proxy-"),
    );
    const apps = rows.filter((r) => r.Names[0] === `/app-${project}` && observeImage.test(r.Image));
    const ip =
      apps.length === 1 ? apps[0]?.NetworkSettings?.Networks?.[project]?.IPAddress : undefined;
    return { ip, rows, at: Date.now() };
  };
  let cache: Awaited<ReturnType<typeof list>> | undefined;
  let pending: ReturnType<typeof list> | undefined;
  async function snapshot() {
    if (cache && Date.now() - cache.at < 1000) return cache;
    pending ??= list().finally(() => {
      pending = undefined;
    });
    cache = await pending;
    return cache;
  }
  return async (request: Request, peer: string): Promise<Response> => {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") return deny(405);
    if (url.pathname === "/_ping" && (peer === "127.0.0.1" || peer === "::1"))
      return new Response("OK");
    if (request.method !== "GET" || !isIP(peer)) return deny();
    const path = url.pathname.replace(/^\/v1\.\d{2}(?=\/)/, "");
    const detail = /^\/containers\/([a-f0-9]{64})\/(stats|logs)$/.exec(path);
    if (path !== "/containers/json" && !detail) return deny();
    const { ip, rows } = await snapshot();
    if (!ip || ip !== peer) return deny();
    if (!detail) {
      if (url.search) return deny();
      return Response.json(
        rows.map((r) => ({
          Id: r.Id,
          Names: [r.Names[0]],
          Image: r.Image,
          State: r.State,
          Status: r.Status,
          StartedAt: r.StartedAt,
        })),
      );
    }
    const [, id, kind] = detail;
    if (!rows.some((r) => r.Id === id)) return deny(404);
    const p = url.searchParams;
    let query: string;
    if (kind === "stats") {
      if (url.search !== "?stream=false") return deny();
      query = "stream=false";
    } else {
      const stream = p.get("follow") === "1" && p.get("timestamps") === "1" && !p.has("tail");
      const probe =
        p.get("tail") === "1" && !p.has("follow") && !p.has("since") && !p.has("timestamps");
      if ((!stream && !probe) || p.get("stdout") !== "1" || p.get("stderr") !== "1") return deny();
      const allowed = ["follow", "stdout", "stderr", "timestamps", "since", "tail"];
      for (const [k, v] of p) {
        if (!allowed.includes(k) || p.getAll(k).length !== 1) return deny();
        if (
          k === "since"
            ? !/^\d{1,10}$/.test(v)
            : k === "tail"
              ? !/^(?:0|1)$/.test(v)
              : !/^[01]$/.test(v)
        )
          return deny();
      }
      const now = Math.floor(Date.now() / 1000);
      const since = Math.min(now, Math.max(now - 300, Number(p.get("since") ?? now)));
      query =
        "stdout=1&stderr=1&timestamps=1&follow=" +
        (p.get("follow") === "1" ? "1" : "0") +
        "&since=" +
        since;
      if (p.has("tail")) query += `&tail=${p.get("tail")}`;
    }
    const signal =
      kind === "stats"
        ? AbortSignal.any([request.signal, AbortSignal.timeout(5000)])
        : request.signal;
    const result = await engine(`/containers/${id}/${kind}?${query}`, signal);
    if (!result.ok) {
      await result.body?.cancel();
      return deny(result.status === 404 ? 404 : 502);
    }
    return new Response(result.body, {
      headers: {
        "content-type": kind === "stats" ? "application/json" : "application/vnd.docker.raw-stream",
      },
    });
  };
}

if (import.meta.main) {
  const handler = reader(process.env.COOLIFY_RESOURCE_UUID ?? "", (path, signal) =>
    fetch(`http://localhost${path}`, { unix: "/var/run/docker.sock", redirect: "error", signal }),
  );
  Bun.serve({
    hostname: "0.0.0.0",
    port: 2375,
    idleTimeout: 0,
    maxRequestBodySize: 1024,
    async fetch(req, server) {
      try {
        return await handler(req, server.requestIP(req)?.address ?? "");
      } catch {
        return deny(503);
      }
    },
    error: () => deny(503),
  });
}
