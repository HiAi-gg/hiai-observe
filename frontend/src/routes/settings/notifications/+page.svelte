<script lang="ts">
import { testSummary } from "#lib/alert-history.js";
import {
  getNotificationChannels,
  getNotificationConfig,
  getNotificationConfigs,
  getProjects,
  type NotificationConfig,
  type Project,
  testAllAlerts,
  updateNotificationConfig,
} from "#lib/api.js";
import { masked, notificationFields, notificationInputType } from "#lib/notification-fields.js";
import { currentProject } from "#lib/stores.svelte.js";

let channels = $state<
  Array<{
    type: string;
    name: string;
    description: string;
    configFields: Array<{ key: string; label: string; envVar: string; required: boolean }>;
    configured: boolean;
  }>
>([]);

let loading = $state(true);
let testing = $state(false);
let testResult = $state<{ message: string; success: boolean } | null>(null);

let saving = $state("");
let projects = $state<Project[]>([]);
let saved = $state<Record<string, NotificationConfig>>({});
const activeProjectId = $derived(
  currentProject.current || (projects.length === 1 ? projects[0]?.id : ""),
);
let saveResult = $state<{ message: string; success: boolean; channel?: string } | null>(null);
let request = 0;

async function loadChannels(projectId: string) {
  const version = ++request;
  loading = true;
  saved = {};
  try {
    const [result, configured, projectList] = await Promise.all([
      getNotificationChannels(),
      projectId ? getNotificationConfigs(projectId) : Promise.resolve({ notifications: [] }),
      getProjects(),
    ]);
    if (version !== request) return;
    projects = projectList.projects ?? [];
    channels = result.channels;
    saved = Object.fromEntries(
      configured.notifications.filter((c) => c.projectId === projectId).map((c) => [c.channel, c]),
    );
  } catch {
    if (version !== request) return;
    channels = [];
    saveResult = { message: "Failed to load notification settings", success: false };
  } finally {
    if (version === request) loading = false;
  }
}

$effect(() => {
  saveResult = null;
  testResult = null;
  void loadChannels(activeProjectId);
});

async function handleTestAll() {
  if (!activeProjectId || testing) return;
  const version = request;
  testing = true;
  testResult = null;
  try {
    const result = await testAllAlerts(activeProjectId);
    if (version !== request) return;
    testResult = result.results.length
      ? testSummary(
          result.results.flatMap((r) => r.channels),
          result.results.some((r) => r.delivery === "failed"),
        )
      : { message: "No active rules to test", success: true };
  } catch {
    if (version === request) testResult = { message: "Failed to run rule tests", success: false };
  } finally {
    testing = false;
  }
}

async function save(form: HTMLFormElement, channel: (typeof channels)[number], projectId: string) {
  if (saving || !projectId || activeProjectId !== projectId) return;
  saving = channel.type;
  saveResult = null;
  try {
    const data = new FormData(form);
    const config = notificationFields(channel.configFields, data, saved[channel.type]?.config);
    await updateNotificationConfig(channel.type, {
      projectId,
      config,
      enabled: data.has("enabled"),
    });
    if (projectId !== activeProjectId || !form.isConnected) return;
    // Reload just the saved channel so edits in other forms survive.
    form.reset();
    try {
      const row = await getNotificationConfig(channel.type, projectId);
      if (projectId !== activeProjectId || !form.isConnected) return;
      saved[channel.type] = row;
    } catch {
      if (projectId === activeProjectId && form.isConnected) {
        saveResult = {
          message: "Saved. Reload before editing this channel again.",
          success: true,
          channel: channel.type,
        };
      }
      return;
    }
    saveResult = { message: `${channel.name} saved`, success: true, channel: channel.type };
  } catch {
    if (projectId === activeProjectId && form.isConnected)
      saveResult = {
        message: `Could not save ${channel.name}`,
        success: false,
        channel: channel.type,
      };
  } finally {
    saving = "";
  }
}
</script>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-bold text-[var(--foreground)]">Notification Channels</h1>
      <p class="text-sm text-[var(--muted-foreground)]">Configure how alerts are delivered</p>
    </div>
    <a
      href="/settings"
      class="rounded-md border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--muted-foreground)] hover:bg-[var(--card)]"
    >
      Back to Settings
    </a>
  </div>

  {#if projects.length > 1}
    <select aria-label="Project" bind:value={currentProject.current} class="max-w-full rounded border border-[var(--border)] bg-[var(--card)] p-2 text-sm">
      <option value="">All projects</option>
      {#each projects as project (project.id)}
        <option value={project.id}>{project.name}</option>
      {/each}
    </select>
  {/if}

  {#if loading}
    <p role="status">Loading channels…</p>
  {:else if saveResult && !saveResult.channel}
    <p role="alert">{saveResult.message}</p>
  {:else}
    {#if !activeProjectId}
      <p class="text-sm text-[var(--muted-foreground)]">Select a project to configure notifications.</p>
    {/if}
    {#key activeProjectId}
      {const projectId = $derived(activeProjectId)}
      <div class="grid items-start gap-4 lg:grid-cols-2">
        {#each channels as channel (channel.type)}
          {const row = $derived(saved[channel.type])}
          {#key row}
          <form
            class="min-w-0 space-y-3 rounded-lg border border-[var(--border)] bg-[var(--card)] p-4"
            aria-label={channel.name}
            autocomplete="off"
            onsubmit={(e) => { e.preventDefault(); void save(e.currentTarget, channel, projectId); }}
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 class="font-semibold">{channel.name}</h2>
              <span class="text-xs text-[var(--muted-foreground)]">
                {row ? !row.enabled ? "Disabled" : row.configured ? "Project configured" : "Incomplete" : channel.configured ? "Server configured" : "Not configured"}
              </span>
            </div>
            <p class="text-sm text-[var(--muted-foreground)]">{channel.description}</p>
            <fieldset disabled={!projectId || saving === channel.type} class="min-w-0 space-y-3">
              <label class="flex items-center gap-2 text-sm">
                <input type="checkbox" name="enabled" checked={row?.enabled ?? true} /> Enabled
              </label>
              {#each channel.configFields as field (field.key)}
                {const kind = $derived(notificationInputType(field.key))}
                {const value = $derived(row?.config[field.key])}
                <label class="block text-sm">
                  {field.label}{field.required ? "" : " (optional)"}
                  <input
                    type={kind} name={field.key} required={field.required && !masked(value)}
                    autocomplete={kind === "password" ? "new-password" : "off"}
                    value={masked(value) ? "" : value ?? (field.key === "port" ? "587" : "")}
                    placeholder={masked(value) ? "Leave blank to keep saved value" : ""}
                    min={kind === "number" ? 1 : undefined}
                    max={kind === "number" ? 65535 : undefined}
                    class="mt-1 block w-full min-w-0 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2"
                  />
                </label>
              {/each}
              <button type="submit" disabled={!!saving}
                class="rounded-md bg-[var(--primary)] px-4 py-2 text-sm font-medium text-[var(--primary-foreground)] disabled:opacity-50">
                {saving === channel.type ? "Saving…" : "Save " + channel.name}
              </button>
            </fieldset>
            {#if saveResult?.channel === channel.type}
              <p role="status" class="text-sm">{saveResult.message}</p>
            {/if}
          </form>
          {/key}
        {/each}
      </div>
    {/key}
  {/if}

  <div class="flex items-center gap-3">
    <button type="button"
      onclick={handleTestAll}
      disabled={testing || !activeProjectId || !!saving}
      class="rounded-md border border-[var(--border)] px-4 py-2 text-sm font-medium text-[var(--foreground)] hover:bg-[var(--card)] disabled:opacity-50"
    >
      {testing ? "Sending..." : "Test all active rules for this project"}
    </button>
  </div>

  {#if testResult}
    <div
      class="rounded-md p-3 text-sm {testResult.success ? 'bg-[var(--success)]/10 text-[var(--success)]' : 'bg-[var(--destructive)]/10 text-[var(--destructive)]'}"
    >
      {testResult.message}
    </div>
  {/if}

  <!-- Environment Variables Reference -->
  <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
    <h2 class="mb-3 text-lg font-semibold text-[var(--foreground)]">Environment Variables</h2>
    <p class="mb-3 text-sm text-[var(--muted-foreground)]">
      These can also be set in your <code class="rounded bg-[var(--background)] px-1 py-0.5 text-xs">.env</code> file.
    </p>
    <div class="overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b border-[var(--border)]">
            <th class="py-2 text-left font-medium text-[var(--muted-foreground)]">Variable</th>
            <th class="py-2 text-left font-medium text-[var(--muted-foreground)]">Channel</th>
            <th class="py-2 text-left font-medium text-[var(--muted-foreground)]">Required</th>
          </tr>
        </thead>
        <tbody>
          {#each channels as channel (channel.type)}
            {#each channel.configFields.filter(f=>f.envVar) as field (field.key)}
              <tr class="border-b border-[var(--border)]/50">
                <td class="py-1.5 font-mono text-xs text-[var(--foreground)]">{field.envVar}</td>
                <td class="py-1.5 text-[var(--muted-foreground)]">{channel.name}</td>
                <td class="py-1.5">
                  {#if field.required}
                    <span class="text-[var(--destructive)]">Yes</span>
                  {:else}
                    <span class="text-[var(--muted-foreground)]">Optional</span>
                  {/if}
                </td>
              </tr>
            {/each}
          {/each}
        </tbody>
      </table>
    </div>
  </section>
</div>
