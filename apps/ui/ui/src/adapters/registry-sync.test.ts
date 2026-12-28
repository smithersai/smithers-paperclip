import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { loadDynamicParser } = vi.hoisted(() => ({ loadDynamicParser: vi.fn() }));
vi.mock("./dynamic-loader", () => ({ loadDynamicParser, invalidateDynamicParser: vi.fn() }));

import { processUIAdapter } from "./process";
import { getUIAdapter, listUIAdapters, syncExternalAdapters } from "./registry";

const ts = "2026-03-20T13:00:00.000Z";
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("syncExternalAdapters", () => {
  beforeEach(() => {
    loadDynamicParser.mockReset();
  });

  afterEach(() => {
    syncExternalAdapters([]);
  });

  it("drops external adapters the server no longer lists", () => {
    syncExternalAdapters([{ type: "sync_ext", label: "Ext" }]);
    expect(listUIAdapters().some((adapter) => adapter.type === "sync_ext")).toBe(true);

    syncExternalAdapters([]);
    expect(listUIAdapters().some((adapter) => adapter.type === "sync_ext")).toBe(false);
  });

  it("discards a parser load that started before pause and resume", async () => {
    const type = processUIAdapter.type;
    const staleParser = () => [];
    let resolveLoad!: (value: unknown) => void;
    loadDynamicParser.mockReturnValueOnce(new Promise((resolve) => { resolveLoad = resolve; }));

    syncExternalAdapters([{ type, label: "Override" }]);
    getUIAdapter(type).parseStdoutLine("line", ts);
    syncExternalAdapters([{ type, label: "Override", overrideDisabled: true }]);
    syncExternalAdapters([{ type, label: "Override" }]);
    resolveLoad({ parseStdoutLine: staleParser });
    await flush();

    expect(getUIAdapter(type).parseStdoutLine).not.toBe(staleParser);
  });

  it("retries a parser load that returned nothing", async () => {
    const parseStdoutLine = () => [];
    loadDynamicParser.mockResolvedValueOnce(null).mockResolvedValueOnce({ parseStdoutLine });

    syncExternalAdapters([{ type: "sync_retry", label: "Retry" }]);
    getUIAdapter("sync_retry").parseStdoutLine("one", ts);
    await flush();
    getUIAdapter("sync_retry").parseStdoutLine("two", ts);
    await flush();

    expect(getUIAdapter("sync_retry").parseStdoutLine).toBe(parseStdoutLine);
  });
});
