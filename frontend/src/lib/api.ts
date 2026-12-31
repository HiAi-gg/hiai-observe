import { createHttpClient, type HttpRequestOptions } from "@hiai-gg/hiai-sdk/client";
import { joinApiUrl } from "./api-url";
import { apiKey, currentProject } from "./stores.svelte";

const APP_BASE = import.meta.env.BASE_URL as string | undefined;
const DEFAULT_TIMEOUT = 10_000;

/**
 * Shared hiai-sdk transport: timeout, abort and typed `SdkError` failures.
 * `fetch` is looked up per call so a page-level replacement still applies.
 */
const http = createHttpClient({
  apiBase: "",
  timeoutMs: DEFAULT_TIMEOUT,
  fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
    globalThis.fetch(input, init)) as typeof fetch,
});

function apiUrl(path: string): string {
  return joinApiUrl(path, { appBase: APP_BASE });
}

function request(path: string, init?: HttpRequestOptions): Promise<Response> {
  return http.request(apiUrl(path), {
    credentials: "include",
    ...init,
  });
}

/** Request with the stored key, or the session cookie when no key is stored. */
export async function authedFetch(path: string, init?: HttpRequestOptions): Promise<Response> {
  const headers = new Headers(init?.headers);
  const key = apiKey.current;
  if (key) {
    headers.set("Authorization", `Bearer ${key}`);
  }
  if (init?.body) {
    headers.set("Content-Type", "application/json");
  }
  return request(path, { ...init, headers });
}

async function apiFetch<T>(path: string, init?: HttpRequestOptions): Promise<T> {
  const res = await authedFetch(path, init);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error((err as { error?: string }).error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

/** Append projectId from store to search params when set */
function withProject(qs: URLSearchParams): URLSearchParams {
  const pid = currentProject.current;
  if (pid) qs.set("projectId", pid);
  return qs;
}

export interface AuthMode {
  mode: "api-key" | "better-auth";
  authEnabled: boolean;
  hasUsers: boolean;
  allowSignup: boolean;
  authenticated: boolean;
  user: { id: string; email: string; name?: string | null } | null;
}

export async function getAuthMode(): Promise<AuthMode> {
  const res = await request("/api/auth/mode");
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json() as Promise<AuthMode>;
}

export async function signOut(): Promise<void> {
  await request("/api/auth/sign-out", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
}

async function authPost(path: string, body: unknown, fallback: string): Promise<string | null> {
  const res = await request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.ok) return null;
  const payload = (await res.json().catch(() => null)) as {
    message?: string;
    error?: string;
  } | null;
  return payload?.message ?? payload?.error ?? fallback;
}

/** Each returns an error message, or null when the request succeeded. */
export function signIn(payload: { email: string; password: string }): Promise<string | null> {
  return authPost("/api/auth/sign-in/email", payload, "Email or password is wrong.");
}

export function signUp(payload: {
  name?: string;
  email: string;
  password: string;
}): Promise<string | null> {
  return authPost(
    "/api/auth/sign-up/email",
    { ...payload, name: payload.name || payload.email.split("@")[0] || "Admin" },
    "The account could not be created.",
  );
}

/** Try a key against the API before it is stored. */
export async function checkApiKey(key: string): Promise<string | null> {
  try {
    const res = await request("/api/dashboard", { headers: { Authorization: `Bearer ${key}` } });
    if (res.ok) return null;
    if (res.status === 401 || res.status === 403) {
      return "This key was not accepted. Check it, or create one with `bun run gen-key`.";
    }
    return `The server answered with HTTP ${res.status}.`;
  } catch (err) {
    return err instanceof Error ? err.message : "The server did not answer.";
  }
}

export async function getDashboard() {
  const qs = withProject(new URLSearchParams());
  return apiFetch<DashboardData>(`/api/dashboard?${qs}`);
}

export async function getIssues(params?: {
  status?: string;
  search?: string;
  environment?: string;
  level?: string;
  limit?: number;
  offset?: number;
}) {
  const qs = withProject(new URLSearchParams());
  if (params?.status) qs.set("status", params.status);
  if (params?.search) qs.set("search", params.search);
  if (params?.environment) qs.set("environment", params.environment);
  if (params?.level) qs.set("level", params.level);
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.offset) qs.set("offset", String(params.offset));
  // Server returns { data, total }; normalize to { issues } for callers.
  const res = await apiFetch<{ data: Issue[]; total: number }>(`/api/issues?${qs}`);
  return { issues: res.data ?? [], total: res.total ?? 0 };
}

export async function getIssue(id: string) {
  return apiFetch<Issue>(`/api/issues/${id}`);
}

export async function updateIssue(id: string, data: { status?: string; assignedTo?: string }) {
  return apiFetch<Issue>(`/api/issues/${id}`, {
    method: "PATCH",
    body: JSON.stringify(data),
  });
}

export async function getEvents(params?: {
  issueId?: string;
  projectId?: string;
  limit?: string;
  offset?: string;
}) {
  const qs = new URLSearchParams();
  if (params?.issueId) qs.set("issueId", params.issueId);
  if (params?.projectId) qs.set("projectId", params.projectId);
  if (params?.limit) qs.set("limit", params.limit);
  if (params?.offset) qs.set("offset", params.offset);
  const pid = currentProject.current;
  if (pid) qs.set("projectId", pid);
  return apiFetch<{ data: IssueEvent[]; total: number }>(`/api/events?${qs}`);
}

export async function getMonitors(params?: { hours?: number; group?: string }) {
  const pid = currentProject.current;
  const qs = new URLSearchParams();
  if (pid) qs.set("project_id", pid);
  if (params?.hours) qs.set("hours", String(params.hours));
  if (params?.group) qs.set("group", params.group);
  return apiFetch<{ monitors: Monitor[] }>(`/api/monitors?${qs}`);
}

export async function getMonitorGroups() {
  return apiFetch<{ groups: Array<{ group: string; count: number }> }>(`/api/monitors/groups`);
}

export async function getMonitorChecks(monitorId: string, limit = 48) {
  return apiFetch<{
    checks: Array<{
      responseTimeMs?: number;
      response_time_ms?: number;
    }>;
  }>(`/api/monitors/${monitorId}/checks?limit=${limit}`);
}

export async function getContainerStats(hostId = "local") {
  return apiFetch<{ containers: ContainerStats[] }>(
    `/api/infrastructure/containers?${new URLSearchParams({ hostId })}`,
  );
}

/** A stored container_stats row (camelCase, as the history endpoint returns it). */
export interface ContainerHistoryRow {
  collectedAt: string;
  name: string;
  image: string;
  status: string;
  cpuPercent: number;
  memoryPercent: number;
  networkRxBytes: number;
  networkTxBytes: number;
  blockReadBytes: number;
  blockWriteBytes: number;
}

export async function getContainerDetail(id: string, params?: { from?: string; to?: string }) {
  const qs = new URLSearchParams();
  if (params?.from) qs.set("from", params.from);
  if (params?.to) qs.set("to", params.to);
  return apiFetch<{
    containerId: string;
    data: ContainerHistoryRow[];
    count: number;
  }>(`/api/infrastructure/containers/${id}?${qs}`);
}

/** The live reading of the server's own host, or the last one a remote agent pushed. */
export async function getHostStats(hostId = "local"): Promise<HostStats> {
  const row = await apiFetch<Record<string, unknown>>(
    `/api/infrastructure/host?${new URLSearchParams({ hostId })}`,
  );
  if ("cpu_percent" in row) return row as unknown as HostStats;
  const num = (key: string) => Number(row[key] ?? 0);
  return {
    cpu_percent: num("cpuPercent"),
    cpu_cores: (row.cpuCores as HostStats["cpu_cores"]) ?? undefined,
    memory_used_mb: num("memoryUsedMb"),
    memory_total_mb: num("memoryTotalMb"),
    memory_available_mb: num("memoryAvailableMb"),
    disk_used_gb: num("diskUsedGb"),
    disk_total_gb: num("diskTotalGb"),
    load_avg_1m: num("loadAvg1m"),
    load_avg_5m: num("loadAvg5m"),
    load_avg_15m: num("loadAvg15m"),
    network_rx_bytes: num("networkRxBytes"),
    network_tx_bytes: num("networkTxBytes"),
  };
}

export async function getGpuStats(hostId = "local") {
  return apiFetch<{ gpus: GpuStat[]; count: number }>(
    `/api/infrastructure/gpu?${new URLSearchParams({ hostId })}`,
  );
}

export interface HostInfo {
  hostId: string;
  osName: string | null;
  collectedAt: string;
}

export async function getHosts() {
  return apiFetch<{ hosts: HostInfo[]; count: number }>("/api/infrastructure/hosts");
}

/** Rows from the API and entries from the live stream name the same fields differently. */
export function toLogEntry(row: Record<string, unknown>): LogEntry {
  return {
    ...(row as unknown as LogEntry),
    container: String(row.containerName ?? row.container_name ?? row.container ?? ""),
    level: (typeof row.level === "string" ? row.level : "").toLowerCase(),
  };
}

export async function getLogs(params?: {
  container?: string;
  level?: string;
  search?: string;
  regex?: string;
  traceId?: string;
  limit?: number;
  offset?: number;
}) {
  const qs = withProject(new URLSearchParams());
  if (params?.container) qs.set("container", params.container);
  if (params?.level) qs.set("level", params.level);
  if (params?.search) qs.set("search", params.search);
  if (params?.regex) qs.set("regex", params.regex);
  if (params?.traceId) qs.set("traceId", params.traceId);
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.offset) qs.set("offset", String(params.offset));
  const result = await apiFetch<{
    data: { logs: Array<Record<string, unknown>>; total: number };
    error?: string;
  }>(`/api/logs?${qs}`);
  return { ...result, data: { ...result.data, logs: result.data.logs.map(toLogEntry) } };
}

export interface LogStats {
  total24h: number;
  byLevel: Record<string, number>;
  byContainer: Array<{ name: string; count: number }>;
  byHour: Array<{ hour: string; count: number }>;
}

export async function getLogStats() {
  return apiFetch<LogStats>(`/api/logs/stats?${withProject(new URLSearchParams())}`);
}

export interface LogVolumeBucket {
  time: string;
  count: number;
}

export async function getLogVolume(params?: {
  interval?: string;
  containerId?: string;
  from?: string;
  to?: string;
}) {
  const qs = withProject(new URLSearchParams());
  if (params?.interval) qs.set("interval", params.interval);
  if (params?.containerId) qs.set("containerId", params.containerId);
  if (params?.from) qs.set("from", params.from);
  if (params?.to) qs.set("to", params.to);
  return apiFetch<{ data: LogVolumeBucket[] }>(`/api/logs/volume?${qs}`);
}

export interface SavedSearch {
  id: string;
  name: string;
  query: string;
  filters?: Record<string, unknown> | null;
  projectId?: string | null;
  createdAt: string;
}

export async function getSavedSearches(projectId?: string) {
  const qs = new URLSearchParams();
  if (projectId) qs.set("projectId", projectId);
  return apiFetch<{ data: SavedSearch[] }>(`/api/saved-searches?${qs}`);
}

export async function createSavedSearch(data: {
  name: string;
  query: string;
  filters?: Record<string, unknown>;
  projectId?: string;
}) {
  return apiFetch<{ data: SavedSearch }>("/api/saved-searches", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function deleteSavedSearch(id: string) {
  return apiFetch<{ data: SavedSearch }>(`/api/saved-searches/${id}`, {
    method: "DELETE",
  });
}

export function getLogsDownloadUrl(params: {
  container?: string;
  level?: string;
  format?: string;
}): string {
  const qs = withProject(new URLSearchParams());
  qs.set("format", params.format ?? "csv");
  if (params.container) qs.set("container", params.container);
  if (params.level) qs.set("level", params.level);
  return apiUrl(`/api/export/logs?${qs}`);
}

/** The export covers this many days back from now. The buttons say so. */
export const EXPORT_DAYS = 7;

export function getExportUrl(kind: "issues" | "traces", now: Date = new Date()): string {
  const qs = withProject(new URLSearchParams());
  qs.set("format", "csv");
  qs.set("from", new Date(now.getTime() - EXPORT_DAYS * 86_400_000).toISOString());
  qs.set("to", now.toISOString());
  return apiUrl(`/api/export/${kind}?${qs}`);
}

/** Input + output tokens of a span; exporters name the attributes differently. */
export function spanTokens(attributes: Record<string, unknown> | null | undefined): number {
  const count = (name: string) =>
    Number(attributes?.[`gen_ai.usage.${name}`] ?? attributes?.[name] ?? 0) || 0;
  return (
    count("total_tokens") ||
    Number(attributes?.tokens ?? 0) ||
    (count("input_tokens") || count("prompt_tokens")) +
      (count("output_tokens") || count("completion_tokens"))
  );
}

export function spanModel(attributes: Record<string, unknown> | null | undefined): string {
  const model =
    attributes?.["gen_ai.response.model"] ??
    attributes?.["gen_ai.request.model"] ??
    attributes?.model;
  return typeof model === "string" && model ? model : "unknown";
}

export async function getTraces(params?: {
  workflow?: string;
  agent?: string;
  limit?: number;
  offset?: number;
  from?: string;
  to?: string;
}) {
  const qs = withProject(new URLSearchParams());
  if (params?.workflow) qs.set("workflowName", params.workflow);
  if (params?.agent) qs.set("agentName", params.agent);
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.offset) qs.set("offset", String(params.offset));
  if (params?.from) qs.set("from", params.from);
  if (params?.to) qs.set("to", params.to);
  // Server returns raw rows (camelCase + attributes); normalize to the flat,
  // snake_case Trace shape the pages render.
  type RawTrace = {
    id: string;
    traceId?: string;
    name?: string;
    status?: string;
    durationMs?: number;
    startTime?: string;
    createdAt?: string;
    attributes?: Record<string, unknown> | null;
  };
  const res = await apiFetch<{ data: RawTrace[]; total: number }>(`/api/traces?${qs}`);
  const traces: Trace[] = (res.data ?? []).map((t) => {
    const a = t.attributes ?? {};
    const count = (name: string) => Number(a[`gen_ai.usage.${name}`]) || 0;
    const tokens =
      count("total_tokens") ||
      (count("input_tokens") || count("prompt_tokens")) +
        (count("output_tokens") || count("completion_tokens"));
    return {
      id: t.id,
      trace_id: t.traceId ?? t.id ?? "",
      name: t.name ?? "",
      workflow: (a["mastra.workflow"] as string) ?? undefined,
      agent: (a["mastra.agent"] as string) ?? undefined,
      duration_ms: t.durationMs ?? 0,
      status: t.status ?? "ok",
      tokens_used: tokens > 0 ? tokens : undefined,
      start_time: t.startTime ?? t.createdAt ?? "",
    };
  });
  return { traces, total: res.total ?? 0 };
}

export interface TokenUsage {
  groupKey: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  requestCount: number;
}

/** Token usage and cost, priced by the server for every matching span. */
export async function getTokenUsage(groupBy: "model" | "agent" | "workflow", from: string) {
  const qs = withProject(new URLSearchParams({ groupBy, from }));
  const res = await apiFetch<{ tokenUsage: TokenUsage[] }>(`/api/traces/stats?${qs}`);
  return res.tokenUsage ?? [];
}

interface RawTraceDetail {
  traceId: string;
  issues?: TraceDetail["issues"];
  spans: Array<{
    id: string;
    spanId: string;
    parentSpanId: string | null;
    name: string;
    kind: string | null;
    startTime: string;
    endTime: string;
    status: string | null;
    attributes: Record<string, unknown> | null;
  }>;
}

export async function getTrace(id: string, projectId?: string): Promise<TraceDetail> {
  const params = withProject(new URLSearchParams());
  if (projectId) params.set("projectId", projectId);
  const suffix = params.size ? `?${params}` : "";
  const result = await apiFetch<RawTraceDetail>(`/api/traces/${encodeURIComponent(id)}${suffix}`);
  const first = result.spans[0];
  const root = result.spans.find((span) => !span.parentSpanId) ?? first;
  if (!first || !root) throw new Error("Trace has no spans");
  const end = result.spans.reduce(
    (latest, span) => Math.max(latest, Date.parse(span.endTime)),
    Date.parse(first.startTime),
  );
  const attributes = root.attributes ?? {};
  return {
    id: root.id,
    trace_id: result.traceId,
    name: root.name,
    workflow:
      typeof attributes["mastra.workflow"] === "string" ? attributes["mastra.workflow"] : undefined,
    agent: typeof attributes["mastra.agent"] === "string" ? attributes["mastra.agent"] : undefined,
    duration_ms: end - Date.parse(first.startTime),
    status: root.status ?? "unset",
    start_time: first.startTime,
    issues: result.issues ?? [],
    spans: result.spans.map((span) => ({
      span_id: span.spanId,
      parent_span_id: span.parentSpanId ?? undefined,
      name: span.name,
      kind: span.kind ?? "INTERNAL",
      start_time: span.startTime,
      end_time: span.endTime,
      attributes: span.attributes ?? {},
      status: span.status ?? "unset",
    })),
  };
}

export async function getAlerts(projectId = currentProject.current) {
  const qs = new URLSearchParams();
  if (projectId) qs.set("projectId", projectId);
  // Rules and the history filter both need the full list, including disabled rules.
  const alerts: AlertRule[] = [];
  let total = 0;
  do {
    if (alerts.length) qs.set("offset", String(alerts.length));
    const page = await apiFetch<{ items: AlertRule[]; total: number }>(`/api/alerts?${qs}`);
    total = page.total ?? 0;
    if (!page.items?.length) break;
    alerts.push(...page.items);
  } while (alerts.length < total && alerts.length <= 100_000);
  return { alerts, total };
}

export async function createAlert(data: {
  name: string;
  projectId: string;
  severity?: "critical" | "warning" | "info";
  condition: {
    type:
      | "error_rate"
      | "uptime_down"
      | "uptime_missing"
      | "resource_threshold"
      | "trace_count"
      | "trace_error"
      | "token_usage"
      | "ai_cost"
      | "recovery"
      | "cert_expiry"
      | "agent_health";
    threshold: number;
    duration?: number;
    operator: "gt" | "lt" | "eq" | "gte" | "lte";
    consecutiveFailures?: number;
    resource?: "cpu" | "memory" | "disk";
  };
  channels: Array<{ type: string; target: string }>;
  cooldownSeconds?: number;
}) {
  return apiFetch<AlertRule>("/api/alerts", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function setAlertActive(id: string, isActive: boolean) {
  return apiFetch<AlertRule>(`/api/alerts/${id}`, {
    method: "PUT",
    body: JSON.stringify({ isActive }),
  });
}

export async function deleteAlert(id: string) {
  return apiFetch<void>(`/api/alerts/${id}`, { method: "DELETE" });
}

export async function testAlert(id: string) {
  return apiFetch<{
    delivery: string;
    channels: Array<{
      type: string;
      target: string;
      ok: boolean;
      error?: string;
    }>;
  }>(`/api/alerts/${id}/test`, { method: "POST" });
}

export async function testAllAlerts(projectId = currentProject.current) {
  const qs = new URLSearchParams();
  if (projectId) qs.set("projectId", projectId);
  return apiFetch<{
    message: string;
    results: Array<{
      alertId: string;
      name: string;
      delivery: string;
      channels: { type: string; ok: boolean }[];
    }>;
  }>(`/api/alerts/test-all?${qs}`, { method: "POST" });
}

export async function getNotificationChannels() {
  return apiFetch<{
    channels: Array<{
      type: string;
      name: string;
      description: string;
      configFields: Array<{
        key: string;
        label: string;
        envVar: string;
        required: boolean;
      }>;
      configured: boolean;
    }>;
  }>("/api/alerts/channels");
}

// --- Projects ---

export async function getProjects() {
  return apiFetch<{ projects: Project[] }>("/api/projects");
}

export async function createProject(name: string) {
  return apiFetch<{ project: Project; apiKey: string }>("/api/projects", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export async function deleteProject(id: string) {
  return apiFetch<void>(`/api/projects/${id}`, { method: "DELETE" });
}

export async function createIngestKey(id: string) {
  return apiFetch<{ ingestKey: string }>(`/api/projects/${id}/ingest-key`, { method: "POST" });
}

export async function rotateApiKey(id: string) {
  return apiFetch<{ apiKey: string }>(`/api/projects/${id}/rotate-key`, {
    method: "POST",
  });
}

// --- Alert History ---

export async function getAlertHistory(params?: {
  projectId?: string;
  from?: string;
  alertId?: string;
  limit?: number;
  offset?: number;
}) {
  const qs = withProject(new URLSearchParams());
  if (params?.projectId) qs.set("projectId", params.projectId);
  if (params?.from) qs.set("from", params.from);
  if (params?.alertId) qs.set("alertId", params.alertId);
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.offset) qs.set("offset", String(params.offset));
  return apiFetch<{
    items: AlertHistoryEntry[];
    total: number;
    limit: number;
    offset: number;
  }>(`/api/alerts/history?${qs}`);
}

// ---

export interface HourlyBucket {
  hour: string;
  count: number;
}

export interface DashboardData {
  errorCount24h: number;
  uptimePercent: number;
  activeContainers: number;
  traceCount24h: number;
  recentIssues: Issue[];
  monitorStatuses: {
    id: string;
    name: string;
    url: string;
    active: boolean;
    isUp: boolean;
  }[];
  alertCount: number;
  errorBuckets: HourlyBucket[];
  traceBuckets: HourlyBucket[];
}

export interface IssueEvent {
  id: string;
  message?: string;
  exceptionType?: string;
  stackTrace?: string;
  level?: string;
  tags?: Record<string, string>;
  context?: Record<string, unknown>;
  sdk?: string;
  traceId?: string | null;
  /** The trace was sampled and is still stored. */
  traceStored?: boolean;
  createdAt: string;
}

export interface Issue {
  id: string;
  projectId: string;
  title: string;
  type: string;
  fingerprint: string;
  status: "unresolved" | "resolved" | "ignored";
  count: number;
  firstSeen: string;
  lastSeen: string;
  assignedTo?: string | null;
  environment?: string | null;
  tags?: Record<string, string>;
  sdk?: string;
  metadata?: Record<string, unknown>;
  events?: IssueEvent[];
}

/**
 * Monitor — matches the camelCase shape returned by `GET /api/monitors`
 * and `GET /api/monitors/{id}` (see `src/store/uptime.ts` + `src/api/monitors.ts`).
 * The list endpoint also adds `uptime24h` (computed by the API).
 * The single-monitor endpoint also adds `latestCheck` (latest uptime check).
 */
export interface Monitor {
  id: string;
  projectId?: string;
  name: string;
  url: string;
  type: string;
  monitorGroup?: string | null;
  intervalSeconds: number;
  active: boolean;
  method: string;
  headers?: Record<string, string> | null;
  body?: string | null;
  authType?: string | null;
  authValue?: string | null;
  ignoreSsl: boolean;
  maxRedirects: number;
  keyword?: string | null;
  keywordNot?: string | null;
  dnsRecordType?: string | null;
  dnsExpectedValue?: string | null;
  dnsResolver?: string | null;
  host?: string | null;
  port?: number | null;
  tls?: boolean;
  serviceName?: string | null;
  heartbeatGraceSeconds?: number | null;
  lastHeartbeatAt?: string | null;
  createdAt: string;
  updatedAt?: string | null;
  uptime24h?: number;
  /** Latest check — only present on the single-monitor endpoint. */
  latestCheck?: {
    id: string;
    statusCode: number | null;
    responseTimeMs: number;
    success: boolean;
    error?: string | null;
    certExpiry?: string | null;
    checkedAt: string;
  };
}

export interface ContainerStats {
  id: string;
  name: string;
  image: string;
  cpu_percent: number;
  memory_usage_mb: number;
  memory_limit_mb: number;
  memory_percent: number;
  network_rx_bytes: number;
  network_tx_bytes: number;
  network_rx_rate: number;
  network_tx_rate: number;
  block_read_bytes: number;
  block_write_bytes: number;
  status: string;
  uptime_seconds: number;
  restart_count: number;
  health_status: string | null;
}

export interface HostStats {
  cpu_percent: number;
  cpu_cores?: Array<{ core: number; percent: number }>;
  memory_used_mb: number;
  memory_total_mb: number;
  memory_available_mb: number;
  swap_used_mb?: number;
  swap_total_mb?: number;
  disk_used_gb: number;
  disk_total_gb: number;
  disks?: Array<{ mount: string; usedGb: number; totalGb: number }>;
  load_avg_1m: number;
  load_avg_5m: number;
  load_avg_15m: number;
  network_rx_bytes: number;
  network_tx_bytes: number;
}

export interface GpuStat {
  hostId: string;
  gpuIndex: number;
  utilizationPercent: number;
  memoryUsedMb: number;
  memoryTotalMb: number;
  temperatureC: number | null;
  collectedAt: string;
}

export interface LogEntry {
  id: string;
  container: string;
  /** Empty when the sender gave none. */
  level: string;
  message: string;
  timestamp: string;
  projectId?: string | null;
  traceId?: string | null;
  raw?: unknown;
}

export function logTraceReference(log: LogEntry): { id: string; projectId: string } | null {
  const projectId = log.projectId;
  if (!projectId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(projectId)) {
    return null;
  }
  const embedded =
    log.raw && typeof log.raw === "object" ? (log.raw as { traceId?: unknown }).traceId : undefined;
  const id = log.traceId ?? embedded;
  return typeof id === "string" && /^(?!0{32}$)[0-9a-f]{32}$/i.test(id)
    ? { id: id.toLowerCase(), projectId }
    : null;
}

export interface Trace {
  id: string;
  trace_id: string;
  name: string;
  agent?: string;
  workflow?: string;
  duration_ms: number;
  status: string;
  tokens_used?: number;
  start_time: string;
}

export interface TraceDetail extends Trace {
  spans: TraceSpan[];
  /** Errors reported from inside this trace. */
  issues: Array<Pick<Issue, "id" | "title" | "status">>;
}

export interface TraceSpan {
  span_id: string;
  parent_span_id?: string;
  name: string;
  kind: string;
  start_time: string;
  end_time: string;
  attributes: Record<string, unknown>;
  status: string;
  events?: {
    name: string;
    timestamp: string;
    attributes: Record<string, unknown>;
  }[];
}

export interface AlertRule {
  id: string;
  projectId: string;
  name: string;
  condition: {
    type: string;
    resource?: "cpu" | "memory" | "disk";
    operator: string;
    threshold: number;
    /** Window in seconds. */
    duration?: number;
  };
  channels: { type: import("./alert-channels").AlertChannel; target: string }[];
  isActive: boolean;
  cooldownSeconds: number;
  lastTriggered?: string | null;
  createdAt: string;
}

export interface Project {
  id: string;
  name: string;
  slug: string;
  /** Can only send data, so it is safe in a browser. */
  ingestKey?: string | null;
  createdAt: string;
}

export interface AlertHistoryEntry {
  id: string;
  alertId: string;
  alertName?: string;
  triggeredAt: string;
  resolvedAt?: string;
  context?: Record<string, unknown>;
}

// --- Releases ---

export interface Release {
  id: string;
  projectId: string;
  version: string;
  environment: string;
  deployedAt: string | null;
  createdAt: string;
}

export interface ReleaseHealth {
  releaseId: string;
  version: string;
  environment: string;
  newIssuesCount: number;
  errorRate: number;
  healthScore: "green" | "yellow" | "red";
  windowHours: number;
}

export async function getReleases(params?: {
  projectId?: string;
  environment?: string;
  limit?: number;
  offset?: number;
}) {
  const qs = new URLSearchParams();
  if (params?.projectId) qs.set("projectId", params.projectId);
  if (params?.environment) qs.set("environment", params.environment);
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.offset) qs.set("offset", String(params.offset));
  return apiFetch<{ data: Release[]; total: number }>(`/api/releases?${qs}`);
}

export async function createRelease(data: {
  projectId: string;
  version: string;
  environment?: string;
  deployedAt?: string;
}) {
  return apiFetch<Release>("/api/releases", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function getReleaseHealth(id: string) {
  return apiFetch<ReleaseHealth>(`/api/releases/${id}/health`);
}

export async function deleteRelease(id: string) {
  return apiFetch<void>(`/api/releases/${id}`, { method: "DELETE" });
}

// --- Team ---

export interface TeamMember {
  id: string;
  projectId: string;
  name: string;
  email: string;
  role: string;
  createdAt: string;
  updatedAt?: string | null;
}

export async function getTeamMembers(params?: {
  projectId?: string;
  limit?: number;
  offset?: number;
}) {
  const qs = new URLSearchParams();
  if (params?.projectId) qs.set("projectId", params.projectId);
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.offset) qs.set("offset", String(params.offset));
  return apiFetch<{ data: TeamMember[]; total: number }>(`/api/team?${qs}`);
}

export async function createTeamMember(data: {
  projectId: string;
  name: string;
  email: string;
  role?: string;
}) {
  return apiFetch<TeamMember>("/api/team", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateTeamMember(
  id: string,
  data: { name?: string; email?: string; role?: string },
) {
  return apiFetch<TeamMember>(`/api/team/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteTeamMember(id: string) {
  return apiFetch<void>(`/api/team/${id}`, { method: "DELETE" });
}

// --- Comments ---

export interface IssueComment {
  id: string;
  issueId: string;
  authorName: string;
  body: string;
  createdAt: string;
}

export async function getIssueComments(
  issueId: string,
  params?: { limit?: number; offset?: number },
) {
  const qs = new URLSearchParams();
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.offset) qs.set("offset", String(params.offset));
  return apiFetch<{ data: IssueComment[]; total: number }>(`/api/issues/${issueId}/comments?${qs}`);
}

export async function createIssueComment(
  issueId: string,
  data: { authorName: string; body: string },
) {
  return apiFetch<IssueComment>(`/api/issues/${issueId}/comments`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function deleteIssueComment(id: string) {
  return apiFetch<void>(`/api/comments/${id}`, { method: "DELETE" });
}

// --- Search ---

export interface SearchResult {
  issues: Array<{
    id: string;
    title: string;
    type: string;
    status: string;
    count: number;
    projectId: string;
    lastSeen: string;
    projectName: string;
  }>;
  events: Array<{
    id: string;
    message: string | null;
    exceptionType: string | null;
    level: string | null;
    projectId: string;
    createdAt: string;
    projectName: string;
  }>;
  traces: Array<{
    id: string;
    name: string;
    agent: string | null;
    workflow: string | null;
    durationMs: number | null;
    status: string;
    projectId: string;
    startTime: string;
    projectName: string;
  }>;
}

export async function searchAll(q: string, projectId?: string) {
  const qs = new URLSearchParams({ q });
  if (projectId) qs.set("projectId", projectId);
  return apiFetch<SearchResult>(`/api/search?${qs}`);
}

// --- Admin ---

export interface StorageTable {
  tableName: string;
  sizeBytes: number;
  sizeHuman: string;
}

export interface RetentionTable {
  tableName: string;
  retentionDays: number;
}

export async function getStorage(adminKey: string) {
  return apiFetch<{
    totalBytes: number;
    totalHuman: string;
    tables: StorageTable[];
  }>("/api/admin/storage", {
    headers: { Authorization: `Bearer ${adminKey}` },
  });
}

export async function getRetention(adminKey: string) {
  return apiFetch<{ defaultDays: number; tables: RetentionTable[] }>("/api/admin/retention", {
    headers: { Authorization: `Bearer ${adminKey}` },
  });
}

export async function updateRetention(adminKey: string, table: string, retentionDays: number) {
  return apiFetch<{ tableName: string; retentionDays: number }>(`/api/admin/retention/${table}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${adminKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ retentionDays }),
  });
}

export interface StatusPageData {
  project: { id: string; name: string; slug: string };
  overall: "operational" | "degraded" | "down";
  monitors: Array<{
    id: string;
    name: string;
    active: boolean;
    uptime24h: number;
    lastCheck: {
      statusCode: number | null;
      responseTimeMs: number | null;
      checkedAt: string;
      success: boolean;
    } | null;
  }>;
  incidents?: Incident[];
}

export interface StatusPageHistory {
  history: Array<{
    monitorId: string;
    name: string;
    uptimePercent: number;
    daily: Array<{ day: string; uptimePercent: number }>;
  }>;
}

export interface Incident {
  id: string;
  projectId: string;
  monitorId?: string | null;
  title: string;
  status: "investigating" | "identified" | "monitoring" | "resolved";
  severity: "minor" | "major" | "critical";
  description?: string | null;
  createdAt: string;
  updatedAt?: string | null;
  resolvedAt?: string | null;
}

export interface Subscriber {
  id: string;
  projectId: string;
  email: string;
  isVerified: boolean;
  createdAt: string;
}

export async function getStatusPage(slug: string) {
  return apiFetch<StatusPageData>(`/api/status/${slug}`);
}

export async function getStatusPageHistory(slug: string, days?: number) {
  const qs = new URLSearchParams();
  if (days !== undefined) qs.set("days", String(days));
  return apiFetch<StatusPageHistory>(`/api/status/${slug}/history?${qs}`);
}

export async function createSubscriber(projectId: string, email: string, autoVerify = true) {
  return apiFetch<Subscriber>("/api/subscribers", {
    method: "POST",
    body: JSON.stringify({ projectId, email, autoVerify }),
  });
}

export async function createPublicSubscriber(slug: string, email: string) {
  return apiFetch<{ id: string; subscribed: boolean }>("/api/subscribers/public", {
    method: "POST",
    body: JSON.stringify({ slug, email }),
  });
}

export async function getIncidents(params?: {
  projectId?: string;
  status?: string;
  limit?: number;
  offset?: number;
}) {
  const qs = new URLSearchParams();
  if (params?.projectId) qs.set("projectId", params.projectId);
  if (params?.status) qs.set("status", params.status);
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.offset) qs.set("offset", String(params.offset));
  return apiFetch<{
    items: Incident[];
    total: number;
    limit: number;
    offset: number;
  }>(`/api/incidents?${qs}`);
}

export async function getActiveIncidents(projectId?: string) {
  const qs = new URLSearchParams();
  if (projectId) qs.set("projectId", projectId);
  return apiFetch<{ items: Incident[] }>(`/api/incidents/active?${qs}`);
}

export async function createIncident(data: {
  projectId: string;
  title: string;
  status?: string;
  monitorId?: string;
  severity?: "minor" | "major" | "critical";
  description?: string;
}) {
  return apiFetch<Incident>("/api/incidents", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateIncident(
  id: string,
  data: {
    title?: string;
    status?: string;
    monitorId?: string;
    severity?: "minor" | "major" | "critical";
    description?: string;
  },
) {
  return apiFetch<Incident>(`/api/incidents/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteIncident(id: string) {
  return apiFetch<{ deleted: boolean }>(`/api/incidents/${id}`, {
    method: "DELETE",
  });
}

// --- Releases (Single & Update) ---

export async function getRelease(id: string) {
  return apiFetch<Release>(`/api/releases/${id}`);
}

export async function updateRelease(
  id: string,
  data: { version?: string; environment?: string; deployedAt?: string },
) {
  return apiFetch<Release>(`/api/releases/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

// --- Fingerprint Rules ---

export interface FingerprintRule {
  id: string;
  projectId: string;
  name: string;
  pattern: string;
  groupBy: "message" | "stack" | "type";
  isActive: boolean;
  createdAt: string;
  updatedAt?: string | null;
}

export async function getFingerprintRules(params?: {
  projectId?: string;
  limit?: number;
  offset?: number;
}) {
  const qs = new URLSearchParams();
  if (params?.projectId) qs.set("projectId", params.projectId);
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.offset) qs.set("offset", String(params.offset));
  return apiFetch<{
    data: FingerprintRule[];
    total: number;
    limit: number;
    offset: number;
  }>(`/api/fingerprint-rules?${qs}`);
}

export async function getFingerprintRule(id: string) {
  return apiFetch<FingerprintRule>(`/api/fingerprint-rules/${id}`);
}

export async function createFingerprintRule(data: {
  projectId: string;
  name: string;
  pattern: string;
  groupBy?: "message" | "stack" | "type";
  isActive?: boolean;
}) {
  return apiFetch<FingerprintRule>("/api/fingerprint-rules", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateFingerprintRule(
  id: string,
  data: {
    name?: string;
    pattern?: string;
    groupBy?: "message" | "stack" | "type";
    isActive?: boolean;
  },
) {
  return apiFetch<FingerprintRule>(`/api/fingerprint-rules/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteFingerprintRule(id: string) {
  return apiFetch<{ ok: boolean }>(`/api/fingerprint-rules/${id}`, {
    method: "DELETE",
  });
}

// --- Notification Configurations ---

export interface NotificationConfig {
  id: string;
  projectId: string;
  channel: string;
  config: Record<string, string>;
  enabled: boolean;
  configured: boolean;
  createdAt: string;
  updatedAt?: string | null;
  source?: "db" | "env";
}

export async function getNotificationConfigs(projectId?: string) {
  const qs = new URLSearchParams();
  if (projectId) qs.set("projectId", projectId);
  return apiFetch<{ notifications: NotificationConfig[] }>(`/api/notifications?${qs}`);
}

export async function getNotificationConfig(channel: string, projectId?: string) {
  const qs = new URLSearchParams();
  if (projectId) qs.set("projectId", projectId);
  return apiFetch<NotificationConfig & { source?: "db" | "env" }>(
    `/api/notifications/${channel}?${qs}`,
  );
}

export async function updateNotificationConfig(
  channel: string,
  data: {
    projectId: string;
    config: Record<string, string>;
    enabled?: boolean;
  },
) {
  return apiFetch<{
    id: string;
    channel: string;
    created?: boolean;
    updated?: boolean;
  }>(`/api/notifications/${channel}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteNotificationConfig(channel: string, projectId?: string) {
  const qs = new URLSearchParams();
  if (projectId) qs.set("projectId", projectId);
  return apiFetch<{ deleted: boolean }>(`/api/notifications/${channel}?${qs}`, {
    method: "DELETE",
  });
}

export async function testNotificationChannel(channel: string, projectId?: string) {
  const qs = new URLSearchParams();
  if (projectId) qs.set("projectId", projectId);
  return apiFetch<{ ok: boolean; error?: string }>(`/api/notifications/${channel}/test?${qs}`, {
    method: "POST",
  });
}

export async function getHostHistory(hostId?: string, from?: string, to?: string, limit?: number) {
  const qs = new URLSearchParams();
  if (hostId) qs.set("hostId", hostId);
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  if (limit) qs.set("limit", String(limit));
  return apiFetch<{ data: HostStats[]; count: number }>(`/api/infrastructure/host/history?${qs}`);
}

export async function getMonitor(id: string) {
  return apiFetch<{ monitor: Monitor & { uptime24h: number } }>(`/api/monitors/${id}`);
}

export async function createMonitor(data: {
  name: string;
  url?: string;
  type?: string;
  group?: string;
  interval_seconds?: number;
  grace_seconds?: number;
  project_id: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  auth_type?: string;
  auth_value?: string;
  ignore_ssl?: boolean;
  max_redirects?: number;
  keyword?: string;
  keyword_not?: string;
  dns_record_type?: string;
  dns_expected_value?: string;
  dns_resolver?: string;
}) {
  return apiFetch<{ monitor: Monitor; heartbeatUrl?: string }>("/api/monitors", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateMonitor(
  id: string,
  data: {
    name?: string;
    url?: string;
    interval_seconds?: number;
    active?: boolean;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    auth_type?: string;
    auth_value?: string;
    ignore_ssl?: boolean;
    max_redirects?: number;
    keyword?: string;
    keyword_not?: string;
    dns_record_type?: string;
    dns_expected_value?: string;
    dns_resolver?: string;
  },
) {
  return apiFetch<{ monitor: Monitor }>(`/api/monitors/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function deleteMonitor(id: string) {
  return apiFetch<{ deleted: boolean }>(`/api/monitors/${id}`, {
    method: "DELETE",
  });
}

export async function rotateHeartbeatToken(id: string) {
  return apiFetch<{ monitor: Monitor; heartbeatUrl: string }>(
    `/api/monitors/${id}/heartbeat-token`,
    { method: "POST" },
  );
}

// --- Agent Health ---

export type AgentHealthSeverity = "critical" | "error" | "warning" | "info";

export interface AgentHealthCounts {
  critical: number;
  errors: number;
  warnings: number;
  info: number;
}

export interface AgentHealthFinding {
  code: string;
  severity: AgentHealthSeverity;
  client: string;
  component: string;
  fingerprint: string;
  change?: "new" | "reopened" | null;
}

export interface AgentHealthScan extends AgentHealthCounts {
  id: string;
  environmentId: string;
  scopeId: string;
  scannedAt: string;
  scannerVersion: string;
  complete: boolean;
  checked: number;
  coverage: Array<{
    client?: string;
    component: string;
    result: string;
    reason?: string;
    count: number;
  }>;
  changes: {
    status: "baseline" | "compared" | "partial" | "no-baseline" | "late";
    comparedTo: { id: string; scannedAt: string } | null;
    new: number;
    reopened: number;
    resolved: number;
    unverified: number;
  };
}

export interface AgentHealthScanDetail extends AgentHealthScan {
  findings: AgentHealthFinding[];
  resolvedFindings: AgentHealthFinding[];
}

export interface AgentHealthEnvironment {
  id: string;
  projectId: string;
  name: string;
  latest: AgentHealthScan | null;
  open: AgentHealthCounts | null;
}

export async function getAgentHealthEnvironments() {
  const qs = withProject(new URLSearchParams({ limit: "200" }));
  return apiFetch<{ data: AgentHealthEnvironment[]; total: number }>(
    `/api/agent-health/environments?${qs}`,
  );
}

export async function getAgentHealthScans(
  environmentId: string,
  params: { limit: number; offset: number; from?: string },
) {
  const qs = new URLSearchParams({ limit: String(params.limit), offset: String(params.offset) });
  if (params.from) qs.set("from", params.from);
  return apiFetch<{ data: AgentHealthScan[]; total: number }>(
    `/api/agent-health/environments/${environmentId}/scans?${qs}`,
  );
}

export async function getAgentHealthScan(id: string) {
  return apiFetch<AgentHealthScanDetail>(`/api/agent-health/scans/${id}`);
}
