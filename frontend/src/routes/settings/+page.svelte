<script lang="ts">
import ConfirmDialog from "#lib/adapters/ConfirmDialogAdapter.svelte";
import { type AlertChannel, alertChannels, targetHint } from "#lib/alert-channels.js";
import {
  type AlertRule,
  createAlert,
  createIngestKey,
  createProject,
  deleteAlert,
  deleteProject,
  getAlerts,
  getProjects,
  type Project,
  rotateApiKey,
} from "#lib/api.js";
import { apiKey, currentProject, showToast } from "#lib/stores.svelte.js";

let alerts = $state<AlertRule[]>([]);
let projects = $state<Project[]>([]);
let loading = $state(true);
let error = $state<string | null>(null);
let apiKeyInput = $state(apiKey.current);
let newAlertName = $state("");
let newAlertMetric = $state("error_rate");
let newAlertOperator = $state<"gt" | "gte" | "lt" | "lte">("gt");
let newAlertThreshold = $state(10);
let newAlertDuration = $state(300);
let newAlertChannel = $state<AlertChannel>("telegram");
let newAlertTarget = $state("");
let newProjectName = $state("");
let newProjectKey = $state<string | null>(null);
let rotatedKey = $state<string | null>(null);
let confirmIngestKey = $state<Project | null>(null);
let showIngestKey = $state(false);
let confirmDelete = $state<string | null>(null);
let confirmDeleteAlert = $state<string | null>(null);
let showDeleteProject = $state(false);
let showDeleteAlert = $state(false);

async function loadAlerts() {
  try {
    loading = true;
    error = null;
    const result = await getAlerts();
    alerts = result.alerts ?? [];
  } catch (e) {
    error = e instanceof Error ? e.message : "Failed to load alerts";
  } finally {
    loading = false;
  }
}

$effect(() => {
  loadAlerts();
});

function saveApiKey() {
  apiKey.current = apiKeyInput;
  showToast("API key saved", "success");
}

type Condition = Parameters<typeof createAlert>[0]["condition"];

/** What a rule watches, with the unit of its threshold and a useful first value. */
const METRICS: Record<
  string,
  { label: string; unit: string; threshold: number; duration?: number; make?: Partial<Condition> }
> = {
  error_rate: { label: "Errors per minute", unit: "/min", threshold: 10, duration: 300 },
  trace_error: { label: "Failed spans", unit: "spans", threshold: 5, duration: 300 },
  ai_cost: { label: "AI cost", unit: "USD", threshold: 5, duration: 86_400 },
  token_usage: { label: "AI tokens", unit: "tokens", threshold: 1_000_000, duration: 86_400 },
  agent_health: { label: "New Agent Health errors", unit: "errors", threshold: 1 },
  uptime_down: { label: "Failed uptime checks in a row", unit: "checks", threshold: 3 },
  cpu: {
    label: "CPU usage",
    unit: "%",
    threshold: 90,
    make: { type: "resource_threshold", resource: "cpu" },
  },
  memory: {
    label: "Memory usage",
    unit: "%",
    threshold: 90,
    make: { type: "resource_threshold", resource: "memory" },
  },
  disk: {
    label: "Disk usage",
    unit: "%",
    threshold: 90,
    make: { type: "resource_threshold", resource: "disk" },
  },
};
const WINDOWS = [
  [300, "5 min"],
  [3_600, "1 hour"],
  [86_400, "24 hours"],
  [604_800, "7 days"],
] as const;
const metric = $derived(METRICS[newAlertMetric]!);

function selectMetric() {
  newAlertThreshold = metric.threshold;
  newAlertDuration = metric.duration ?? 300;
  newAlertOperator = ["uptime_down", "agent_health"].includes(newAlertMetric) ? "gte" : "gt";
}

function describeCondition({
  type,
  resource,
  threshold,
  operator,
  duration,
}: AlertRule["condition"]) {
  const known = METRICS[type === "resource_threshold" ? (resource ?? "cpu") : type];
  const sign = { gt: ">", lt: "<", eq: "=", gte: "≥", lte: "≤" }[operator] ?? operator;
  const value = type === "ai_cost" ? `$${threshold}` : `${threshold} ${known?.unit ?? ""}`.trim();
  const period = known?.duration
    ? ` in ${WINDOWS.find(([seconds]) => seconds === duration)?.[1] ?? `${Math.round((duration ?? known.duration) / 60)} min`}`
    : "";
  return `${known?.label ?? type.replaceAll("_", " ")} ${sign} ${value}${period}`;
}

async function handleCreateAlert() {
  if (!newAlertName || !newAlertTarget) return;
  const projectId = currentProject.current || projects[0]?.id;
  if (!projectId) return;
  try {
    await createAlert({
      projectId,
      name: newAlertName,
      condition: {
        type: newAlertMetric as Condition["type"],
        operator: newAlertOperator,
        threshold: newAlertThreshold,
        ...(metric.duration ? { duration: newAlertDuration } : {}),
        ...(newAlertMetric === "uptime_down" ? { consecutiveFailures: newAlertThreshold } : {}),
        ...metric.make,
      },
      channels: [{ type: newAlertChannel, target: newAlertTarget }],
      cooldownSeconds: newAlertDuration >= 86_400 ? 21_600 : 300,
    });
  } catch (e) {
    error = e instanceof Error ? e.message : "Failed to create alert";
    return;
  }
  newAlertName = "";
  newAlertTarget = "";
  await loadAlerts();
  showToast("Alert rule created", "success");
}

async function handleDeleteAlert(id: string) {
  await deleteAlert(id);
  await loadAlerts();
  showToast("Alert rule deleted", "success");
}

async function loadProjects() {
  try {
    const result = await getProjects();
    projects = result.projects ?? [];
  } catch {
    // silent
  }
}

async function handleCreateProject() {
  if (!newProjectName.trim()) return;
  try {
    const result = await createProject(newProjectName.trim());
    newProjectKey = result.apiKey;
    newProjectName = "";
    await loadProjects();
    showToast("Project created", "success");
  } catch (e) {
    error = e instanceof Error ? e.message : "Failed to create project";
  }
}

async function handleDeleteProject(id: string) {
  try {
    await deleteProject(id);
    confirmDelete = null;
    if (currentProject.current === id) currentProject.current = "";
    await loadProjects();
    showToast("Project deleted", "success");
  } catch (e) {
    error = e instanceof Error ? e.message : "Failed to delete project";
  }
}

async function handleRotateKey(id: string) {
  try {
    const result = await rotateApiKey(id);
    rotatedKey = result.apiKey;
    showToast("API key rotated", "success");
  } catch (e) {
    error = e instanceof Error ? e.message : "Failed to rotate key";
  }
}

async function handleIngestKey(project: Project) {
  try {
    await createIngestKey(project.id);
    confirmIngestKey = null;
    await loadProjects();
    showToast("Ingest key created", "success");
  } catch (e) {
    error = e instanceof Error ? e.message : "Failed to create ingest key";
  }
}

/** The DSN for Sentry SDKs. The number is required by the SDKs and has no meaning here. */
const dsn = (key: string) => `${location.protocol}//${key}@${location.host}/1`;

async function copyDsn(key: string) {
  try {
    await navigator.clipboard.writeText(dsn(key));
    showToast("DSN copied", "success");
  } catch {
    showToast("Copying is blocked, select the text instead", "error");
  }
}

$effect(() => {
  loadProjects();
});
</script>

<svelte:head><title>Settings | HiAi Observe</title></svelte:head>

<div class="space-y-8">
  <h1 class="text-2xl font-bold">Settings</h1>

  {#if error}
    <div class="flex items-center gap-3 rounded-lg border border-[var(--destructive)]/50 bg-[color-mix(in_oklch,var(--destructive)_12%,transparent)] px-4 py-3 text-sm text-[var(--destructive)]">
      <svg class="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
      <span class="flex-1">{error}</span>
      <button type="button" onclick={() => loadAlerts()} class="rounded border border-[var(--destructive)]/50 px-2.5 py-1 text-xs text-[var(--destructive)] hover:bg-[color-mix(in_oklch,var(--destructive)_12%,transparent)] transition-colors">Retry</button>
    </div>
  {/if}

  <!-- Projects -->
  <section id="projects" class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
    <h2 class="mb-3 text-lg font-semibold">Projects</h2>

    <!-- Create form -->
    <div class="mb-4 flex items-center gap-3">
      <input
        type="text"
        bind:value={newProjectName}
        placeholder="New project name..."
        class="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm focus:border-[var(--primary)] focus:outline-none"
      />
      <button type="button"
        onclick={handleCreateProject}
        disabled={!newProjectName.trim()}
        class="rounded-md bg-[var(--primary)] px-4 py-2 text-sm font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-40"
      >
        Create
      </button>
    </div>

    {#if newProjectKey}
      <div class="mb-4 rounded-md border border-[var(--success)]/30 bg-[color-mix(in_oklch,var(--success)_18%,transparent)] p-3">
        <p class="text-sm font-medium text-[var(--success)]">Project created! Save this API key:</p>
        <code class="mt-1 block break-all text-xs text-[var(--foreground)]">{newProjectKey}</code>
        <button type="button" onclick={() => { newProjectKey = null; }} class="mt-2 text-xs text-[var(--muted-foreground)] hover:underline">Dismiss</button>
      </div>
    {/if}

    {#if rotatedKey}
      <div class="mb-4 rounded-md border border-[var(--warning)]/30 bg-[color-mix(in_oklch,var(--warning)_18%,transparent)] p-3">
        <p class="text-sm font-medium text-[var(--warning)]">New API key (save it now, it won't be shown again):</p>
        <code class="mt-1 block break-all text-xs text-[var(--foreground)]">{rotatedKey}</code>
        <button type="button" onclick={() => { rotatedKey = null; }} class="mt-2 text-xs text-[var(--muted-foreground)] hover:underline">Dismiss</button>
      </div>
    {/if}

    <!-- Project list -->
    {#if projects.length === 0}
      <p class="text-sm text-[var(--muted-foreground)]">No projects yet</p>
    {:else}
      <div class="space-y-2">
        {#each projects as project (project.id)}
          <div class="rounded-md border border-[var(--border)] p-3">
          <div class="flex items-center justify-between gap-3">
            <div class="min-w-0 flex-1">
              <p class="text-sm font-medium">{project.name}</p>
              <p class="text-xs text-[var(--muted-foreground)]">
                {project.slug} &middot; created {new Date(project.createdAt).toLocaleDateString()}
              </p>
            </div>
            <div class="flex items-center gap-2">
              <button type="button"
                onclick={() => handleRotateKey(project.id)}
                class="rounded border border-[var(--border)] px-2 py-1 text-xs text-[var(--muted-foreground)] hover:bg-[var(--accent)]"
              >
                Rotate Key
              </button>
              <button type="button"
                onclick={() => { confirmDelete = project.id; showDeleteProject = true; }}
                class="text-xs text-[var(--destructive)] hover:underline"
              >
                Delete
              </button>
            </div>
          </div>
          <div class="mt-2 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-2 text-xs text-[var(--muted-foreground)]">
            {#if project.ingestKey}
              {const key = $derived(project.ingestKey)}
              <span>Sentry DSN</span>
              <code class="min-w-0 break-all text-[var(--foreground)]">{dsn(key)}</code>
              <button type="button" onclick={() => copyDsn(key)} class="hover:underline">Copy</button>
              <button type="button" onclick={() => { confirmIngestKey = project; showIngestKey = true; }} class="hover:underline">Replace</button>
              <span class="basis-full">Safe in a browser: this key can send data but not read it.</span>
            {:else}
              <span>No ingest key. Create one to send errors from a browser.</span>
              <button type="button" onclick={() => handleIngestKey(project)} class="text-[var(--primary)] hover:underline">Create ingest key</button>
            {/if}
          </div>
          </div>
        {/each}
      </div>
    {/if}
  </section>

  <!-- API Key -->
  <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
    <h2 class="mb-3 text-lg font-semibold">API Key</h2>
    <div class="flex items-center gap-3">
      <input
        type="password"
        bind:value={apiKeyInput}
        placeholder="Enter your API key..."
        class="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm focus:border-[var(--primary)] focus:outline-none"
      />
      <button type="button"
        onclick={saveApiKey}
        class="rounded-md bg-[var(--primary)] px-4 py-2 text-sm font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]"
      >
        Save
      </button>
    </div>
    <p class="mt-2 text-xs text-[var(--muted-foreground)]">
      Used to authenticate API requests. Generate in your HiAi Observe instance.
    </p>
  </section>

  <!-- Alert Rules -->
  <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
    <h2 class="mb-3 text-lg font-semibold">Alert Rules</h2>

    <!-- Create form -->
    <div class="mb-4 grid grid-cols-1 gap-3 rounded-md border border-[var(--border)] bg-[var(--background)] p-4 sm:grid-cols-2 lg:grid-cols-4">
      <input
        type="text"
        bind:value={newAlertName}
        placeholder="Alert name..."
        class="rounded border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-sm focus:border-[var(--primary)] focus:outline-none"
      />
      <select bind:value={newAlertMetric} onchange={selectMetric} aria-label="Metric" class="rounded border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-sm">
        {#each Object.entries(METRICS) as [value, { label }] (value)}
          <option {value}>{label}</option>
        {/each}
      </select>
      <div class="flex items-center gap-2">
        <select bind:value={newAlertOperator} aria-label="Comparison" class="rounded border border-[var(--border)] bg-[var(--card)] px-2 py-1.5 text-sm">
          <option value="gt">&gt;</option>
          <option value="lt">&lt;</option>
          <option value="gte">&ge;</option>
          <option value="lte">&le;</option>
        </select>
        <input
          type="number"
          bind:value={newAlertThreshold}
          min="0"
          step="any"
          aria-label="Threshold"
          class="w-24 min-w-0 rounded border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-sm focus:border-[var(--primary)] focus:outline-none"
        />
        <span class="text-xs text-[var(--muted-foreground)]">{metric.unit}</span>
      </div>
      {#if metric.duration}
        <select bind:value={newAlertDuration} aria-label="Time window" class="rounded border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-sm">
          {#each WINDOWS as [seconds, label] (seconds)}
            <option value={seconds}>within {label}</option>
          {/each}
        </select>
      {/if}
      <select aria-label="Notification channel" bind:value={newAlertChannel} onchange={() => { newAlertTarget = ""; }} class="rounded border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-sm">
        {#each alertChannels as [id, label] (id)}
          <option value={id}>{label}</option>
        {/each}
      </select>
      <input
        type="text"
        bind:value={newAlertTarget}
        aria-label={targetHint(newAlertChannel)}
        placeholder={targetHint(newAlertChannel)}
        class="rounded border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-sm focus:border-[var(--primary)] focus:outline-none sm:col-span-2 lg:col-span-3"
      />
      <button type="button"
        onclick={handleCreateAlert}
        disabled={!newAlertName || !newAlertTarget}
        class="rounded-md bg-[var(--primary)] px-4 py-1.5 text-sm font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-40"
      >
        Add Alert
      </button>
    </div>

    <!-- Alert list -->
    {#if loading}
      <p class="text-sm text-[var(--muted-foreground)]">Loading...</p>
    {:else if alerts.length === 0}
      <p class="text-sm text-[var(--muted-foreground)]">No alert rules configured</p>
    {:else}
      <div class="space-y-2">
        {#each alerts as alert (alert.id)}
          <div class="flex items-center justify-between rounded-md border border-[var(--border)] p-3">
            <div>
              <p class="text-sm font-medium">{alert.name}</p>
              <p class="text-xs text-[var(--muted-foreground)]">
                {describeCondition(alert.condition)}
                &middot; {alert.channels.map((c) => c.type).join(", ") || "project channels"}{alert.isActive ? "" : " · off"}
              </p>
            </div>
            <div class="flex items-center gap-2">
              <span class="h-2 w-2 rounded-full {alert.isActive ? 'bg-[var(--success)]' : 'bg-[var(--muted-foreground)]'}"></span>
              <button type="button"
                onclick={() => { confirmDeleteAlert = alert.id; showDeleteAlert = true; }}
                class="text-xs text-[var(--destructive)] hover:underline"
              >
                Delete
              </button>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </section>

  <!-- Notifications -->
  <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
    <div class="mb-3 flex items-center justify-between">
      <h2 class="text-lg font-semibold">Notification Channels</h2>
      <a
        href="/settings/notifications"
        class="rounded-md bg-[var(--primary)] px-3 py-1.5 text-sm font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]"
      >
        Configure
      </a>
    </div>
    <div class="space-y-3">
      <div class="flex items-center justify-between rounded-md border border-[var(--border)] p-3">
        <div>
          <p class="text-sm font-medium">Telegram</p>
          <p class="text-xs text-[var(--muted-foreground)]">Bot API alerts with MarkdownV2 formatting</p>
        </div>
        <span class="rounded-full px-2 py-0.5 text-xs bg-[var(--accent)] text-[var(--muted-foreground)]">Configure in .env</span>
      </div>
      <div class="flex items-center justify-between rounded-md border border-[var(--border)] p-3">
        <div>
          <p class="text-sm font-medium">Discord</p>
          <p class="text-xs text-[var(--muted-foreground)]">Webhook alerts with rich embeds</p>
        </div>
        <span class="rounded-full px-2 py-0.5 text-xs bg-[var(--accent)] text-[var(--muted-foreground)]">Configure in .env</span>
      </div>
      <div class="flex items-center justify-between rounded-md border border-[var(--border)] p-3">
        <div>
          <p class="text-sm font-medium">Email (SMTP)</p>
          <p class="text-xs text-[var(--muted-foreground)]">HTML email alerts via SMTP</p>
        </div>
        <span class="rounded-full px-2 py-0.5 text-xs bg-[var(--accent)] text-[var(--muted-foreground)]">Configure in .env</span>
      </div>
    </div>
  </section>

  <!-- Data Retention -->
  <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
    <div class="mb-3 flex items-center justify-between">
      <h2 class="text-lg font-semibold">Data Retention</h2>
      <a
        href="/settings/retention"
        class="rounded-md bg-[var(--primary)] px-3 py-1.5 text-sm font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]"
      >
        Manage
      </a>
    </div>
    <div class="flex items-center justify-between rounded-md border border-[var(--border)] p-3">
      <div>
        <p class="text-sm font-medium">Storage & Retention Policies</p>
        <p class="text-xs text-[var(--muted-foreground)]">View table sizes and configure per-table data retention periods</p>
      </div>
      <svg class="h-5 w-5 text-[var(--muted-foreground)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
      </svg>
    </div>
  </section>

  <!-- Team Management -->
  <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
    <div class="mb-3 flex items-center justify-between">
      <h2 class="text-lg font-semibold">Team</h2>
      <a
        href="/settings/team"
        class="rounded-md bg-[var(--primary)] px-3 py-1.5 text-sm font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]"
      >
        Manage
      </a>
    </div>
    <a
      href="/settings/team"
      class="flex items-center justify-between rounded-md border border-[var(--border)] p-3 transition-colors hover:bg-[var(--primary)]/5"
    >
      <div>
        <p class="text-sm font-medium">Team Members</p>
        <p class="text-xs text-[var(--muted-foreground)]">Manage team members, roles, and issue assignments</p>
      </div>
      <svg class="h-5 w-5 text-[var(--muted-foreground)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        <path d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
      </svg>
    </a>
  </section>
</div>

<ConfirmDialog
  bind:open={showIngestKey}
  title="Replace Ingest Key"
  message="The current key stops working at once. Apps that use it stop sending errors until you update their DSN."
  confirmLabel="Replace Key"
  variant="danger"
  onconfirm={() => { if (confirmIngestKey) handleIngestKey(confirmIngestKey); }}
  oncancel={() => { confirmIngestKey = null; }}
/>

<!-- Confirm delete project dialog -->
<ConfirmDialog
  bind:open={showDeleteProject}
  title="Delete Project"
  message="Are you sure you want to delete this project? All associated data (issues, traces, alerts) will be permanently removed."
  confirmLabel="Delete Project"
  variant="danger"
  onconfirm={() => { if (confirmDelete) { handleDeleteProject(confirmDelete); } }}
  oncancel={() => { confirmDelete = null; }}
/>

<!-- Confirm delete alert dialog -->
<ConfirmDialog
  bind:open={showDeleteAlert}
  title="Delete Alert Rule"
  message="Are you sure you want to delete this alert rule? You will no longer receive notifications for this condition."
  confirmLabel="Delete Alert"
  variant="danger"
  onconfirm={() => { if (confirmDeleteAlert) { handleDeleteAlert(confirmDeleteAlert); confirmDeleteAlert = null; } }}
  oncancel={() => { confirmDeleteAlert = null; }}
/>
