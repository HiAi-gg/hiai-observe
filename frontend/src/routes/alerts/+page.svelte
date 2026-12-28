<script lang="ts">
import {
  deleteNotificationConfig,
  getNotificationChannels,
  getNotificationConfig,
  getNotificationConfigs,
  getProjects,
  type Project,
  testNotificationChannel,
  updateNotificationConfig,
} from "#lib/api.js";
import AlertHistory from "#lib/components/AlertHistory.svelte";
import { masked, notificationFields, notificationInputType } from "#lib/notification-fields.js";
import { currentProject, showToast } from "#lib/stores.svelte.js";

interface ConfigField {
  key: string;
  label: string;
  envVar: string;
  required: boolean;
}

interface Channel {
  type: string;
  name: string;
  description: string;
  configFields: ConfigField[];
  configured: boolean;
}

let channels = $state<Channel[]>([]);
let projects = $state<Project[]>([]);
let loading = $state(true);
let error = $state<string | null>(null);
let loadVersion = 0;
let editorVersion = 0;
let savedValues = $state<Record<string, string>>({});

// Modal / Editing state
let activeChannel = $state<Channel | null>(null);
let modalOpen = $state(false);
let configValues = $state<Record<string, string>>({});
let isEnabled = $state(true);
let loadingConfig = $state(false);
let saving = $state(false);
let testing = $state(false);
let configSource = $state<"db" | "env" | "none">("env");

const activeProjectId = $derived(
  currentProject.current || (projects.length === 1 ? projects[0]?.id : ""),
);

async function loadData(silent = false) {
  const version = ++loadVersion;
  const projectId = activeProjectId;
  try {
    if (!silent) loading = true;
    error = null;

    const [channelsResult, projectsResult, configs] = await Promise.all([
      getNotificationChannels(),
      getProjects(),
      projectId ? getNotificationConfigs(projectId) : Promise.resolve({ notifications: [] }),
    ]);

    if (version !== loadVersion) return;
    projects = projectsResult.projects ?? [];
    channels = channelsResult.channels.map((channel) => {
      const row = configs.notifications.find(
        (c) => c.projectId === projectId && c.channel === channel.type,
      );
      return row ? { ...channel, configured: row.enabled && row.configured } : channel;
    });
  } catch (e) {
    if (version === loadVersion)
      error = e instanceof Error ? e.message : "Failed to load notification channels";
  } finally {
    if (version === loadVersion) loading = false;
  }
}

$effect(() => {
  ++editorVersion;
  modalOpen = false;
  savedValues = {};
  configValues = {};
  loadData();
});

$effect(() => {
  const interval = setInterval(() => loadData(true), 15_000);
  return () => clearInterval(interval);
});

async function openConfigure(channel: Channel) {
  if (!activeProjectId) {
    showToast("Please select a project first", "error");
    return;
  }

  const version = ++editorVersion;
  savedValues = {};
  activeChannel = channel;
  modalOpen = true;
  loadingConfig = true;
  configValues = {};
  isEnabled = true;
  configSource = "none";

  try {
    const existing = await getNotificationConfig(channel.type, activeProjectId);
    if (version !== editorVersion) return;
    if (existing) {
      isEnabled = existing.enabled !== false;
      configSource = existing.source || "db";
      savedValues = existing.source === "db" ? existing.config : {};
      for (const field of channel.configFields) {
        const value = existing.config?.[field.key] || "";
        configValues[field.key] = masked(value) ? "" : value;
      }
    }
  } catch {
    if (version !== editorVersion) return;
    modalOpen = false;
    showToast("Could not load the saved settings", "error");
  } finally {
    if (version === editorVersion) loadingConfig = false;
  }
}

async function handleSave() {
  if (!activeChannel || !activeProjectId || loadingConfig) return;
  const version = editorVersion;

  // Validate required fields
  const missingFields = activeChannel.configFields
    .filter((f) => f.required && !configValues[f.key]?.trim() && !masked(savedValues[f.key]))
    .map((f) => f.label);

  if (missingFields.length > 0) {
    showToast(`Missing required fields: ${missingFields.join(", ")}`, "error");
    return;
  }

  try {
    saving = true;
    const form = new FormData();
    for (const [key, value] of Object.entries(configValues)) form.set(key, value);
    await updateNotificationConfig(activeChannel.type, {
      projectId: activeProjectId,
      enabled: isEnabled,
      config: notificationFields(activeChannel.configFields, form, savedValues),
    });
    if (version !== editorVersion) return;
    showToast(`${activeChannel.name} configuration saved`, "success");
    modalOpen = false;
    await loadData();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "Failed to save configuration", "error");
  } finally {
    saving = false;
  }
}

async function handleTest() {
  if (!activeChannel || !activeProjectId) return;
  try {
    testing = true;
    showToast(`Sending test notification to ${activeChannel.name}...`, "info");
    const result = await testNotificationChannel(activeChannel.type, activeProjectId);
    if (result.ok) {
      showToast("Test notification sent successfully!", "success");
    } else {
      showToast(result.error || "Failed to send test notification", "error");
    }
  } catch (e) {
    showToast(e instanceof Error ? e.message : "Test failed", "error");
  } finally {
    testing = false;
  }
}

async function handleDelete() {
  if (!activeChannel || !activeProjectId) return;
  try {
    const version = editorVersion;
    await deleteNotificationConfig(activeChannel.type, activeProjectId);
    if (version !== editorVersion) return;
    showToast(`${activeChannel.name} configuration removed from DB`, "success");
    modalOpen = false;
    await loadData();
  } catch (e) {
    showToast("Failed to remove configuration", "error");
  }
}
</script>

<svelte:head>
  <title>Alerts | HiAi Observe</title>
</svelte:head>

<div class="md:p-6 max-w-[1400px] mx-auto space-y-6">
  <!-- Header -->
  <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
    <div>
      <h1 class="text-2xl font-bold text-[var(--foreground)]">Alerts</h1>
      <p class="mt-1 text-sm text-[var(--muted-foreground)]">
        Every rule writes to alert history. Add project channels below for external delivery.
      </p>
    </div>
    <div class="flex items-center gap-3">
      {#if projects.length > 1}
        <select
          aria-label="Project" bind:value={currentProject.current}
          class="max-w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-sm focus:border-[var(--primary)] focus:outline-none"
        >
          <option value="">All projects</option>
          {#each projects as project (project.id)}
            <option value={project.id}>{project.name}</option>
          {/each}
        </select>
      {/if}
    </div>
  </div>

  <!-- Error banner -->
  {#if error}
    <div class="flex items-center gap-3 rounded-lg border border-[var(--destructive)]/50 bg-[color-mix(in_oklch,var(--destructive)_12%,transparent)] px-4 py-3 text-sm text-[var(--destructive)]">
      <svg class="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
      </svg>
      <span class="flex-1">{error}</span>
      <button type="button" onclick={() => loadData()} class="rounded border border-[var(--destructive)]/50 px-2.5 py-1 text-xs text-[var(--destructive)] hover:bg-[color-mix(in_oklch,var(--destructive)_12%,transparent)] transition-colors">Retry</button>
    </div>
  {/if}

  {#key activeProjectId}
    <AlertHistory projectId={activeProjectId} compact />
  {/key}
  <div>
    <h2 class="text-lg font-semibold">Notification channels</h2>
    {#if !activeProjectId}
      <p class="text-sm text-[var(--muted-foreground)]">Select a project to configure its channels.</p>
    {/if}
  </div>
  <!-- Grid of 10 Channel Cards -->
  {#if loading}
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {#each Array(10) as _, i (i)}
        <div class="h-40 animate-pulse rounded-xl bg-[var(--card)]" style="opacity: {1 - i * 0.08}"></div>
      {/each}
    </div>
  {:else}
    <div class="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
      {#each channels as channel (channel.type)}
        <div class="flex flex-col justify-between rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 hover:border-[var(--primary)]/30 hover:shadow-md transition-all duration-200">
          <div class="space-y-3">
            <div class="flex items-center justify-between">
              <h3 class="text-lg font-bold text-[var(--foreground)]">{channel.name}</h3>
              <span class="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold {channel.configured ? 'bg-success/10 text-success' : 'bg-muted text-muted-foreground'}">
                <span class="h-1.5 w-1.5 rounded-full {channel.configured ? 'bg-success' : 'bg-muted-foreground'}"></span>
                {channel.configured ? 'Configured' : 'Not Configured'}
              </span>
            </div>
            <p class="text-sm text-[var(--muted-foreground)] leading-relaxed min-h-[40px]">
              {channel.description}
            </p>
          </div>

          <div class="mt-5 pt-4 border-t border-[var(--border)]/50 flex items-center justify-between">
            <span class="text-xs text-[var(--muted-foreground)]">
              {channel.configFields.length} config {channel.configFields.length === 1 ? 'field' : 'fields'}
            </span>
            <button type="button"
              disabled={!activeProjectId} onclick={() => openConfigure(channel)}
              class="rounded-lg bg-[var(--primary)]/10 px-3.5 py-1.5 text-xs font-bold text-[var(--primary)] hover:bg-[var(--primary)]/20 transition-all duration-150"
            >
              Configure
            </button>
          </div>
        </div>
      {/each}
    </div>
  {/if}

  <!-- Configure Modal -->
  {#if modalOpen && activeChannel}
    <div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs" role="dialog" aria-modal="true">
      <div class="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--card)] p-6 shadow-2xl space-y-5 animate-in fade-in zoom-in-95 duration-150">
        <!-- Modal Header -->
        <div class="flex items-center justify-between border-b border-[var(--border)] pb-3">
          <div>
            <h2 class="text-xl font-bold text-[var(--foreground)]">
              Configure {activeChannel.name}
            </h2>
            <p class="text-xs text-[var(--muted-foreground)] mt-0.5">
              Source: <span class="font-semibold capitalize text-[var(--muted-foreground)]">{configSource}</span>
            </p>
          </div>
          <button type="button" aria-label="Close"
            onclick={() => { modalOpen = false; }}
            class="text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            <svg class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <!-- Modal Body -->
        {#if loadingConfig}
          <div class="py-12 flex flex-col items-center justify-center gap-3">
            <div class="h-6 w-6 animate-spin rounded-full border-2 border-[var(--primary)] border-t-transparent"></div>
            <span class="text-xs text-[var(--muted-foreground)]">Loading configuration...</span>
          </div>
        {:else}
          <div class="space-y-4 max-h-[400px] overflow-y-auto pr-1">
            <!-- Enabled toggle -->
            <div class="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--background)] p-3">
              <span class="text-sm font-medium text-[var(--muted-foreground)]">Channel Enabled</span>
              <input
                type="checkbox" aria-label="Channel enabled"
                bind:checked={isEnabled}
                class="h-4 w-4 rounded border-[var(--border)] text-[var(--primary)] focus:ring-[var(--primary)]"
              />
            </div>

            <!-- Dynamic Form Fields -->
            {#each activeChannel.configFields as field (field.key)}
              <div class="space-y-1">
                <div class="flex items-center justify-between">
                  <label for="field-{field.key}" class="text-xs font-semibold text-[var(--muted-foreground)] uppercase tracking-wider">
                    {field.label}
                    {#if field.required}
                      <span class="text-[var(--destructive)] font-bold">*</span>
                    {/if}
                  </label>
                  {#if field.envVar}
                    <span class="text-[10px] font-mono text-[var(--muted-foreground)]">
                      env: {field.envVar}
                    </span>
                  {/if}
                </div>
                {const inputType = $derived(notificationInputType(field.key))}
                <input
                  id="field-{field.key}"
                  type={inputType}
                  autocomplete={inputType === "password" ? "new-password" : "off"}
                  value={configValues[field.key]}
                  oninput={(e) => { configValues[field.key] = e.currentTarget.value; }}
                  placeholder={masked(savedValues[field.key]) ? "Leave blank to keep saved value" : field.envVar || "name@example.com"}
                  class="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
                />
              </div>
            {/each}
          </div>
        {/if}

        <!-- Modal Footer -->
        <div class="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[var(--border)]">
          <div class="flex flex-wrap gap-2">
            {#if configSource === "db"}
              <button type="button"
                onclick={handleDelete}
                class="rounded-lg border border-[var(--destructive)]/30 px-3 py-2 text-xs font-semibold text-[var(--destructive)] hover:bg-[var(--destructive)]/10 transition-colors"
              >
                Delete Config
              </button>
            {/if}
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button"
              onclick={handleTest}
              disabled={testing || saving || loadingConfig}
              class="rounded-lg border border-[var(--border)] px-4 py-2 text-xs font-semibold text-[var(--muted-foreground)] hover:bg-[var(--accent)] transition-colors disabled:opacity-40"
            >
              {testing ? "Testing..." : "Test saved config"}
            </button>
            <button type="button"
              onclick={handleSave}
              disabled={saving || testing || loadingConfig}
              class="rounded-lg bg-[var(--primary)] px-5 py-2 text-xs font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] transition-colors disabled:opacity-40"
            >
              {saving ? "Saving..." : "Save Config"}
            </button>
          </div>
        </div>
      </div>
    </div>
  {/if}
</div>
