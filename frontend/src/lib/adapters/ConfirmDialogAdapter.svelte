<script lang="ts">
// Keeps the local confirm API over the hiai-ui ConfirmDialog.
import { ConfirmDialog } from "@hiai-gg/hiai-ui/components/ui/confirm-dialog/index";

interface Props {
  open?: boolean;
  title?: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "danger" | "warning" | "info";
  onconfirm?: () => void;
  oncancel?: () => void;
}

let {
  open = $bindable(false),
  title = "Confirm",
  message = "Are you sure?",
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "danger",
  onconfirm,
  oncancel,
}: Props = $props();

function handleConfirm() {
  onconfirm?.();
  open = false;
}
</script>

<ConfirmDialog
  bind:open
  {title}
  description={message}
  {confirmLabel}
  {cancelLabel}
  variant={variant === "info" ? "default" : "destructive"}
  onConfirm={handleConfirm}
  onCancel={() => oncancel?.()}
/>
