import { apiKey } from "./stores.svelte";

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

export interface LogStreamOptions {
  onEntry: (entry: unknown) => void;
  onState?: (connected: boolean) => void;
}

/**
 * Live log stream over /ws/logs. Signs in with the stored API key, or with the
 * session cookie when there is none, and reconnects with a growing delay.
 * Rejected credentials (close code 4001) are not retried.
 */
export function streamLogs({ onEntry, onState }: LogStreamOptions): () => void {
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryMs = FIRST_RETRY_MS;
  let stopped = false;

  function open() {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/logs`);
    socket = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ action: "auth", key: apiKey.current || undefined }));
    };

    ws.onmessage = (event) => {
      let msg: { type?: string; data?: unknown };
      try {
        msg = JSON.parse(event.data as string);
      } catch {
        return;
      }
      if (msg.type === "authenticated") {
        retryMs = FIRST_RETRY_MS;
        onState?.(true);
        ws.send(JSON.stringify({ action: "subscribe_all" }));
      } else if (msg.type === "log") {
        onEntry(msg.data);
      }
    };

    ws.onclose = (event) => {
      if (stopped) return;
      onState?.(false);
      if (event.code === 4001) return;
      timer = setTimeout(open, retryMs);
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    };
  }

  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    socket?.close();
  };
}
