import { assertSafeHttpUrl, isListedMonitorOrigin, SsrfError } from "../../lib/ssrf.js";
import { checkCert } from "./cert-check.js";

export interface HttpCheckConfig {
  method?: "GET" | "POST" | "PUT" | "DELETE" | "HEAD" | "PATCH" | "OPTIONS";
  headers?: Record<string, string>;
  body?: string;
  authType?: "basic" | "bearer";
  authValue?: string;
  maxRedirects?: number;
  keyword?: string;
  keywordNot?: string;
  timeoutMs?: number;
}

export interface HttpCheckResult {
  statusCode: number | null;
  responseTimeMs: number;
  error: string | null;
  success: boolean;
  certExpiry: Date | null;
}

export async function runHttpCheck(
  url: string,
  config: HttpCheckConfig = {},
): Promise<HttpCheckResult> {
  const start = Date.now();
  const timeoutMs = config.timeoutMs ?? 30_000;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let certExpiry: Date | null = null;

  try {
    const headers: Record<string, string> = { ...(config.headers ?? {}) };
    if (config?.authType === "basic" && config?.authValue) {
      headers.Authorization = `Basic ${config.authValue}`;
    } else if (config?.authType === "bearer" && config?.authValue) {
      headers.Authorization = `Bearer ${config.authValue}`;
    }

    const { config: appConfig } = await import("../../lib/config.js");
    const listed = isListedMonitorOrigin(url, appConfig.OBSERVE_INTERNAL_MONITOR_ORIGINS);
    if (appConfig.NODE_ENV !== "test" && !listed) {
      await assertSafeHttpUrl(url);
    }

    const fetchOpts: RequestInit = {
      method: config?.method ?? "GET",
      headers,
      signal: controller.signal,
      redirect: "manual",
    };
    if (config?.body && fetchOpts.method !== "GET" && fetchOpts.method !== "HEAD") {
      fetchOpts.body = config.body;
    }

    const maxRedirects = config?.maxRedirects ?? 5;
    let currentUrl = url;
    let res = await fetch(currentUrl, fetchOpts);
    let hops = 0;
    while (res.status >= 300 && res.status < 400 && hops < maxRedirects) {
      const location = res.headers.get("location");
      if (!location) break;
      currentUrl = new URL(location, currentUrl).toString();
      await assertSafeHttpUrl(currentUrl);
      hops++;
      res = await fetch(currentUrl, fetchOpts);
    }
    const responseTimeMs = Date.now() - start;
    if (url.startsWith("https://")) {
      try {
        const urlObj = new URL(url);
        const certInfo = await checkCert(urlObj.hostname, Number(urlObj.port) || 443);
        certExpiry = certInfo.validTo;
      } catch (_certErr) {
        certExpiry = null;
      }
    }

    let keywordError: string | null = null;
    if (config?.keyword || config?.keywordNot) {
      try {
        const body = await res.text();
        if (config.keyword && !body.includes(config.keyword)) {
          keywordError = `Keyword "${config.keyword}" not found in response body`;
        }
        if (config.keywordNot && body.includes(config.keywordNot)) {
          keywordError = `Excluded keyword "${config.keywordNot}" found in response body`;
        }
      } catch (_bodyErr) {
        keywordError = "Could not read response body";
      }
    }

    const success = res.status >= 200 && res.status < 400 && keywordError === null;
    return { statusCode: res.status, responseTimeMs, error: keywordError, success, certExpiry };
  } catch (err: unknown) {
    const message =
      err instanceof SsrfError ? err.message : err instanceof Error ? err.message : "Unknown error";
    return {
      statusCode: null,
      responseTimeMs: Date.now() - start,
      error: message,
      success: false,
      certExpiry,
    };
  } finally {
    clearTimeout(timeout);
  }
}
