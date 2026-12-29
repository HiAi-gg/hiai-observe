<script lang="ts">
import { showToast } from "#lib/stores.svelte.js";

let { command, label }: { command: string; label: string } = $props();

async function copy() {
  try {
    await navigator.clipboard.writeText(command);
    showToast("Command copied", "success");
  } catch {
    showToast("Copying failed. Select the text instead.", "error");
  }
}
</script>

<div class="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] pl-3">
  <pre class="min-w-0 flex-1 overflow-x-auto py-3 font-mono text-xs leading-5 text-[var(--foreground)]"><code>{command}</code></pre>
  <button type="button"
    onclick={copy}
    aria-label={label}
    class="min-h-11 min-w-11 shrink-0 rounded-md px-3 text-xs font-medium text-[var(--primary)] hover:bg-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
  >
    Copy
  </button>
</div>
