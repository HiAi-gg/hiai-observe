/** Turn an OTLP `AnyValue` (JSON or decoded protobuf) into a plain JavaScript value. */
export function unwrapAnyValue(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== "object") return value ?? null;
  const v = value as Record<string, unknown>;
  if (typeof v.stringValue === "string") return v.stringValue;
  if (typeof v.boolValue === "boolean") return v.boolValue;
  // int64 stays a decimal string so large values keep their precision.
  if (v.intValue !== null && v.intValue !== undefined) return String(v.intValue);
  if (v.doubleValue !== null && v.doubleValue !== undefined) return v.doubleValue;
  if (v.arrayValue) {
    const values = (v.arrayValue as { values?: unknown }).values;
    return Array.isArray(values) ? values.map(unwrapAnyValue) : [];
  }
  if (v.kvlistValue) {
    const values = (v.kvlistValue as { values?: unknown }).values;
    if (!Array.isArray(values)) return {};
    return Object.fromEntries(
      values.map((kv: { key?: unknown; value?: unknown }) => [
        String(kv?.key ?? ""),
        unwrapAnyValue(kv?.value),
      ]),
    );
  }
  if (typeof v.bytesValue === "string") return v.bytesValue;
  if (v.bytesValue instanceof Uint8Array) return Buffer.from(v.bytesValue).toString("hex");
  return null;
}

/** Attribute columns hold strings: scalars as they are, arrays and maps as JSON. */
export function anyValueToString(value: unknown): string {
  const plain = unwrapAnyValue(value);
  if (plain === null || plain === undefined) return "";
  return typeof plain === "object" ? JSON.stringify(plain) : String(plain);
}
