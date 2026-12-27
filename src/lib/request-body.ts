import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from "node:zlib";

export class PayloadTooLargeError extends Error {}
export class UnsupportedEncodingError extends Error {}

const decoders = {
  gzip: gunzipSync,
  "x-gzip": gunzipSync,
  deflate: inflateSync,
  br: brotliDecompressSync,
  zstd: zstdDecompressSync,
} as const;

/**
 * Read a request body once and undo its Content-Encoding.
 *
 * Telemetry clients compress by default (the OpenTelemetry Collector and the
 * Sentry SDKs use gzip). The limit applies to both the bytes on the wire and
 * the decompressed result, so a small archive cannot expand without bound.
 */
export async function readBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) {
    throw new PayloadTooLargeError();
  }
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > maxBytes) throw new PayloadTooLargeError();

  const encoding = request.headers.get("content-encoding")?.trim().toLowerCase();
  if (!encoding || encoding === "identity" || raw.byteLength === 0) return raw;
  if (!(encoding in decoders)) throw new UnsupportedEncodingError(encoding);

  try {
    const out = decoders[encoding as keyof typeof decoders](raw, { maxOutputLength: maxBytes });
    if (out.byteLength > maxBytes) throw new PayloadTooLargeError();
    return new Uint8Array(out);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) throw err;
    const code = (err as { code?: string }).code;
    if (code === "ERR_BUFFER_TOO_LARGE") throw new PayloadTooLargeError();
    throw new UnsupportedEncodingError(`invalid ${encoding} body`);
  }
}

/** HTTP status and message for the errors `readBody` throws, or null for anything else. */
export function bodyErrorResponse(err: unknown): { status: 413 | 415; error: string } | null {
  if (err instanceof PayloadTooLargeError) return { status: 413, error: "Payload too large" };
  if (err instanceof UnsupportedEncodingError) {
    return { status: 415, error: `Unsupported Content-Encoding: ${err.message}` };
  }
  return null;
}
