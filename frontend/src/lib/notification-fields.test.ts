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
