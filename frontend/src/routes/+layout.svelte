<script lang="ts">
import "../app.css";
import { Sonner } from "@hiai-gg/hiai-ui/components/ui/sonner/index";
import { Sheet } from "@hiai-gg/hiai-ui/mobile";
import { ThemeModeToggle } from "@hiai-gg/hiai-ui/theme";
import { type AuthMode, getAuthMode, getProjects, type Project, signOut } from "#lib/api.js";
import { apiKey, currentProject, darkMode, sidebarOpen } from "#lib/stores.svelte.js";
import { applyColorMode } from "#lib/theme.js";
import { afterNavigate, goto } from "$app/navigation";
import { resolve } from "$app/paths";
import { page } from "$app/state";

let { children } = $props();

let projects = $state<Project[]>([]);
let projectDropdownOpen = $state(false);
let mobileNavOpen = $state(false);
let authMode = $state<AuthMode | null>(null);

const isPublicRoute = $derived(
  page.url.pathname.startsWith(resolve("/login")) ||
    page.url.pathname.startsWith(resolve("/status")),
);
const canSignOut = $derived(authMode?.mode === "better-auth" && authMode.authenticated);
const showApiKeyBanner = $derived(authMode?.mode === "api-key" && !apiKey.current);

afterNavigate(() => {
  mobileNavOpen = false;
  projectDropdownOpen = false;
});

const currentProjectName = $derived(
  projects.find((p) => p.id === currentProject.current)?.name ?? "All Projects",
);

// Re-read after leaving /login, so the menu and banner follow the new session.
$effect(() => {
  if (isPublicRoute) return;
  getAuthMode()
    .then((mode) => {
      authMode = mode;
    })
    .catch(() => {});
});

$effect(() => {
  if (isPublicRoute) return;
  void apiKey.current;
  getProjects()
    .then((res) => {
      projects = res.projects ?? [];
    })
    .catch(() => {});
});

async function handleSignOut() {
  await signOut().catch(() => {});
  authMode = null;
  await goto(resolve("/login"));
}

function selectProject(id: string) {
  currentProject.current = id;
  projectDropdownOpen = false;
}

const navItems = [
  {
    href: resolve("/"),
    label: "Dashboard",
    key: "d",
    icon: "M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6",
  },
  {
    href: resolve("/issues"),
    label: "Issues",
    key: "i",
    icon: "M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4.5c-.77-.833-2.694-.833-3.464 0L3.34 16.5c-.77.833.192 2.5 1.732 2.5z",
  },
  {
    href: resolve("/incidents"),
    label: "Incidents",
    key: "n",
    icon: "M18.364 5.636a9 9 0 11-12.728 0M12 8v4m0 4h.01",
  },
  {
    href: resolve("/alerts"),
    label: "Alerts",
    key: "a",
    icon: "M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9",
  },
  {
    href: resolve("/releases"),
    label: "Releases",
    key: "r",
    icon: "M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A2 2 0 013 12V7a4 4 0 014-4z",
  },
  {
    href: resolve("/fingerprints"),
    label: "Fingerprints",
    key: "p",
    icon: "M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A13.916 13.916 0 008 11a4 4 0 118 0c0 1.017-.07 2.019-.203 3m-2.118 6.844A21.88 21.88 0 0015.171 17m3.839 1.132c.645-2.266.99-4.659.99-7.132A8 8 0 008 4.07M3 15.364c.64-1.319 1-2.8 1-4.364 0-1.457.39-2.823 1.07-4",
  },
  {
    href: resolve("/search"),
    label: "Search",
    key: "q",
    icon: "M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z",
  },
  {
    href: resolve("/uptime"),
    label: "Uptime",
    key: "u",
    icon: "M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z",
  },
  {
    href: resolve("/infrastructure"),
    label: "Infrastructure",
    key: "f",
    icon: "M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10",
  },
  {
    href: resolve("/agent-health"),
    label: "Agent Health",
    key: "h",
    icon: "M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4",
  },
  {
    href: resolve("/logs"),
    label: "Logs",
    key: "l",
    icon: "M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z",
  },
  {
    href: resolve("/traces"),
    label: "Traces",
    key: "t",
    icon: "M13 10V3L4 14h7v7l9-11h-7z",
    children: [
      { href: resolve("/traces/agents"), label: "Agents" },
      { href: resolve("/traces/models"), label: "Models" },
      { href: resolve("/traces/workflows"), label: "Workflows" },
    ],
  },
  {
    href: resolve("/settings"),
    label: "Settings",
    key: "s",
    icon: "M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z",
    children: [
      { href: resolve("/settings/notifications"), label: "Notifications" },
      { href: resolve("/settings/alert-history"), label: "Alert History" },
      { href: resolve("/settings/retention"), label: "Retention" },
      { href: resolve("/settings/team"), label: "Team" },
    ],
  },
];

function toggleSidebar() {
  sidebarOpen.current = !sidebarOpen.current;
}

// Keyboard navigation: g+<key> to navigate
let gPending = $state(false);
let gTimer = $state<ReturnType<typeof setTimeout> | null>(null);

function handleKeydown(e: KeyboardEvent) {
  // Ignore when typing in inputs
  const target = e.target as HTMLElement;
  if (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  ) {
    // But allow Escape to close dropdowns
    if (e.key === "Escape") {
      projectDropdownOpen = false;
    }
    return;
  }

  if (e.key === "Escape") {
    projectDropdownOpen = false;
    return;
  }

  if (e.key === "/") {
    e.preventDefault();
    const searchInput = document.querySelector<HTMLInputElement>('input[placeholder*="Search"]');
    if (searchInput) searchInput.focus();
    return;
  }

  if (gPending) {
    gPending = false;
    if (gTimer) {
      clearTimeout(gTimer);
      gTimer = null;
    }

    const navItem = navItems.find((item) => "key" in item && item.key === e.key);
    if (navItem) {
      goto(navItem.href);
    }
    return;
  }

  if (e.key === "g") {
    gPending = true;
    gTimer = setTimeout(() => {
      gPending = false;
    }, 1000);
  }
}

$effect(() => {
  applyColorMode(darkMode.current);
});
// Capture phase, so a click handled elsewhere still closes the project list.
$effect(() => {
  if (!projectDropdownOpen) return;
  const close = (event: PointerEvent) => {
    if (event.target instanceof Element && event.target.closest("[data-project-select]")) return;
    projectDropdownOpen = false;
  };
  document.addEventListener("pointerdown", close, true);
  return () => document.removeEventListener("pointerdown", close, true);
});
</script>

<svelte:window onkeydown={handleKeydown} />

{#snippet projectSelect()}
  <div class="relative" data-project-select>
  <button type="button"
    onclick={() => { projectDropdownOpen = !projectDropdownOpen; }}
    aria-expanded={projectDropdownOpen}
    class="flex w-full items-center justify-between rounded-md px-3 py-2 text-sm text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
  >
    <span class="truncate">{currentProjectName}</span>
    <svg class="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
      <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
    </svg>
  </button>
  {#if projectDropdownOpen}
    <div class="absolute inset-x-0 z-50 mt-1 rounded-md border border-[var(--border)] bg-[var(--card)] py-1 shadow-lg">
      <button type="button"
        onclick={() => selectProject("")}
        class="flex w-full items-center px-3 py-2 text-sm text-[var(--muted-foreground)] hover:bg-[var(--accent)] {currentProject.current === '' ? 'text-[var(--primary)]' : ''}"
      >
        All Projects
      </button>
      {#each projects as project (project.id)}
        <button type="button"
          onclick={() => selectProject(project.id)}
          class="flex w-full items-center px-3 py-2 text-sm text-[var(--muted-foreground)] hover:bg-[var(--accent)] {currentProject.current === project.id ? 'text-[var(--primary)]' : ''}"
        >
          {project.name}
        </button>
      {/each}
      <div class="border-t border-[var(--border)]">
        <a
          href="{resolve('/settings')}#projects"
          onclick={() => { projectDropdownOpen = false; mobileNavOpen = false; }}
          class="flex w-full items-center px-3 py-2 text-sm text-[var(--muted-foreground)] hover:bg-[var(--accent)]"
        >
          Manage projects
        </a>
      </div>
    </div>
  {/if}
  </div>
{/snippet}

{#snippet navList(expanded: boolean)}
  {#each navItems as item (item.href)}
    {const active = $derived(item.href === resolve("/") ? (page.url.pathname === item.href || page.url.pathname === `${item.href}/`) : page.url.pathname.startsWith(item.href))}
    {const hasChildren = $derived('children' in item && item.children)}
    <div>
      <a
        href={item.href}
        onclick={() => { mobileNavOpen = false; }}
        class="flex items-center gap-3 rounded-md px-3 py-3 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-[var(--primary)] {active ? 'bg-[color-mix(in_oklch,var(--primary)_7%,transparent)] text-[var(--primary)]' : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]'} {!expanded ? 'justify-center' : ''}"
        title="{item.label} (g+{'key' in item ? item.key : ''})"
      >
        <svg class="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5">
          <path stroke-linecap="round" stroke-linejoin="round" d={item.icon} />
        </svg>
        {#if expanded}
          <span>{item.label}</span>
        {/if}
      </a>
      {#if expanded && hasChildren && active}
        <div class="ml-8 mt-0.5 space-y-0.5">
          {#each item.children as child (child.href)}
            {const childActive = $derived(page.url.pathname === child.href)}
            <a
              href={child.href}
              onclick={() => { mobileNavOpen = false; }}
              class="flex items-center rounded-md px-3 py-2 text-xs font-medium transition-colors {childActive ? 'bg-[color-mix(in_oklch,var(--primary)_7%,transparent)] text-[var(--primary)]' : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)]'}"
            >{child.label}</a>
          {/each}
        </div>
      {/if}
    </div>
  {/each}
{/snippet}

{#snippet themeToggle()}
  <ThemeModeToggle isDark={darkMode.current} size="lg" onToggle={(dark) => { darkMode.current = dark; }} />
{/snippet}

{#snippet signOutButton(expanded: boolean)}
  <button type="button"
    onclick={handleSignOut}
    aria-label="Sign out"
    title="Sign out"
    class="flex min-h-11 items-center gap-2 rounded-md px-3 text-sm font-medium text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
  >
    <svg class="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
      <path stroke-linecap="round" stroke-linejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
    </svg>
    {#if expanded}<span>Sign out</span>{/if}
  </button>
{/snippet}

{#if page.url.pathname.startsWith(resolve("/login"))}
  {@render children()}
{:else if page.url.pathname.startsWith(resolve("/status"))}
  <div class="min-h-screen bg-slate-50 text-slate-900 overflow-y-auto">
    {@render children()}
  </div>
{:else}
  <a href="#main-content" class="sr-only focus:not-sr-only focus:absolute focus:z-[100] focus:bg-[var(--primary)] focus:text-[var(--primary-foreground)] focus:px-4 focus:py-2 focus:rounded-md focus:m-2">Skip to content</a>
  <div class="flex h-dvh flex-col overflow-hidden bg-[var(--background)] md:flex-row">
    <header class="flex h-14 shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--card)] px-2 md:hidden">
      <button type="button"
        onclick={() => { mobileNavOpen = !mobileNavOpen; }}
        aria-label="Open menu"
        aria-expanded={mobileNavOpen}
        class="flex h-11 w-11 items-center justify-center rounded-md text-[var(--foreground)] hover:bg-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        <svg class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" d="M4 6h16M4 12h16M4 18h16" /></svg>
      </button>
      <span class="text-sm font-bold tracking-tight">HiAi Observe</span>
      {@render themeToggle()}
    </header>
    <Sheet bind:open={mobileNavOpen} onClose={() => { projectDropdownOpen = false; }} side="left" title="HiAi Observe">
      <div class="mb-3">{@render projectSelect()}</div>
      <nav class="space-y-1" aria-label="Main">{@render navList(true)}</nav>
      {#if canSignOut}<div class="mt-3 border-t border-[var(--border)] pt-3">{@render signOutButton(true)}</div>{/if}
    </Sheet>

    <!-- Sidebar -->
    <aside
      class={["hidden flex-col border-r border-[var(--border)] bg-[var(--card)] transition-all duration-200 md:flex", { "w-64": sidebarOpen.current, "w-16": !sidebarOpen.current }]}
    >
    <!-- Logo -->
    <div class="flex h-14 items-center justify-between border-b border-[var(--border)] px-4">
      {#if sidebarOpen.current}
        <span class="text-sm font-bold tracking-tight text-[var(--foreground)]">HiAi Observe</span>
      {/if}
      <button type="button"
        onclick={toggleSidebar}
        class="flex min-h-11 min-w-11 items-center justify-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
        aria-label="Toggle sidebar"
      >
        <svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
          {#if sidebarOpen.current}
            <path stroke-linecap="round" stroke-linejoin="round" d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
          {:else}
            <path stroke-linecap="round" stroke-linejoin="round" d="M13 5l7 7-7 7M5 5l7 7-7 7" />
          {/if}
        </svg>
      </button>
    </div>

    {#if sidebarOpen.current}
      <div class="border-b border-[var(--border)] px-3 py-2">{@render projectSelect()}</div>
    {/if}

    <nav class="flex-1 space-y-1 overflow-y-auto p-2" aria-label="Main">{@render navList(sidebarOpen.current)}</nav>

    <div class="flex items-center gap-1 border-t border-[var(--border)] p-3 {sidebarOpen.current ? 'justify-between' : 'flex-col'}">
      {@render themeToggle()}
      {#if canSignOut}{@render signOutButton(sidebarOpen.current)}{/if}
    </div>
  </aside>

  <!-- Main content -->
  <main id="main-content" class="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 md:p-6">
    {#if showApiKeyBanner}
      <div class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 px-4 py-2.5 text-sm text-[var(--foreground)]" role="status">
        <span>No API key in this browser yet. Connect with your project or admin key to load telemetry.</span>
        <a href={resolve("/login")} class="rounded-md bg-[var(--primary)] px-3 py-2 text-xs font-medium text-[var(--primary-foreground)]">Connect API key</a>
      </div>
    {/if}
    <svelte:boundary>
      {@render children()}
      {#snippet failed(error, reset)}
        <div class="mx-auto mt-16 max-w-lg rounded-lg border border-[var(--destructive)]/40 bg-[color-mix(in_oklch,var(--destructive)_12%,transparent)] p-6 text-center">
          <h2 class="text-lg font-semibold text-[var(--destructive)]">Something went wrong on this page</h2>
          <p class="mt-2 text-sm text-[var(--muted-foreground)]">{error instanceof Error ? error.message : String(error)}</p>
          <button type="button" onclick={reset} class="mt-4 rounded-lg border border-[var(--border)] bg-[var(--card)] px-4 py-2 text-sm font-medium hover:bg-[var(--accent)] transition-colors">Reload section</button>
        </div>
      {/snippet}
    </svelte:boundary>
  </main>
</div>
{/if}

<Sonner position="bottom-right" />
