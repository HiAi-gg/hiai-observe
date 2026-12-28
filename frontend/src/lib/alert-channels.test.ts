import { expect, test } from "vitest";
import { alertChannels, targetHint } from "./alert-channels";

test("the rule editor offers each supported destination once with its target format", () => {
  expect(alertChannels).toHaveLength(10);
  expect(Object.fromEntries(alertChannels.map(([id]) => [id, targetHint(id)]))).toEqual({
    telegram: "Telegram chat ID",
    discord: "Discord webhook URL",
    email: "Email address",
    slack: "Slack webhook URL",
    teams: "Teams webhook URL",
    pagerduty: "PagerDuty routing key",
    ntfy: "ntfy topic",
    gotify: "Gotify server URL",
    pushover: "Pushover user key",
    webhook: "Webhook URL",
  });
});
