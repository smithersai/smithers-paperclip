import { describe, expect, it } from "vitest";
import { createTestHarness } from "../src/testing.js";
import type { ScopeKey } from "../src/types.js";

function setup() {
  return createTestHarness({
    manifest: {
      id: "acme.state",
      apiVersion: 1,
      version: "1.0.0",
      displayName: "State",
      description: "State client tests",
      author: "Test",
      categories: ["automation"],
      capabilities: ["plugin.state.read", "plugin.state.write"],
      entrypoints: { worker: "./worker.js" },
    },
  });
}

// Assign a distinct slot to each group of equivalent keys, independently of how
// the harness stores them. Only omitted and explicit default namespaces alias.
const kinds = ["company", "project", "project_workspace", "agent", "issue", "goal", "run"] as const;
const scopes: Pick<ScopeKey, "scopeKind" | "scopeId">[] = [
  { scopeKind: "instance" },
  ...kinds.flatMap((scopeKind) => ["a", "b"].map((scopeId) => ({ scopeKind, scopeId }))),
];
const slots = scopes.flatMap((scope) =>
  ["cursor", "checkpoint"].flatMap((stateKey) => [
    [
      { ...scope, stateKey },
      { ...scope, stateKey, namespace: "default" },
    ],
    [{ ...scope, stateKey, namespace: "sync" }],
  ]),
);
const addresses = slots.flatMap((keys, slot) => keys.map((key) => ({ key, slot })));

describe("test harness state", () => {
  it("overwrites and deletes only the addressed slot for all 90 × 90 writer/reader pairs", async () => {
    const { state } = setup().ctx;
    for (const { key, slot } of addresses) await state.set(key, slot);

    async function snapshot() {
      const values: unknown[] = [];
      for (const { key } of addresses) values.push(await state.get(key));
      return values;
    }

    for (const { key, slot } of addresses) {
      const expected = (value: unknown) => addresses.map((other) => (other.slot === slot ? value : other.slot));
      await state.set(key, false);
      expect(await snapshot(), `set ${JSON.stringify(key)}`).toStrictEqual(expected(false));
      await state.delete(key);
      expect(await snapshot(), `delete ${JSON.stringify(key)}`).toStrictEqual(expected(null));
      await state.set(key, slot);
    }
  });

  it("distinguishes a stored null from deletion in raw state and preserves falsy replacements", async () => {
    const harness = setup();
    const { state } = harness.ctx;
    const key = { scopeKind: "instance", stateKey: "last-run" } as const;
    expect(await state.get(key)).toBeNull();
    for (const value of [{ run: 1 }, 0, "", false, null]) {
      await state.set(key, value);
      expect(await state.get(key)).toStrictEqual(value);
      expect(harness.getState(key)).toStrictEqual(value);
    }
    await state.delete(key);
    await state.delete(key);
    expect(await state.get(key)).toBeNull();
    expect(harness.getState(key)).toBeUndefined();
  });
});
