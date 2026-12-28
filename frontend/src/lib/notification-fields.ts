export function notificationInputType(key: string) {
  if (key === "port") return "number";
  if (key === "server") return "url";
  if (key === "to") return "email";
  return ["host", "user", "from", "chatId"].includes(key) ? "text" : "password";
}

export function notificationFields(
  fields: Array<{ key: string; required: boolean }>,
  data: FormData,
) {
  return Object.fromEntries(
    fields.map(({ key, required }) => {
      const value = data.get(key);
      if (typeof value !== "string" || (required && !value.trim()))
        throw new Error("Missing field");
      return [key, value];
    }),
  );
}
