<script lang="ts">
import {
  getNotificationChannels,
  getNotificationConfigs,
  testAllAlerts,
  updateNotificationConfig,
} from "#lib/api.js";
import { notificationFields, notificationInputType } from "#lib/notification-fields.js";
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
let saved = $state<string[]>([]);
let saveResult = $state<{ message: string; success: boolean; channel?: string } | null>(null);
let request = 0;

async function loadChannels(projectId: string) {
  const version = ++request;
  loading = true;
  saved = [];
  try {
    const [result, configured] = await Promise.all([
      getNotificationChannels(),
      projectId ? getNotificationConfigs(projectId) : Promise.resolve({ notifications: [] }),
    ]);
    if (version !== request) return;
    channels = result.channels;
    saved = configured.notifications
      .filter((c) => c.projectId === projectId && c.enabled && c.configured)
      .map((c) => c.channel);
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
  void loadChannels(currentProject.current);
});

async function handleTestAll() {
  testing = true;
  testResult = null;
  try {
    const result = await testAllAlerts();
    testResult = { message: result.message, success: true };
  } catch {
    testResult = { message: "Failed to send test notifications", success: false };
  } finally {
    testing = false;
  }
}

async function save(form: HTMLFormElement, channel: (typeof channels)[number], projectId: string) {
  if (saving || !projectId || currentProject.current !== projectId) return;
  saving = channel.type;
  saveResult = null;
  try {
    const config = notificationFields(channel.configFields, new FormData(form));
    await updateNotificationConfig(channel.type, { projectId, config, enabled: true });
    if (projectId !== currentProject.current || !form.isConnected) return;
    form.reset();
    saved = [...saved, channel.type];
    saveResult = { message: channel.name + " saved", success: true, channel: channel.type };
  } catch {
    if (projectId === currentProject.current && form.isConnected)
      saveResult = {
        message: "Could not save " + channel.name,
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

  {#if loading}
    <p role="status">Loading channels…</p>
  {:else if saveResult && !saveResult.channel}
    <p role="alert">{saveResult.message}</p>
  {:else}
    {#if !currentProject.current}
      <p class="text-sm text-[var(--muted-foreground)]">Select a project to configure notifications.</p>
    {/if}
    {#key currentProject.current}
      {const projectId = $derived(currentProject.current)}
      <div class="grid items-start gap-4 lg:grid-cols-2">
        {#each channels as channel (channel.type)}
          <form
            class="min-w-0 space-y-3 rounded-lg border border-[var(--border)] bg-[var(--card)] p-4"
            aria-label={channel.name}
            autocomplete="off"
            onsubmit={(e) => { e.preventDefault(); void save(e.currentTarget, channel, projectId); }}
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 class="font-semibold">{channel.name}</h2>
              <span class="text-xs text-[var(--muted-foreground)]">
                {saved.includes(channel.type) ? "Project configured" : channel.configured ? "Server configured" : "Not configured"}
              </span>
            </div>
            <p class="text-sm text-[var(--muted-foreground)]">{channel.description}</p>
            <fieldset disabled={!projectId || saving === channel.type} class="min-w-0 space-y-3">
              {#each channel.configFields as field (field.key)}
                {const kind = $derived(notificationInputType(field.key))}
                <label class="block text-sm">
                  {field.label}{field.required ? "" : " (optional)"}
                  <input
                    type={kind} name={field.key} required={field.required}
                    autocomplete={kind === "password" ? "new-password" : "off"}
                    value={field.key === "port" ? "587" : ""}
                    min={kind === "number" ? 1 : undefined}
                    max={kind === "number" ? 65535 : undefined}
                    class="mt-1 block w-full min-w-0 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2"
                  />
                </label>
              {/each}
              {#if saved.includes(channel.type)}
                <p class="text-xs text-[var(--muted-foreground)]">Saving replaces all fields for this channel.</p>
              {/if}
              <button type="submit" disabled={!!saving}
                class="rounded-md bg-[var(--primary)] px-4 py-2 text-sm font-medium text-[var(--primary-foreground)] disabled:opacity-50">
                {saving === channel.type ? "Saving…" : "Save " + channel.name}
              </button>
            </fieldset>
            {#if saveResult?.channel === channel.type}
              <p role="status" class="text-sm">{saveResult.message}</p>
            {/if}
          </form>
        {/each}
      </div>
    {/key}
  {/if}

  <div class="flex items-center gap-3">
    <button type="button"
      onclick={handleTestAll}
      disabled={testing}
      class="rounded-md border border-[var(--border)] px-4 py-2 text-sm font-medium text-[var(--foreground)] hover:bg-[var(--card)] disabled:opacity-50"
    >
      {testing ? "Sending..." : "Send Test Notification"}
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
            {#each channel.configFields as field (field.key)}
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
