import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startPluginDevServer } from "../src/dev-server.js";

const io = vi.hoisted(() => ({
  createServer: vi.fn(),
  watch: vi.fn(),
  createReadStream: vi.fn(),
  readdir: vi.fn(),
}));
vi.mock("node:http", () => ({ createServer: io.createServer }));
vi.mock("node:fs", () => ({
  existsSync: () => true,
  statSync: () => ({ isFile: () => true }),
  watch: io.watch,
  createReadStream: io.createReadStream,
}));
vi.mock("node:fs/promises", () => ({ readdir: io.readdir, stat: async () => ({ mtimeMs: 1 }) }));

function setup(bindError?: Error) {
  const watcher = { close: vi.fn() };
  io.watch.mockReturnValue(watcher);
  const stream = Object.assign(new EventEmitter(), { pipe: vi.fn() });
  io.createReadStream.mockReturnValue(stream);
  const server = Object.assign(new EventEmitter(), {
    listen(_port: number, _host: string, ready: () => void) {
      if (bindError) server.emit("error", bindError);
      else ready();
    },
    address: () => null,
    close: (done: () => void) => done(),
  });
  io.createServer.mockReturnValue(server);
  function request(url: string) {
    const response = {
      statusCode: 0,
      headersSent: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn(),
      destroy: vi.fn(),
      end: vi.fn(),
    };
    io.createServer.mock.calls[0][0](Object.assign(new EventEmitter(), { url }), response);
    return response;
  }
  return { request, stream, watcher };
}

function usePolling() {
  vi.useFakeTimers();
  io.watch.mockImplementation(() => {
    throw new Error("recursive watch unavailable");
  });
  io.readdir.mockResolvedValue([]);
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("plugin dev server", () => {
  it("opens decoded asset filenames without the query string", async () => {
    const { request } = setup();
    const server = await startPluginDevServer();
    request("/my%20chunk-%CE%BB.js?v=1");
    expect(io.createReadStream).toHaveBeenCalledWith(path.resolve("dist/ui/my chunk-λ.js"));
    expect(request("/bad%").statusCode).toBe(404);
    await server.close();
  });

  it.each([["ENOENT", 404], ["EIO", 500]] as const)(
    "handles %s after a successful stat and accepts the next request",
    async (code, status) => {
      const { request, stream } = setup();
      const server = await startPluginDevServer();
      const response = request("/bundle.js");
      stream.emit("error", Object.assign(new Error("read failed"), { code }));
      expect(response.statusCode).toBe(status);
      expect(response.end).toHaveBeenCalledOnce();
      expect(request("/__paperclip__/health").statusCode).toBe(200);
      await server.close();
    },
  );

  it("closes a partial response without writing new headers on a read error", async () => {
    const { request, stream } = setup();
    const server = await startPluginDevServer();
    const response = request("/");
    response.headersSent = true;
    stream.emit("error", new Error("read failed"));
    expect(response.destroy).toHaveBeenCalledOnce();
    expect(response.end).not.toHaveBeenCalled();
    await server.close();
  });

  it("closes the watcher on a failed bind", async () => {
    const error = new Error("address in use");
    const { watcher } = setup(error);
    await expect(startPluginDevServer()).rejects.toBe(error);
    expect(watcher.close).toHaveBeenCalledOnce();
  });

  it("clears the polling timer on a failed bind", async () => {
    const error = new Error("address in use");
    setup(error);
    usePolling();
    await expect(startPluginDevServer()).rejects.toBe(error);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends a stable snapshot sentinel for polling reloads and stops the timer", async () => {
    const { request } = setup();
    usePolling();
    io.readdir.mockResolvedValueOnce([]).mockResolvedValue([
      { name: "bundle.js", isDirectory: () => false, isFile: () => true },
    ]);
    const server = await startPluginDevServer();
    const events = request("/__paperclip__/events");
    await vi.advanceTimersByTimeAsync(500);
    expect(events.write).toHaveBeenCalledWith(expect.stringContaining('"file":"__snapshot__"'));
    await server.close();
    expect(vi.getTimerCount()).toBe(0);
  });
});
