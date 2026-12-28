import { beforeEach, describe, expect, it, vi } from "vitest";

let projectConfigs: unknown[] = [];

vi.mock("../../src/store/db.js", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["from", "where", "limit"]) chain[m] = vi.fn(() => chain);
  chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(projectConfigs).then(resolve);
  return {
    db: {
      select: vi.fn(() => chain),
      update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn(async () => undefined) })) })),
      insert: vi.fn(() => ({ values: vi.fn(async () => undefined) })),
    },
  };
});

const sendEmailAlert = vi.fn(async () => ({ ok: true }));
vi.mock("../../src/alerts/notifiers/email.js", () => ({ sendEmailAlert }));

const { dispatchAlert } = await import("../../src/alerts/dispatcher.js");

const rule = {
  id: "r1",
  name: "High error rate",
  projectId: "p1",
  severity: "warning" as const,
  condition: { type: "error_rate" as const, operator: "gt" as const, threshold: 1, duration: 60 },
  channels: [],
  isActive: true,
  cooldownSeconds: 60,
  createdAt: new Date(),
};
const result = { triggered: true, currentValue: 5, threshold: 1, message: "too many errors" };

describe("alert rule without its own channel", () => {
  beforeEach(() => {
    sendEmailAlert.mockClear();
  });

  it("sends email to the default recipient saved in Settings", async () => {
    projectConfigs = [
      { channel: "email", config: { host: "smtp.example.com", to: "oncall@example.com" } },
    ];
    await dispatchAlert(rule, result);
    expect(sendEmailAlert).toHaveBeenCalledTimes(1);
    expect(sendEmailAlert).toHaveBeenCalledWith(
      expect.objectContaining({ to: "oncall@example.com" }),
      expect.anything(),
    );
  });

  it("skips email when no default recipient is saved", async () => {
    projectConfigs = [{ channel: "email", config: { host: "smtp.example.com" } }];
    await dispatchAlert(rule, result);
    expect(sendEmailAlert).not.toHaveBeenCalled();
  });
});
