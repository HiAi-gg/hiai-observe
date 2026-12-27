import { describe, expect, it, vi } from "vitest";

interface Hooks {
  open(ws: unknown): Promise<void>;
  message(ws: unknown, body: unknown): Promise<void>;
  close(ws: unknown): void;
}

const recent = [
  { containerId: "c1", message: "mine", projectId: "project-a" },
  { containerId: "c1", message: "theirs", projectId: "project-b" },
  { containerId: "c1", message: "unowned" },
];
const staff = vi.fn();

vi.mock("../../src/lib/auth.js", () => ({
  lookupProject: async (key: string) => (key === "key-a" ? { projectId: "project-a" } : null),
}));
vi.mock("../../src/lib/admin-auth.js", () => ({
  requireAdminKey: (headers: { authorization?: string }) => ({
    ok: headers.authorization === "Bearer admin",
  }),
}));
vi.mock("../../src/lib/better-auth.js", () => ({ resolveStaffSession: staff }));
vi.mock("../../src/store/log-pubsub.js", () => ({
  getRecentLogs: async () => recent,
  subscribeLogs: async () => () => {},
  subscribeAllLogs: async () => () => {},
}));

// Elysia registers sockets only under Bun, so take the handlers as they are passed in.
let hooks: Hooks | undefined;
vi.mock("elysia", async (original) => {
  const actual = await original<typeof import("elysia")>();
  return {
    ...actual,
    Elysia: class {
      ws(_path: string, options: Hooks) {
        hooks = options;
        return this;
      }
    },
  };
});

await import("../../src/api/logs-ws.js");

async function session(authKey: string | undefined) {
  if (!hooks) throw new Error("socket route was not registered");
  const sent: Array<{ type: string; data?: Array<{ message: string }> }> = [];
  // Elysia hands every handler a new wrapper; only `id` stays the same.
  const close = vi.fn();
  const socket = () => ({
    id: "socket-1",
    data: { request: new Request("http://localhost/ws/logs") },
    send: (raw: string) => sent.push(JSON.parse(raw)),
    close,
  });
  await hooks.open(socket());
  await hooks.message(socket(), { action: "auth", key: authKey });
  await hooks.message(socket(), { action: "subscribe", containerId: "c1" });
  hooks.close(socket());
  return {
    closed: close.mock.calls.length > 0,
    messages: sent.find((m) => m.type === "recent")?.data?.map((e) => e.message),
  };
}

describe("/ws/logs scope", () => {
  it("sends a project key only its own recent logs", async () => {
    expect((await session("key-a")).messages).toEqual(["mine"]);
  });

  it("sends the admin key everything", async () => {
    expect((await session("admin")).messages).toHaveLength(3);
  });

  it("accepts a staff session without a key, and only then", async () => {
    staff.mockResolvedValueOnce({ user: { id: "u" } });
    expect((await session(undefined)).messages).toHaveLength(3);
    staff.mockResolvedValueOnce(null);
    expect((await session(undefined)).closed).toBe(true);
  });
});
