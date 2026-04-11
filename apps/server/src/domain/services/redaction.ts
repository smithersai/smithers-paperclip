/**
 * Shared redaction helpers for DTOs, projections, and logs.
 */

const DEFAULT_REDACTED_VALUE = "[REDACTED]";
const SENSITIVE_KEY_PATTERN = /(password|secret|token|key|credential|encrypted)/i;

type RedactionOptions = {
  redactedValue?: string;
  additionalSensitiveKeys?: string[];
};

function normalizedSensitiveKeys(keys: string[]): Set<string> {
  return new Set(keys.map((key) => key.toLowerCase()));
}

function shouldRedactKey(key: string, additional: Set<string>): boolean {
  return SENSITIVE_KEY_PATTERN.test(key) || additional.has(key.toLowerCase());
}

function redactValue(
  value: unknown,
  additional: Set<string>,
  redactedValue: string,
  seen: WeakSet<object>,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      stack: value.stack ?? null,
      cause: redactValue(value.cause, additional, redactedValue, seen),
    };
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry, additional, redactedValue, seen));
  }
  if (seen.has(value)) return "[Circular]";

  seen.add(value);
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    out[key] = shouldRedactKey(key, additional)
      ? redactedValue
      : redactValue(entry, additional, redactedValue, seen);
  }
  seen.delete(value);
  return out;
}

export function redactSensitiveFields<T>(value: T, options: RedactionOptions = {}): T {
  const redactedValue = options.redactedValue ?? DEFAULT_REDACTED_VALUE;
  const additional = normalizedSensitiveKeys(options.additionalSensitiveKeys ?? []);
  return redactValue(value, additional, redactedValue, new WeakSet<object>()) as T;
}

export function stripSensitiveFields<T extends Record<string, unknown>>(
  value: T,
  fields: string[],
): Record<string, unknown> {
  const omit = normalizedSensitiveKeys(fields);
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!omit.has(key.toLowerCase())) {
      out[key] = entry;
    }
  }
  return out;
}

export function redactSecretText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (!value.trim()) return value;
  return DEFAULT_REDACTED_VALUE;
}

export { DEFAULT_REDACTED_VALUE };
