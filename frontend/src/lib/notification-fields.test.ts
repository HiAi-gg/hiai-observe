import { expect, test } from "vitest";
import { notificationFields, notificationInputType } from "./notification-fields";

test("Gotify only submits its server and token, even with other inputs present", () => {
  const fields = ["server", "token"].map((key) => ({ key, required: true }));
  const data = new FormData();
  data.set("server", "https://example.test");
  data.set("routingKey", "unrelated");
  expect(() => notificationFields(fields, data)).toThrow();
  data.set("token", "fixture");
  expect(notificationFields(fields, data)).toEqual({
    server: "https://example.test",
    token: "fixture",
  });
  for (const key of ["token", "userKey", "botToken", "pass", "webhookUrl", "url", "routingKey"])
    expect(notificationInputType(key)).toBe("password");
});

test("the default recipient is an email field, readable while typing", () => {
  expect(notificationInputType("to")).toBe("email");
  const data = new FormData();
  data.set("to", "oncall@example.com");
  expect(notificationFields([{ key: "to", required: false }], data)).toEqual({
    to: "oncall@example.com",
  });
});

test("untouched credentials are omitted, replacements are sent and mask text is rejected", () => {
  const fields = [
    { key: "botToken", required: true },
    { key: "chatId", required: true },
  ];
  const saved = { botToken: "1234••••5678" };
  const data = new FormData();
  data.set("botToken", "");
  data.set("chatId", "2");
  expect(notificationFields(fields, data, saved)).toEqual({ chatId: "2" });
  expect(() => notificationFields(fields, data)).toThrow();
  data.set("botToken", saved.botToken);
  expect(() => notificationFields(fields, data, saved)).toThrow();
  data.set("botToken", "replacement");
  expect(notificationFields(fields, data, saved)).toEqual({ chatId: "2", botToken: "replacement" });
});
