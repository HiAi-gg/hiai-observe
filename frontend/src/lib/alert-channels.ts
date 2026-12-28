export const alertChannels = [
  ["telegram", "Telegram", "Telegram chat ID"],
  ["discord", "Discord", "Discord webhook URL"],
  ["email", "Email", "Email address"],
  ["slack", "Slack", "Slack webhook URL"],
  ["teams", "Teams", "Teams webhook URL"],
  ["pagerduty", "PagerDuty", "PagerDuty routing key"],
  ["ntfy", "ntfy", "ntfy topic"],
  ["gotify", "Gotify", "Gotify server URL"],
  ["pushover", "Pushover", "Pushover user key"],
  ["webhook", "Webhook", "Webhook URL"],
] as const;

export type AlertChannel = (typeof alertChannels)[number][0];

export function targetHint(channel: AlertChannel) {
  return alertChannels.find(([id]) => id === channel)?.[2] ?? "Target";
}
