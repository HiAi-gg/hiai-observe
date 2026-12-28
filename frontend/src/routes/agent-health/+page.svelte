<script lang="ts">
import { connectCommand, describeChanges, isOld, plural } from "#lib/agent-health.js";
import {
  type AgentHealthEnvironment,
  type AlertRule,
  getAgentHealthEnvironments,
  getAlerts,
  getProjects,
  type Project,
  setAlertActive,
} from "#lib/api.js";
import AgentHealthDetail from "#lib/components/AgentHealthDetail.svelte";
import CommandBlock from "#lib/components/CommandBlock.svelte";
import { currentProject, showToast } from "#lib/stores.svelte.js";
import { timeAgo } from "#lib/utils.js";
import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import { page } from "$app/state";

let environments = $state<AgentHealthEnvironment[]>([]);
let projects = $state<Project[]>([]);
let rules = $state<AlertRule[]>([]);
let loading = $state(true);
let error = $state<string | null>(null);
let savingRule = $state(false);

const selectedId = $derived(page.url.searchParams.get("environment") ?? "");
const selected = $derived(
  environments.find(({ id }) => id === selectedId) ??
    (environments.length === 1 ? environments[0] : undefined),
);
/** Inside another app, this page's address is not the address of the Observe server. */
const command = connectCommand(
  resolve("/") === "/" ? window.location.origin : "https://<your Observe server>",
);
const projectName = (id: string) => projects.find((project) => project.id === id)?.name ?? "";

let request = 0;
async function load() {
  const current = ++request;
  loading = true;
  error = null;
  try {
    const [result, alertResult, projectResult] = await Promise.all([
      getAgentHealthEnvironments(),
      getAlerts().catch(() => ({ alerts: [] })),
      getProjects().catch(() => ({ projects: [] })),
    ]);
    if (current !== request) return;
    environments = result.data;
    rules = alertResult.alerts.filter(({ condition }) => condition?.type === "agent_health");
    projects = projectResult.projects ?? [];
  } catch (e) {
    if (current === request) error = e instanceof Error ? e.message : "Failed to load Agent Health";
  } finally {
    if (current === request) loading = false;
  }
}

$effect(() => {
  void currentProject.current;
  void load();
});

async function toggleRule(rule: AlertRule) {
  savingRule = true;
  try {
    const { isActive } = await setAlertActive(rule.id, !rule.isActive);
    rules = rules.map((item) => (item.id === rule.id ? { ...item, isActive } : item));
    showToast(isActive ? "Notifications are on" : "Notifications are off", "success");
  } catch (e) {
    showToast(e instanceof Error ? e.message : "The rule was not changed", "error");
  } finally {
    savingRule = false;
  }
}

async function select(id: string) {
  await goto(`${resolve("/agent-health")}?environment=${id}`, { reset: false });
  // On a phone, the history is below the list and out of sight.
  if (window.matchMedia("(max-width: 767px)").matches) {
    document.getElementById("environment-heading")?.scrollIntoView();
  }
}
</script>

<svelte:head><title>Agent Health | HiAi Observe</title></svelte:head>

{#snippet problems({ latest, open }: AgentHealthEnvironment)}
  {const counts = $derived(open ?? latest)}
  {#if counts}
    {const errors = $derived(counts.critical + counts.errors)}
    <span class="font-semibold {errors > 0 ? 'text-destructive' : latest?.complete ? 'text-success' : ''}">{plural(errors, "error")}</span>{#if counts.critical > 0}<span class="text-destructive">{` (${counts.critical} critical)`}</span>{/if}<span class="text-[var(--muted-foreground)]">, {plural(counts.warnings, "warning")}</span>
  {:else}
    <span class="text-[var(--muted-foreground)]">-</span>
  {/if}
{/snippet}

{#snippet age({ latest }: AgentHealthEnvironment)}
  {#if latest}
    <span title={new Date(latest.scannedAt).toLocaleString("en-GB")}>{timeAgo(latest.scannedAt)}</span>
    {#if isOld(latest.scannedAt)}
      <span class="ml-1 rounded-full bg-warning/10 px-2 py-0.5 text-xs font-medium text-warning">Old data</span>
    {/if}
  {:else}
    <span class="text-[var(--muted-foreground)]">No stored checks</span>
  {/if}
{/snippet}

{#snippet completeness({ latest }: AgentHealthEnvironment)}
  {#if latest}
    <span class="rounded-full px-2 py-0.5 text-xs font-medium {latest.complete ? 'bg-success/10 text-success' : 'bg-warning/10 text-warning'}">{latest.complete ? "Complete" : "Incomplete"}</span>
  {:else}-{/if}
{/snippet}

<div class="mx-auto max-w-[1400px] space-y-6 md:p-6">
  <div>
    <h1 class="text-2xl font-bold text-[var(--foreground)]">Agent Health</h1>
    <p class="mt-1 max-w-3xl text-sm text-[var(--muted-foreground)]">
      Broken Skills, MCP settings and plugins of Codex and Claude Code on your machines.
    </p>
  </div>

  <section aria-labelledby="connect-heading" class="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--card)] p-4">
    <h2 id="connect-heading" class="text-sm font-semibold">Connect a machine</h2>
    <CommandBlock {command} label="Copy the connect command" />
    <p class="text-xs text-[var(--muted-foreground)]">
      Sends codes, counts and keyed hashes. File contents, names, paths, URLs and variables stay on the machine. For regular checks, run it from your own scheduler as the same user and in the same folder.
    </p>
  </section>

  {#if error}
    <div role="alert" class="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--destructive)]/50 bg-[color-mix(in_oklch,var(--destructive)_12%,transparent)] px-4 py-2 text-sm text-[var(--destructive)]">
      <span class="min-w-0 flex-1">{error}</span>
      <button type="button" onclick={load} class="min-h-11 rounded-md border border-[var(--destructive)]/50 px-4 text-sm">Retry</button>
    </div>
  {:else if loading && environments.length === 0}
    <div class="space-y-2" aria-busy="true" aria-label="Loading environments">
      {#each [1, 2, 3] as row (row)}<div class="h-14 animate-pulse rounded-lg bg-[var(--card)]"></div>{/each}
    </div>
  {:else if environments.length === 0}
    <div class="rounded-xl border border-dashed border-[var(--border)] bg-[var(--card)] px-4 py-16 text-center">
      <p class="text-sm font-medium">No environments yet</p>
      <p class="mt-1 text-sm text-[var(--muted-foreground)]">Run the command above on a machine with Codex or Claude Code.</p>
    </div>
  {:else}
    <section aria-label="Environments">
      <table class="hidden w-full overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)] text-left text-sm md:table">
        <thead class="border-b border-[var(--border)] text-xs text-[var(--muted-foreground)]">
          <tr>
            {#each ["Environment", "Last check", "Coverage", "Open problems", "Changes"] as heading (heading)}
              <th scope="col" class="px-4 py-3 font-medium">{heading}</th>
            {/each}
          </tr>
        </thead>
        <tbody class="divide-y divide-[var(--border)]">
          {#each environments as environment (environment.id)}
            <tr class={environment.id === selected?.id ? "bg-[color-mix(in_oklch,var(--primary)_7%,transparent)]" : ""}>
              <td class="px-4 py-1">
                <button type="button" aria-pressed={environment.id === selected?.id} onclick={() => select(environment.id)} class="min-h-11 text-left font-medium break-all text-[var(--primary)] hover:underline focus-visible:ring-2 focus-visible:ring-[var(--ring)]">{environment.name}</button>
                {#if !currentProject.current && projects.length > 1}<span class="ml-2 text-xs text-[var(--muted-foreground)]">{projectName(environment.projectId)}</span>{/if}
              </td>
              <td class="px-4 py-2">{@render age(environment)}</td>
              <td class="px-4 py-2">{@render completeness(environment)}</td>
              <td class="px-4 py-2">{@render problems(environment)}</td>
              <td class="px-4 py-2 text-[var(--muted-foreground)]">{environment.latest ? describeChanges(environment.latest) : "-"}</td>
            </tr>
          {/each}
        </tbody>
      </table>
      <ul class="space-y-2 md:hidden">
        {#each environments as environment (environment.id)}
          <li>
            <button type="button" aria-pressed={environment.id === selected?.id} onclick={() => select(environment.id)} class="w-full space-y-1 rounded-xl border p-3 text-left text-sm focus-visible:ring-2 focus-visible:ring-[var(--ring)] {environment.id === selected?.id ? 'border-[var(--primary)]' : 'border-[var(--border)]'} bg-[var(--card)]">
              <span class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-medium break-all">{environment.name}</span>
                {@render completeness(environment)}
              </span>
              <span class="block">{@render problems(environment)}</span>
              <span class="block text-xs text-[var(--muted-foreground)]">{@render age(environment)}{environment.latest ? ` · ${describeChanges(environment.latest)}` : ""}</span>
            </button>
          </li>
        {/each}
      </ul>
      <p class="mt-2 text-xs text-[var(--muted-foreground)]">Old data means that no new check arrived for a week. It does not mean that an MCP server is down.</p>
    </section>

    {#each rules.length === 1 ? rules : [] as rule (rule.id)}
      <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 text-sm">
        <div class="min-w-0 flex-1 basis-60">
          <p class="font-medium">Notify about new errors</p>
          <p class="text-xs text-[var(--muted-foreground)]">
            Each new or returned error once, except those of the first check.
            {#if rule.channels.length === 0}Uses the channels from <a href={resolve("/settings/notifications")} class="underline">Notifications</a>.{/if}
          </p>
        </div>
        <button type="button" role="switch" aria-checked={rule.isActive} aria-label="Notify about new errors" disabled={savingRule} onclick={() => toggleRule(rule)} class="flex min-h-11 min-w-11 items-center gap-2 rounded-md px-2 focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50">
          <span class="flex h-6 w-11 items-center rounded-full border border-[var(--border)] p-0.5 transition-colors {rule.isActive ? 'justify-end bg-[var(--primary)]' : 'bg-[var(--muted)]'}"><span class="h-4 w-4 rounded-full {rule.isActive ? 'bg-[var(--primary-foreground)]' : 'bg-[var(--muted-foreground)]'}"></span></span>
          {rule.isActive ? "On" : "Off"}
        </button>
      </div>
    {/each}

    {#if selected}
      {#key selected.id}<AgentHealthDetail environment={selected} />{/key}
    {:else}
      <p class="text-sm text-[var(--muted-foreground)]">Select an environment to see its history and problems.</p>
    {/if}
  {/if}
</div>
