<script lang="ts">
import { getTokenUsage, type TokenUsage } from "#lib/api.js";
import PieChart from "#lib/components/PieChart.svelte";

let loading = $state(true);
let error = $state<string | null>(null);
let modelData = $state<TokenUsage[]>([]);
let timeRange = $state("7d");

const CHART_COLORS = [
  "#3b82f6",
  "#22c55e",
  "#eab308",
  "#ef4444",
  "#8b5cf6",
  "#06b6d4",
  "#f97316",
  "#ec4899",
];

function getTimeFrom(): string {
  const now = Date.now();
  const ranges: Record<string, number> = { "24h": 86400000, "7d": 604800000, "30d": 2592000000 };
  return new Date(now - (ranges[timeRange] || 604800000)).toISOString();
}

async function load(silent = false) {
  try {
    if (!silent) loading = true;
    error = null;
    const usage = await getTokenUsage("model", getTimeFrom());
    modelData = usage.sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd);
  } catch (e) {
    error = e instanceof Error ? e.message : "Failed to load";
  } finally {
    loading = false;
  }
}

$effect(() => {
  timeRange;
  load();
});

$effect(() => {
  const interval = setInterval(() => load(true), 15_000);
  return () => clearInterval(interval);
});

const totalCost = $derived(modelData.reduce((sum, m) => sum + m.estimatedCostUsd, 0));
const totalTokens = $derived(modelData.reduce((sum, m) => sum + m.totalTokens, 0));

const chartData = $derived(
  modelData.map((m, i) => ({
    label: m.groupKey,
    value: m.estimatedCostUsd || m.totalTokens,
    color: CHART_COLORS[i % CHART_COLORS.length],
  })),
);
</script>

<svelte:head><title>Model Cost Breakdown | HiAi Observe</title></svelte:head>

<div class="space-y-6">
  <div class="flex items-end justify-between">
    <div>
      <h1 class="text-2xl font-bold text-[var(--foreground)]">Model Cost Breakdown</h1>
      <p class="mt-1 text-sm text-[var(--muted-foreground)]">Token usage and estimated cost by model, at public list prices</p>
    </div>
    <div class="flex gap-1">
      {#each ["24h", "7d", "30d"] as range (range)}
        <button type="button"
          onclick={() => timeRange = range}
          class="rounded-md px-3 py-1.5 text-xs font-medium transition-colors {timeRange === range ? 'bg-[var(--primary)] text-[var(--primary-foreground)]' : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)]'}"
        >{range}</button>
      {/each}
    </div>
  </div>

  {#if error}
    <div class="flex items-center gap-3 rounded-lg border border-[var(--destructive)]/50 bg-[color-mix(in_oklch,var(--destructive)_12%,transparent)] px-4 py-3 text-sm text-[var(--destructive)]">
      <span class="flex-1">{error}</span>
      <button type="button" onclick={() => load()} class="rounded border border-[var(--destructive)]/50 px-2.5 py-1 text-xs hover:bg-[color-mix(in_oklch,var(--destructive)_12%,transparent)]">Retry</button>
    </div>
  {/if}

  <!-- Summary cards -->
  <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
    <div class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
      <p class="text-sm text-[var(--muted-foreground)]">Total Estimated Cost</p>
      <p class="mt-1 text-2xl font-bold text-[var(--foreground)]">${totalCost.toFixed(4)}</p>
    </div>
    <div class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
      <p class="text-sm text-[var(--muted-foreground)]">Total Tokens</p>
      <p class="mt-1 text-2xl font-bold text-[var(--foreground)]">{totalTokens.toLocaleString()}</p>
    </div>
    <div class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
      <p class="text-sm text-[var(--muted-foreground)]">Models Used</p>
      <p class="mt-1 text-2xl font-bold text-[var(--foreground)]">{modelData.length}</p>
    </div>
  </div>

  {#if loading}
    <div class="h-48 animate-pulse rounded-lg bg-[var(--card)]"></div>
  {:else if modelData.length === 0}
    <div class="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] py-20">
      <p class="text-sm text-[var(--muted-foreground)]">No model data for this time range</p>
    </div>
  {:else}
    <!-- Pie chart -->
    <div class="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5">
      <PieChart data={chartData} title="Cost Distribution by Model" />
    </div>

    <!-- Table -->
    <div class="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--card)]">
      <table class="w-full text-left text-sm">
        <thead class="border-b border-[var(--border)] bg-[var(--accent)]/50">
          <tr>
            <th class="px-4 py-3 text-xs font-medium uppercase tracking-wider text-[var(--muted-foreground)]">Model</th>
            <th class="px-4 py-3 text-right text-xs font-medium uppercase tracking-wider text-[var(--muted-foreground)]">Prompt Tokens</th>
            <th class="px-4 py-3 text-right text-xs font-medium uppercase tracking-wider text-[var(--muted-foreground)]">Completion Tokens</th>
            <th class="px-4 py-3 text-right text-xs font-medium uppercase tracking-wider text-[var(--muted-foreground)]">Total</th>
            <th class="px-4 py-3 text-right text-xs font-medium uppercase tracking-wider text-[var(--muted-foreground)]">Est. Cost</th>
            <th class="px-4 py-3 text-right text-xs font-medium uppercase tracking-wider text-[var(--muted-foreground)]">Calls</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-[var(--border)]">
          {#each modelData as model (model.groupKey)}
            <tr class="transition-colors hover:bg-[var(--primary)]/5">
              <td class="px-4 py-3.5 font-medium text-[var(--foreground)]">{model.groupKey}</td>
              <td class="px-4 py-3.5 text-right tabular-nums text-[var(--muted-foreground)]">{model.promptTokens.toLocaleString()}</td>
              <td class="px-4 py-3.5 text-right tabular-nums text-[var(--muted-foreground)]">{model.completionTokens.toLocaleString()}</td>
              <td class="px-4 py-3.5 text-right tabular-nums text-[var(--foreground)]">{model.totalTokens.toLocaleString()}</td>
              <td class="px-4 py-3.5 text-right font-mono text-xs text-[var(--foreground)]">${model.estimatedCostUsd.toFixed(4)}</td>
              <td class="px-4 py-3.5 text-right tabular-nums text-[var(--muted-foreground)]">{model.requestCount}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>
