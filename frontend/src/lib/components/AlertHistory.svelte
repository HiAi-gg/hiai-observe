<script lang="ts">
import { describeEntry } from "#lib/alert-history.js";
import { type AlertHistoryEntry, type AlertRule, getAlertHistory, getAlerts } from "#lib/api.js";
import { resolve } from "$app/paths";

let { projectId, compact = false }: { projectId: string; compact?: boolean } = $props();

let entries = $state<AlertHistoryEntry[]>([]);
let rules = $state<AlertRule[]>([]);
let loading = $state(true);
let error = $state("");
let alertId = $state("");
let hours = $state(0);
let offset = $state(0);
let total = $state(0);
let request = 0;
const limit = 50;
const ranges = [
  [0, "All"],
  [1, "1h"],
  [6, "6h"],
  [24, "24h"],
  [168, "7d"],
  [720, "30d"],
] as const;
const lastSuccess = $derived(entries.find((entry) => describeEntry(entry).hasSuccess));
const activeRules = $derived(rules.filter((rule) => rule.isActive).length);

async function load(silent = false) {
  const version = ++request;
  if (!silent) loading = true;
  try {
    const [history, alerts] = await Promise.all([
      getAlertHistory({
        projectId,
        alertId,
        offset,
        limit,
        from: hours ? new Date(Date.now() - hours * 3600000).toISOString() : undefined,
      }),
      getAlerts(projectId),
    ]);
    if (version !== request) return;
    entries = history.items ?? [];
    total = history.total;
    rules = alerts.alerts;
    error = "";
  } catch (e) {
    if (version === request) error = e instanceof Error ? e.message : "Could not load history";
  } finally {
    if (version === request) loading = false;
  }
}

$effect(() => {
  void load();
  const interval = setInterval(() => {
    if (!document.hidden) void load(true);
  }, 30_000);
  return () => {
    ++request;
    clearInterval(interval);
  };
});
</script>

<section class="min-w-0 space-y-3" aria-label="Alert history">
  <div class="flex flex-wrap items-center justify-between gap-2">
    {#if compact}
      <h2 class="text-lg font-semibold">Recent alerts</h2>
      <a class="text-sm text-[var(--primary)] hover:underline" href={resolve("/settings/alert-history")}>View history →</a>
    {:else}
      <h1 class="text-2xl font-bold">Alert History</h1>
      <a class="text-sm text-[var(--primary)] hover:underline" href={resolve("/alerts")}>Notification channels</a>
    {/if}
  </div>

  {#if !compact}
    <div class="flex flex-wrap items-center gap-3">
      <select aria-label="Alert rule" bind:value={alertId} onchange={() => { offset = 0; }}
        class="max-w-full rounded-md border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-sm">
        <option value="">All rules</option>
        {#each rules as rule (rule.id)}
          <option value={rule.id}>{rule.name}</option>
        {/each}
      </select>
      <div class="flex flex-wrap gap-1 rounded-md border border-[var(--border)] p-0.5">
        {#each ranges as [value, label] (value)}
          <button type="button" aria-pressed={hours === value}
            onclick={() => { hours = value; offset = 0; }}
            class="rounded px-2.5 py-1.5 text-xs font-medium {hours === value ? 'bg-[var(--primary)] text-[var(--primary-foreground)]' : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)]'}"
          >{label}</button>
        {/each}
      </div>
    </div>
  {/if}

  {#if error}
    <p role="alert" class="text-sm text-[var(--destructive)]">{error}
      <button type="button" class="underline" onclick={() => void load()}>Retry</button>
    </p>
  {:else if loading}
    <p role="status" class="text-sm text-[var(--muted-foreground)]">Loading alert history…</p>
  {:else}
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[var(--muted-foreground)]">
      <span>{activeRules ? `${activeRules} active ${activeRules === 1 ? "rule" : "rules"}` : "No active rules"}</span>
      <a href="{resolve('/settings')}#alert-rules" class="text-[var(--primary)] hover:underline">
        {activeRules ? "Manage rules" : "Create a rule"}
      </a>
      {#if entries.length}
        <span class="text-xs">
          {#if lastSuccess}
            Latest successful delivery in these {entries.length} events &middot; {new Date(lastSuccess.triggeredAt).toLocaleString()}
          {:else}
            {entries.every(entry => describeEntry(entry).outcome === "journal") ? "Saved to internal history" : "No successful external delivery in this view"}
          {/if}
        </span>
      {/if}
    </div>
    {#if !entries.length}
      <p class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 text-sm text-[var(--muted-foreground)]">
        {#if alertId || hours}No events match these filters.
        {:else}No events yet. Every rule records its alerts here, even without external channels.{/if}
      </p>
    {:else}
      <div class="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--card)]">
        {#each entries.slice(0, compact ? 5 : limit) as entry (entry.id)}
          {const detail = $derived(describeEntry(entry))}
          <details class="p-3 text-sm">
            <summary class="cursor-pointer break-words">
              <strong class="mr-2">{detail.name ?? rules.find((r) => r.id === entry.alertId)?.name ?? "Alert"}</strong>
              <span class={detail.status === "Recovered" ? "text-[var(--success)]" : detail.status === "Test" ? "" : "text-[var(--destructive)]"}>{detail.status}</span>
              <span class="ml-1 text-xs {detail.failed ? 'text-[var(--destructive)]' : 'text-[var(--muted-foreground)]'}">{detail.delivery}</span>
              <time class="mt-1 block text-xs text-[var(--muted-foreground)]" datetime={entry.triggeredAt}>{new Date(entry.triggeredAt).toLocaleString()}</time>
            </summary>
            {#if detail.message}<p class="mt-2 break-words">{detail.message}</p>{/if}
            <ul class="mt-1 flex flex-wrap gap-3 text-xs">
              {#each detail.channels as channel, i (i)}
                <li class={channel.ok ? "text-[var(--success)]" : "text-[var(--destructive)]"}>
                  {channel.type} &middot; {channel.ok ? "Delivered" : "Failed"}
                </li>
              {/each}
            </ul>
          </details>
        {/each}
      </div>
    {/if}

    {#if !compact && (offset || total > limit)}
      <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span>Page {Math.floor(offset / limit) + 1} of {Math.ceil(total / limit)} &middot; {total} events</span>
        <div class="flex gap-2">
          <button type="button" class="rounded border border-[var(--border)] px-3 py-2 disabled:opacity-40"
            disabled={!offset} onclick={() => { offset = Math.max(0, offset - limit); }}>Previous</button>
          <button type="button" class="rounded border border-[var(--border)] px-3 py-2 disabled:opacity-40"
            disabled={offset + limit >= total} onclick={() => { offset += limit; }}>Next</button>
        </div>
      </div>
    {/if}
  {/if}
</section>
