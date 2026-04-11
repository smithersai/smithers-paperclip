/**
 * Shared idempotency helpers for side effects and projection updates.
 */

export function normalizeIdempotencyKey(key: string | null | undefined): string | null {
  if (typeof key !== "string") return null;
  const normalized = key.trim();
  return normalized.length > 0 ? normalized : null;
}

type IdempotentOperation<T> = {
  key: string | null | undefined;
  findExisting: (key: string) => T | null;
  create: (key: string) => T;
};

export function runIdempotent<T>(operation: IdempotentOperation<T>): { value: T; created: boolean } {
  const key = normalizeIdempotencyKey(operation.key);
  if (!key) {
    return { value: operation.create("__no_idempotency_key__"), created: true };
  }

  const existing = operation.findExisting(key);
  if (existing) {
    return { value: existing, created: false };
  }

  return { value: operation.create(key), created: true };
}

type ProjectionState<T extends Record<string, unknown>> = {
  version: number;
  payload: T;
};

/**
 * Apply a projection update only when its sequence is newer than the current one.
 * Returns the unchanged state for duplicate/older updates.
 */
export function applyProjectionUpdate<T extends Record<string, unknown>>(
  current: ProjectionState<T> | null,
  nextVersion: number,
  nextPayload: T,
): { state: ProjectionState<T>; applied: boolean } {
  if (current && nextVersion <= current.version) {
    return { state: current, applied: false };
  }
  return {
    state: { version: nextVersion, payload: nextPayload },
    applied: true,
  };
}
