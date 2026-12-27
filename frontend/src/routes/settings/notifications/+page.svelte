<script lang="ts">
import { getNotificationChannels, testAllAlerts, updateNotificationConfig } from "#lib/api.js";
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

// Config form state
let telegramBotToken = $state("");
let telegramChatId = $state("");
let discordWebhookUrl = $state("");
let smtpHost = $state("");
let smtpPort = $state("587");
let smtpUser = $state("");
let smtpPass = $state("");
let smtpFrom = $state("");
let saving = $state(false);
let saveResult = $state<{ message: string; success: boolean } | null>(null);

async function loadChannels() {
  try {
    loading = true;
    const result = await getNotificationChannels();
    channels = result.channels;
  } catch (e) {
    saveResult = {
      message: e instanceof Error ? e.message : "Failed to load channels",
      success: false,
    };
  } finally {
    loading = false;
  }
}

$effect(() => {
  loadChannels();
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

async function handleSaveConfig() {
  saving = true;
  saveResult = null;
  try {
    const projectId = currentProject.current;
    if (!projectId) {
      saveResult = { message: "Select a project first", success: false };
      return;
    }
    const saves: Promise<unknown>[] = [];
    if (telegramBotToken || telegramChatId) {
      saves.push(
        updateNotificationConfig("telegram", {
          projectId,
          config: { botToken: telegramBotToken, chatId: telegramChatId },
          enabled: true,
        }),
      );
    }
    if (discordWebhookUrl) {
      saves.push(
        updateNotificationConfig("discord", {
          projectId,
          config: { webhookUrl: discordWebhookUrl },
          enabled: true,
        }),
      );
    }
    if (smtpHost) {
      saves.push(
        updateNotificationConfig("email", {
          projectId,
          config: {
            host: smtpHost,
            port: smtpPort,
            user: smtpUser,
            pass: smtpPass,
            from: smtpFrom,
          },
          enabled: true,
        }),
      );
    }
    if (saves.length === 0) {
      saveResult = { message: "Nothing to save", success: false };
      return;
    }
    await Promise.all(saves);
    saveResult = { message: "Configuration saved", success: true };
    await loadChannels();
  } catch (e) {
    saveResult = {
      message: e instanceof Error ? e.message : "Failed to save configuration",
      success: false,
    };
  } finally {
    saving = false;
  }
}

function isChannelConfigured(type: string): boolean {
  return channels.find((c) => c.type === type)?.configured ?? false;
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

  <!-- Channel Status Overview -->
  <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
    {#each channels as channel (channel.type)}
      <div class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-semibold text-[var(--foreground)]">{channel.name}</h3>
          <span
            class="h-2.5 w-2.5 rounded-full {channel.configured ? 'bg-[var(--success)]' : 'bg-[var(--muted-foreground)]'}"
            title={channel.configured ? "Configured" : "Not configured"}
          ></span>
        </div>
        <p class="mt-1 text-xs text-[var(--muted-foreground)]">{channel.description}</p>
      </div>
    {/each}
  </div>

  <!-- Telegram Configuration -->
  <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
    <div class="mb-3 flex items-center gap-2">
      <span class="text-lg">Telegram</span>
      {#if isChannelConfigured("telegram")}
        <span class="rounded-full bg-[var(--success)]/20 px-2 py-0.5 text-xs text-[var(--success)]">Connected</span>
      {:else}
        <span class="rounded-full bg-[var(--muted-foreground)]/20 px-2 py-0.5 text-xs text-[var(--muted-foreground)]">Not configured</span>
      {/if}
    </div>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div>
        <label for="tg-token" class="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">Bot Token</label>
        <input
          id="tg-token"
          type="password"
          bind:value={telegramBotToken}
          placeholder="123456:ABC-DEF..."
          class="w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm focus:border-[var(--primary)] focus:outline-none"
        />
        <p class="mt-1 text-xs text-[var(--muted-foreground)]">Get from @BotFather</p>
      </div>
      <div>
        <label for="tg-chat" class="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">Chat ID</label>
        <input
          id="tg-chat"
          type="text"
          bind:value={telegramChatId}
          placeholder="-1001234567890"
          class="w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm focus:border-[var(--primary)] focus:outline-none"
        />
        <p class="mt-1 text-xs text-[var(--muted-foreground)]">Use @userinfobot or @getmyid_bot</p>
      </div>
    </div>
  </section>

  <!-- Discord Configuration -->
  <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
    <div class="mb-3 flex items-center gap-2">
      <span class="text-lg">Discord</span>
      {#if isChannelConfigured("discord")}
        <span class="rounded-full bg-[var(--success)]/20 px-2 py-0.5 text-xs text-[var(--success)]">Connected</span>
      {:else}
        <span class="rounded-full bg-[var(--muted-foreground)]/20 px-2 py-0.5 text-xs text-[var(--muted-foreground)]">Not configured</span>
      {/if}
    </div>
    <div>
      <label for="dc-webhook" class="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">Webhook URL</label>
      <input
        id="dc-webhook"
        type="url"
        bind:value={discordWebhookUrl}
        placeholder="https://discord.com/api/webhooks/..."
        class="w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm focus:border-[var(--primary)] focus:outline-none"
      />
      <p class="mt-1 text-xs text-[var(--muted-foreground)]">Server Settings &gt; Integrations &gt; Webhooks</p>
    </div>
  </section>

  <!-- Email (SMTP) Configuration -->
  <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
    <div class="mb-3 flex items-center gap-2">
      <span class="text-lg">Email (SMTP)</span>
      {#if isChannelConfigured("email")}
        <span class="rounded-full bg-[var(--success)]/20 px-2 py-0.5 text-xs text-[var(--success)]">Connected</span>
      {:else}
        <span class="rounded-full bg-[var(--muted-foreground)]/20 px-2 py-0.5 text-xs text-[var(--muted-foreground)]">Not configured</span>
      {/if}
    </div>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <div>
        <label for="smtp-host" class="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">SMTP Host</label>
        <input
          id="smtp-host"
          type="text"
          bind:value={smtpHost}
          placeholder="smtp.gmail.com"
          class="w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm focus:border-[var(--primary)] focus:outline-none"
        />
      </div>
      <div>
        <label for="smtp-port" class="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">Port</label>
        <input
          id="smtp-port"
          type="number"
          bind:value={smtpPort}
          placeholder="587"
          class="w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm focus:border-[var(--primary)] focus:outline-none"
        />
      </div>
      <div>
        <label for="smtp-from" class="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">From Address</label>
        <input
          id="smtp-from"
          type="email"
          bind:value={smtpFrom}
          placeholder="alerts@example.com"
          class="w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm focus:border-[var(--primary)] focus:outline-none"
        />
      </div>
      <div>
        <label for="smtp-user" class="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">Username (optional)</label>
        <input
          id="smtp-user"
          type="text"
          bind:value={smtpUser}
          placeholder="user@example.com"
          class="w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm focus:border-[var(--primary)] focus:outline-none"
        />
      </div>
      <div>
        <label for="smtp-pass" class="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">Password (optional)</label>
        <input
          id="smtp-pass"
          type="password"
          bind:value={smtpPass}
          placeholder="App password"
          class="w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm focus:border-[var(--primary)] focus:outline-none"
        />
      </div>
    </div>
  </section>

  <!-- Action Buttons -->
  <div class="flex items-center gap-3">
    <button type="button"
      onclick={handleSaveConfig}
      disabled={saving}
      class="rounded-md bg-[var(--primary)] px-4 py-2 text-sm font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
    >
      {saving ? "Saving..." : "Save Configuration"}
    </button>
    <button type="button"
      onclick={handleTestAll}
      disabled={testing}
      class="rounded-md border border-[var(--border)] px-4 py-2 text-sm font-medium text-[var(--foreground)] hover:bg-[var(--card)] disabled:opacity-50"
    >
      {testing ? "Sending..." : "Send Test Notification"}
    </button>
  </div>

  <!-- Result Messages -->
  {#if saveResult}
    <div
      class="rounded-md p-3 text-sm {saveResult.success ? 'bg-[var(--success)]/10 text-[var(--success)]' : 'bg-[var(--destructive)]/10 text-[var(--destructive)]'}"
    >
      {saveResult.message}
    </div>
  {/if}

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
