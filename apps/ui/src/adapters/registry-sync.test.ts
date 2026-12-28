import { afterEach, describe, expect, it, vi } from "vitest";

const loader = vi.hoisted(() => ({
  loadDynamicParser: vi.fn(),
  invalidateDynamicParser: vi.fn(),
}));

vi.mock("./dynamic-loader", () => loader);

import { findUIAdapter, getUIAdapter, listUIAdapters, registerUIAdapter, syncExternalAdapters, unregisterUIAdapter } from "./registry";

const ts = "2026-03-20T13:00:00.000Z";
const external = { type: "external_sync_test", label: "External" };
const override = { type: "claude_local", label: "Override" };

function deferredParser() {
  let resolve!: (value: { parseStdoutLine: () => [] }) => void;
  const promise = new Promise<{ parseStdoutLine: () => [] }>((done) => {
    resolve = done;
  });
  return { promise, resolve: () => resolve({ parseStdoutLine: () => [] }) };
}

describe("syncExternalAdapters", () => {
  afterEach(() => {
    syncExternalAdapters([]);
    unregisterUIAdapter("local_only_test");
    loader.loadDynamicParser.mockReset();
  });

  it("unregisters external adapters the server no longer lists", () => {
    registerUIAdapter({
      type: "local_only_test",
      label: "Local",
      parseStdoutLine: () => [],
      ConfigFields: () => null,
      buildAdapterConfig: () => ({}),
    });
    syncExternalAdapters([external]);
    expect(findUIAdapter(external.type)).not.toBeNull();

    syncExternalAdapters([]);

    const types = listUIAdapters().map((adapter) => adapter.type);
    expect(types).not.toContain(external.type);
    expect(types).toContain("local_only_test");
  });

  it("does not re-register a removed adapter when its parser load finishes late", async () => {
    const load = deferredParser();
    loader.loadDynamicParser.mockReturnValueOnce(load.promise);
    syncExternalAdapters([external]);
    getUIAdapter(external.type).parseStdoutLine("line", ts);
    syncExternalAdapters([]);

    load.resolve();
    await load.promise;

    expect(findUIAdapter(external.type)).toBeNull();
  });

  it("ignores an override load started before the override was reactivated", async () => {
    const load = deferredParser();
    loader.loadDynamicParser.mockReturnValueOnce(load.promise);
    syncExternalAdapters([override]);
    getUIAdapter(override.type).parseStdoutLine("line", ts);
    syncExternalAdapters([]);
    syncExternalAdapters([override]);
    const reactivated = findUIAdapter(override.type);

    load.resolve();
    await load.promise;

    expect(findUIAdapter(override.type)).toBe(reactivated);
  });
});
