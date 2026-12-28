import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateDynamicParser, loadDynamicParser } from "./dynamic-loader";

const fetchMock = vi.fn();

describe("loadDynamicParser failures", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("retries transient failures but remembers a 404", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response("", { status: 404 }));

    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect(await loadDynamicParser("loader_retry")).toBeNull();
    }

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("ignores a result that predates an invalidation", async () => {
    let resolveFirst!: (response: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise<Response>((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce(new Response("", { status: 404 }));

    const first = loadDynamicParser("loader_stale");
    invalidateDynamicParser("loader_stale");
    resolveFirst(new Response("", { status: 404 }));
    await first;
    await loadDynamicParser("loader_stale");

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});


