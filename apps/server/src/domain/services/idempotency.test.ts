import { describe, expect, it } from "vitest";
import { applyProjectionUpdate, normalizeIdempotencyKey, runIdempotent } from "./idempotency.js";

describe("idempotency helpers", () => {
  it("normalizes idempotency keys", () => {
    expect(normalizeIdempotencyKey("  key-1  ")).toBe("key-1");
    expect(normalizeIdempotencyKey("   ")).toBeNull();
    expect(normalizeIdempotencyKey(null)).toBeNull();
  });

  it("returns existing result for duplicate idempotency key", () => {
    const store = new Map<string, { id: string }>();
    const first = runIdempotent({
      key: "same",
      findExisting: (key) => store.get(key) ?? null,
      create: (key) => {
        const value = { id: `created:${key}` };
        store.set(key, value);
        return value;
      },
    });
    const second = runIdempotent({
      key: "same",
      findExisting: (key) => store.get(key) ?? null,
      create: (key) => {
        const value = { id: `created:${key}:duplicate` };
        store.set(key, value);
        return value;
      },
    });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.value).toEqual(first.value);
  });

  it("applies projection updates idempotently by version", () => {
    const initial = applyProjectionUpdate(null, 10, { status: "queued" });
    expect(initial.applied).toBe(true);

    const duplicate = applyProjectionUpdate(initial.state, 10, { status: "running" });
    expect(duplicate.applied).toBe(false);
    expect(duplicate.state.payload).toEqual({ status: "queued" });

    const newer = applyProjectionUpdate(duplicate.state, 11, { status: "running" });
    expect(newer.applied).toBe(true);
    expect(newer.state.payload).toEqual({ status: "running" });
  });
});
