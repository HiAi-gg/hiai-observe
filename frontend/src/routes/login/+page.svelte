<script lang="ts">
import { AuthSignInForm, AuthSignUpForm } from "@hiai-gg/hiai-ui/auth";
import { Button } from "@hiai-gg/hiai-ui/components/ui/button/index";
import { Field } from "@hiai-gg/hiai-ui/components/ui/field/index";
import { Input } from "@hiai-gg/hiai-ui/components/ui/input/index";
import { ThemeModeToggle } from "@hiai-gg/hiai-ui/theme";
import { onMount } from "svelte";
import { type AuthMode, checkApiKey, getAuthMode, signIn, signUp } from "#lib/api.js";
import { apiKey, darkMode } from "#lib/stores.svelte.js";
import { goto } from "$app/navigation";
import { resolve } from "$app/paths";

let authMode = $state<AuthMode | null>(null);
let loadError = $state("");

let keyInput = $state(apiKey.current);
let keyError = $state("");
let checkingKey = $state(false);

const isSetup = $derived(authMode?.mode === "better-auth" && !authMode.hasUsers);

async function load() {
  loadError = "";
  try {
    const mode = await getAuthMode();
    if (mode.authenticated) {
      await goto(resolve("/"));
      return;
    }
    authMode = mode;
  } catch (err) {
    loadError = err instanceof Error ? err.message : "The server did not answer.";
  }
}

onMount(load);

async function handleSignIn(payload: { email: string; password: string }) {
  const error = await signIn(payload);
  if (error) return { error };
  await goto(resolve("/"));
}

async function handleSignUp(payload: { name?: string; email: string; password: string }) {
  if (payload.password.length < 8) return { error: "Use at least 8 characters for the password." };
  const error = await signUp(payload);
  if (error) return { error };
  await goto(resolve("/"));
}

async function handleKey(event: SubmitEvent) {
  event.preventDefault();
  const key = keyInput.trim();
  if (!key) {
    keyError = "Enter an API key.";
    return;
  }
  keyError = "";
  checkingKey = true;
  try {
    const error = await checkApiKey(key);
    if (error) {
      keyError = error;
      return;
    }
    apiKey.current = key;
    await goto(resolve("/"));
  } finally {
    checkingKey = false;
  }
}
</script>

<svelte:head>
  <title>{authMode?.mode === "api-key" ? "Connect" : isSetup ? "Set up" : "Sign in"} — HiAi Observe</title>
</svelte:head>

<main class="relative flex min-h-dvh items-center justify-center bg-background px-4 py-16 text-foreground">
  <div class="absolute right-4 top-4">
    <ThemeModeToggle isDark={darkMode.current} size="lg" onToggle={(dark) => { darkMode.current = dark; }} />
  </div>

  <div class="w-full max-w-sm">
    <h1 class="mb-6 text-center text-2xl font-bold tracking-tight">HiAi Observe</h1>

    {#if loadError}
      <div class="hiai-surface space-y-4 p-6" role="alert">
        <p class="text-sm">Could not reach the Observe API: {loadError}</p>
        <Button class="w-full" onclick={load}>Try again</Button>
      </div>
    {:else if !authMode}
      <p class="text-center text-sm text-muted-foreground" role="status">Loading…</p>
    {:else if authMode.mode === "api-key"}
      <form class="hiai-surface w-full space-y-4 p-6" onsubmit={handleKey} novalidate>
        <div class="space-y-1">
          <h2 class="text-xl font-bold tracking-tight">Connect</h2>
          <p class="text-sm text-muted-foreground">Use your project key or the instance admin key.</p>
        </div>
        <Field label="API key" forId="api-key" required={true}>
          <Input id="api-key" type="password" autocomplete="off" placeholder="ho_…" bind:value={keyInput} required />
        </Field>
        {#if keyError}
          <p role="alert" class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{keyError}</p>
        {/if}
        <Button type="submit" class="w-full" disabled={checkingKey}>{checkingKey ? "Checking…" : "Connect"}</Button>
      </form>
      <p class="mt-6 text-center text-xs text-muted-foreground">
        The key is stored in this browser only. To use accounts instead, set
        <code class="rounded bg-muted px-1 py-0.5 text-foreground">BETTER_AUTH_SECRET</code> on the server.
      </p>
    {:else if isSetup}
      <AuthSignUpForm
        title="Create the first account"
        subtitle="This account manages the whole instance. Sign-up closes once it exists."
        submitLabel="Create account"
        onSignUp={handleSignUp}
      />
    {:else}
      <AuthSignInForm subtitle="Restricted to authorized operators." onSignIn={handleSignIn} />
    {/if}
  </div>
</main>
