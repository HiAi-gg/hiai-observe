<script lang="ts">
// Observe statuses on the hiai-ui Badge. The label is always the real status:
// the package StatusBadge prints its own admin/billing vocabulary instead.
import { Badge } from "@hiai-gg/hiai-ui/components/ui/badge/index";
import { type StatusTone, statusTone } from "#lib/status-tone.js";

interface Props {
  status: string;
  size?: "sm" | "md";
}

let { status, size = "sm" }: Props = $props();

const toneClass: Record<StatusTone, string> = {
  success: "border-success/20 bg-success/10 text-success",
  warning: "border-warning/20 bg-warning/10 text-warning",
  destructive: "border-destructive/20 bg-destructive/10 text-destructive",
  muted: "border-border bg-muted text-muted-foreground",
};
</script>

<Badge
  variant="outline"
  class="rounded-full font-medium {size === 'md' ? 'px-2 py-1 text-xs' : 'px-1.5 py-0.5 text-[10px]'} {toneClass[statusTone(status)]}"
>{status}</Badge>
