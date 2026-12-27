import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ingestAuthorization } from "../../src/lib/auth-key.js";
import { bodyErrorResponse, readBody } from "../../src/lib/request-body.js";

const post = (path: string, init: RequestInit = {}) =>
  new Request(`http://localhost${path}`, { method: "POST", ...init });

describe("ingestAuthorization", () => {
  const sentry = { "x-sentry-auth": "Sentry sentry_version=7, sentry_key=ho_abc" };

  it("reads the DSN key from X-Sentry-Auth and from the query on ingest routes", () => {
    expect(ingestAuthorization(post("/api/1/envelope/", { headers: sentry }))).toContain("ho_abc");
    expect(ingestAuthorization(post("/api/1/envelope/?sentry_key=ho_abc"))).toBe("Bearer ho_abc");
    expect(ingestAuthorization(post("/api/1/store?sentry_key=ho_abc"))).toBe("Bearer ho_abc");
  });

  it("ignores both everywhere else", () => {
    expect(ingestAuthorization(post("/api/projects?sentry_key=ho_abc"))).toBeUndefined();
    expect(ingestAuthorization(post("/api/issues", { headers: sentry }))).toBeUndefined();
    expect(
      ingestAuthorization(new Request("http://localhost/api/1/envelope?sentry_key=ho_abc")),
    ).toBeUndefined();
  });

  it("prefers the Authorization header", () => {
    const headers = { ...sentry, authorization: "Bearer other" };
    expect(ingestAuthorization(post("/api/1/envelope", { headers }))).toBe("Bearer other");
  });
});

describe("readBody", () => {
  const text = "x".repeat(2000);
  const gzip = (encoding = "gzip") =>
    post("/", { body: gzipSync(text), headers: { "content-encoding": encoding } });
  const failure = (request: Request, limit: number) =>
    readBody(request, limit).then(
      () => null,
      (err) => bodyErrorResponse(err)?.status,
    );

  it("decompresses gzip", async () => {
    expect(new TextDecoder().decode(await readBody(gzip(), 5000))).toBe(text);
  });

  it("limits the decompressed size", async () => {
    expect(await failure(gzip(), 1000)).toBe(413);
  });

  it("limits the raw size", async () => {
    expect(await failure(post("/", { body: text }), 1000)).toBe(413);
  });

  it("rejects unknown encodings and corrupt data", async () => {
    expect(await failure(gzip("snappy"), 5000)).toBe(415);
    const corrupt = post("/", { body: "plain", headers: { "content-encoding": "gzip" } });
    expect(await failure(corrupt, 5000)).toBe(415);
  });
});
