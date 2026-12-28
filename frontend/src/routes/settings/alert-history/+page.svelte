<script lang="ts">
import AlertHistory from "#lib/components/AlertHistory.svelte";
import { currentProject } from "#lib/stores.svelte.js";
</script>

<svelte:head><title>Alert History | HiAi Observe</title></svelte:head>

{#key currentProject.current}
  <AlertHistory projectId={currentProject.current} />
{/key}
