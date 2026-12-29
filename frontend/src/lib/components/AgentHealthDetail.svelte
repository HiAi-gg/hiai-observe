<script lang="ts">
import {
  describeChanges,
  explain,
  groupFindings,
  inspectCommand,
  nameOf,
  plural,
  reasonOf,
  SEVERITIES,
} from "#lib/agent-health.js";
import {
  type AgentHealthEnvironment,
  type AgentHealthScan,
  type AgentHealthScanDetail,
  getAgentHealthScan,
  getAgentHealthScans,
} from "#lib/api.js";
import { timeAgo } from "#lib/utils.js";
import CommandBlock from "./CommandBlock.svelte";

let { environment }: { environment: AgentHealthEnvironment } = $props();

const PAGE = 20;
const PERIODS = [
  [0, "All time"],
  [1, "Last 24 hours"],
  [7, "Last 7 days"],
  [30, "Last 30 days"],
] as const;

let scans = $state<AgentHealthScan[]>([]);
let total = $state(0);
let days = $state(0);
let scan = $state<AgentHealthScanDetail | null>(null);
let selectedId = $state("");
let listError = $state<string | null>(null);
let scanError = $state<string | null>(null);
let loadingList = $state(true);
let client = $state("");
let component = $state("");
let severity = $state("");

const message = (e: unknown) => (e instanceof Error ? e.message : "The request failed");

/** Counts requests, so that a slow answer does not replace a newer one. */
let listRequest = 0;
async function loadScans(offset: number) {
  const current = ++listRequest;
  loadingList = true;
  listError = null;
  try {
    const from = days ? new Date(Date.now() - days * 86_400_000).toISOString() : undefined;
    const result = await getAgentHealthScans(environment.id, { limit: PAGE, offset, from });
    if (current !== listRequest) return;
    scans = offset === 0 ? result.data : [...scans, ...result.data];
    total = result.total;
    if (offset === 0) selectedId = scans[0]?.id ?? "";
  } catch (e) {
    if (current === listRequest) listError = message(e);
  } finally {
    if (current === listRequest) loadingList = false;
  }
}

let scanRequest = 0;
async function loadScan(id: string) {
  const current = ++scanRequest;
  scan = null;
  scanError = null;
  if (!id) return;
  try {
    const result = await getAgentHealthScan(id);
    if (current === scanRequest) scan = result;
  } catch (e) {
    if (current === scanRequest) scanError = message(e);
  }
}

$effect(() => {
  void days;
  void loadScans(0);
});
$effect(() => {
  void loadScan(selectedId);
});

const all = $derived(scan ? [...scan.findings, ...scan.resolvedFindings] : []);
const clients = $derived([...new Set(all.map((f) => f.client))].sort());
const components = $derived([...new Set(all.map((f) => f.component))].sort());
const matches = (f: { client: string; component: string; severity: string }) =>
  (!client || f.client === client) &&
  (!component || f.component === component) &&
  (!severity || f.severity === severity);
const groups = $derived(groupFindings((scan?.findings ?? []).filter(matches)));
const fixed = $derived(groupFindings((scan?.resolvedFindings ?? []).filter(matches)));
const gaps = $derived(
  (scan?.coverage ?? []).filter((c) => c.result !== "checked" && c.result !== "absent"),
);

const BADGE: Record<string, string> = {
  critical: "bg-destructive text-destructive-foreground",
  error: "bg-destructive/10 text-destructive",
  warning: "bg-warning/10 text-warning",
  info: "bg-muted text-muted-foreground",
};
const SELECT =
  "min-h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm sm:w-auto";
</script>

{#snippet failure(text: string, retry: () => void)}
  <div role="alert" class="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--destructive)]/50 px-4 py-2 text-sm text-[var(--destructive)]">
    <span class="min-w-0 flex-1">{text}</span>
    <button type="button" onclick={retry} class="min-h-11 rounded-md border border-[var(--destructive)]/50 px-4 text-sm">Retry</button>
  </div>
{/snippet}

{#snippet findingList(items: ReturnType<typeof groupFindings>)}
  <ul class="divide-y divide-[var(--border)]">
    {#each items as item (`${item.code}${item.severity}${item.client}${item.component}${item.change}`)}
      {const text = $derived(explain(item.code))}
      <li class="space-y-1 py-3">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="rounded-full px-2 py-0.5 font-semibold {BADGE[item.severity]}">{item.severity}</span>
          <span class="font-mono font-semibold">{item.code}</span>
          <span class="text-[var(--muted-foreground)]">{nameOf(item.client)} · {nameOf(item.component)}</span>
          {#if item.count > 1}<span class="text-[var(--muted-foreground)]">× {item.count}</span>{/if}
          {#if item.change}
            <span class="rounded-full border border-[var(--primary)]/40 px-2 py-0.5 font-medium text-[var(--primary)]">{item.change === "new" ? "new" : "came back"}</span>
          {/if}
        </div>
        <p class="text-sm text-[var(--foreground)]">{text.explanation}</p>
        <p class="text-sm text-[var(--muted-foreground)]">{text.action}</p>
      </li>
    {/each}
  </ul>
{/snippet}

<section aria-labelledby="environment-heading" class="space-y-4">
  <div class="flex flex-wrap items-end justify-between gap-3">
    <h2 id="environment-heading" class="text-lg font-semibold break-all">{environment.name}</h2>
    <label class="flex w-full items-center gap-2 text-sm text-[var(--muted-foreground)] sm:w-auto">
      Period
      <select bind:value={days} class={SELECT}>
        {#each PERIODS as [value, label] (value)}<option {value}>{label}</option>{/each}
      </select>
    </label>
  </div>

  <div class="grid gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
    <div class="space-y-2">
      <h3 class="text-sm font-semibold">History</h3>
      {#if listError}
        {@render failure(listError, () => loadScans(0))}
      {:else if loadingList && scans.length === 0}
        <div class="space-y-2" aria-busy="true" aria-label="Loading history">
          {#each [1, 2, 3] as row (row)}<div class="h-14 animate-pulse rounded-lg bg-[var(--muted)]"></div>{/each}
        </div>
      {:else if scans.length === 0}
        <p class="rounded-lg border border-dashed border-[var(--border)] p-4 text-sm text-[var(--muted-foreground)]">No stored checks in this period.</p>
      {:else}
        <ul class="max-h-96 space-y-2 overflow-y-auto lg:max-h-[40rem]">
          {#each scans as item (item.id)}
            <li>
              <button type="button"
                onclick={() => { selectedId = item.id; }}
                aria-pressed={item.id === selectedId}
                class="min-h-11 w-full rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:bg-[var(--accent)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)] {item.id === selectedId ? 'border-[var(--primary)] bg-[color-mix(in_oklch,var(--primary)_7%,transparent)]' : 'border-[var(--border)] bg-[var(--card)]'}"
              >
                <span class="flex flex-wrap justify-between gap-x-2">
                  <span class="font-medium">{new Date(item.scannedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</span>
                  {#if !item.complete}<span class="text-xs text-warning">Incomplete</span>{/if}
                </span>
                <span class="block text-xs text-[var(--muted-foreground)]">
                  {plural(item.critical + item.errors, "error")}, {plural(item.warnings, "warning")} · {describeChanges(item)}
                </span>
              </button>
            </li>
          {/each}
        </ul>
        {#if scans.length < total}
          <button type="button" disabled={loadingList} onclick={() => loadScans(scans.length)} class="min-h-11 w-full rounded-lg border border-[var(--border)] text-sm hover:bg-[var(--accent)] disabled:opacity-50">
            Show more ({total - scans.length})
          </button>
        {/if}
      {/if}
    </div>

    <div class="min-w-0 space-y-4 rounded-xl border border-[var(--border)] bg-[var(--card)] p-4">
      {#if scanError}
        {@render failure(scanError, () => loadScan(selectedId))}
      {:else if scan}
        <div class="space-y-1 text-sm">
          <p>
            <span class="font-semibold {scan.complete ? 'text-success' : 'text-warning'}">{scan.complete ? "Complete check" : "Incomplete check"}</span>
            · {plural(scan.checked, "source")} · {timeAgo(scan.scannedAt)} · doctor {scan.scannerVersion}
          </p>
          <p class="text-[var(--muted-foreground)]">
            {describeChanges(scan)}{scan.changes.comparedTo ? ` since ${new Date(scan.changes.comparedTo.scannedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}` : ""}.
            {#if scan.changes.unverified}
              {scan.changes.unverified} known {scan.changes.unverified === 1 ? "problem was" : "problems were"} not seen, but an incomplete check does not close problems.
            {/if}
          </p>
          <p class="text-xs text-[var(--muted-foreground)]">Checked folders: <span class="font-mono">{scan.scopeId.slice(0, 14)}</span>. Checks are compared only when folders and areas are the same.</p>
        </div>

        {#if gaps.length > 0}
          <details class="rounded-lg border border-[var(--border)] text-sm" open={!scan.complete}>
            <summary class="flex min-h-11 cursor-pointer items-center px-3 font-medium">Not checked in full</summary>
            <ul class="space-y-1 px-3 pb-3 text-[var(--muted-foreground)]">
              {#each gaps as gap, i (i)}
                <li>{gap.client ? `${nameOf(gap.client)}: ` : ""}{nameOf(gap.component)}{gap.count > 1 ? ` × ${gap.count}` : ""}, {gap.result}{gap.reason ? ` (${reasonOf(gap.reason)})` : ""}</li>
              {/each}
            </ul>
          </details>
        {/if}

        {#if all.length > 0}
          <div class="flex flex-wrap gap-2">
            <select bind:value={client} aria-label="Client" class={SELECT}>
              <option value="">All clients</option>
              {#each clients as id (id)}<option value={id}>{nameOf(id)}</option>{/each}
            </select>
            <select bind:value={component} aria-label="Type" class={SELECT}>
              <option value="">All types</option>
              {#each components as id (id)}<option value={id}>{nameOf(id)}</option>{/each}
            </select>
            <select bind:value={severity} aria-label="Level" class={SELECT}>
              <option value="">All levels</option>
              {#each SEVERITIES as id (id)}<option value={id}>{id}</option>{/each}
            </select>
          </div>
        {/if}

        {#if scan.findings.length === 0}
          <p class="text-sm text-[var(--muted-foreground)]">
            {scan.checked === 0 ? "There was nothing to check. This does not prove that no client is installed." : "No problems in the checked sources."}
          </p>
        {:else if groups.length === 0}
          <p class="text-sm text-[var(--muted-foreground)]">No open problem matches the filters.</p>
        {:else}
          {@render findingList(groups)}
        {/if}

        {#if fixed.length > 0}
          <h3 class="text-sm font-semibold text-success">Fixed since the previous check</h3>
          {@render findingList(fixed)}
        {/if}

        {#if groups.length > 0}
          <div class="space-y-2">
            <p class="text-sm text-[var(--muted-foreground)]">
              Observe does not receive names or files. To see them, run this on the machine, with the same <code>--root</code> if you use one:
            </p>
            <CommandBlock command={inspectCommand(groups.map((g) => g.component))} label="Copy the command that shows details" />
          </div>
        {/if}
      {:else if selectedId || loadingList}
        <div class="space-y-3" aria-busy="true" aria-label="Loading the check">
          {#each [1, 2, 3] as row (row)}<div class="h-12 animate-pulse rounded-lg bg-[var(--muted)]"></div>{/each}
        </div>
      {:else}
        <p class="text-sm text-[var(--muted-foreground)]">Select a check to see its problems.</p>
      {/if}
    </div>
  </div>
</section>
