export function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function metadataText(value: unknown): string {
  if (typeof value !== "object") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return "[unprintable]";
  }
}

export function errorText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  const error = asRecord(value);
  if (!error) return "";
  const data = asRecord(error.data);
  for (const field of [error.message, data?.message, error.name, error.code]) {
    if (typeof field === "string" && field.trim()) return field.trim();
  }
  return Object.keys(error).length ? metadataText(error) : "";
}

export function terminalErrorText(event: Record<string, unknown>): string {
  return errorText(event.error) || errorText(event.message) || "OpenCode error";
}
