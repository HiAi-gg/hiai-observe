export function notificationInputType(key: string) {
  if (key === "port") return "number";
  if (key === "server") return "url";
  if (key === "to") return "email";
  return ["host", "user", "from", "chatId"].includes(key) ? "text" : "password";
}

export function masked(value?: string) {
  return value?.includes("••••") ?? false;
}

/** An omitted saved credential means "keep it". Never submit mask text as a replacement. */
export function notificationFields(
  fields: Array<{ key: string; required: boolean }>,
  data: FormData,
  saved: Record<string, string> = {},
) {
  const values: Record<string, string> = {};
  for (const { key, required } of fields) {
    const value = data.get(key);
    if (typeof value !== "string" || masked(value)) throw new Error("Invalid field");
    if (!value && masked(saved[key])) continue;
    if (required && !value.trim()) throw new Error("Missing field");
    values[key] = value;
  }
  return values;
}
