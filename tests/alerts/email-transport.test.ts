import { beforeEach, expect, it, vi } from "vitest";
import { sendEmailAlert } from "../../src/alerts/notifiers/email.js";

const { sendMail, transport } = vi.hoisted(() => {
  const sendMail = vi.fn();
  return { sendMail, transport: vi.fn(() => ({ sendMail })) };
});
vi.mock("nodemailer", () => ({ createTransport: transport }));
vi.mock("../../src/lib/config.js", () => ({
  config: { SMTP_HOST: "instance.invalid", SMTP_USER: "local", SMTP_PASS: "instance-only" },
}));

const alert = {
  title: "Test",
  status: "warning" as const,
  to: "team@example.org",
  ruleName: "QA",
  currentValue: 3,
  threshold: 2,
  timestamp: new Date(),
  details: "Sample",
};
const project = { host: "project.invalid", from: "observe@example.org" };
beforeEach(() => {
  vi.clearAllMocks();
  sendMail.mockResolvedValue({ accepted: [alert.to] });
});
it.each(["465", "587"])(
  "requires encrypted submission on %s and isolates credentials",
  async (port) => {
    expect(await sendEmailAlert(alert, { ...project, port })).toEqual({ ok: true });
    expect(transport).toHaveBeenCalledWith(
      expect.objectContaining({
        secure: port === "465",
        requireTLS: port !== "465",
        auth: undefined,
        host: project.host,
      }),
    );
  },
);
it("does not expose server responses", async () => {
  sendMail.mockRejectedValueOnce({ responseCode: 550, message: "private" });
  expect(await sendEmailAlert(alert, project)).toEqual({
    ok: false,
    error: "SMTP rejected message (550)",
  });
});
it("rejects ambiguous destinations before connecting", async () => {
  expect((await sendEmailAlert({ ...alert, to: "a@example.org,b@example.org" }, project)).ok).toBe(
    false,
  );
  expect(transport).not.toHaveBeenCalled();
});
