import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { definePlugin } from "../src/define-plugin.js";
import { JsonRpcCallError, PLUGIN_RPC_ERROR_CODES } from "../src/protocol.js";
import type { PluginStateClient } from "../src/types.js";
import { startWorkerRpcHost } from "../src/worker-rpc-host.js";

async function setup() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const lines = createInterface({ input: stdout });
  const messages = lines[Symbol.asyncIterator]();
  let state!: PluginStateClient;
  const plugin = definePlugin({
    async setup(ctx) {
      state = ctx.state;
    },
  });
  const worker = startWorkerRpcHost({ plugin, stdin, stdout, rpcTimeoutMs: 10 });
  onTestFinished(() => {
    worker.stop();
    lines.close();
    stdin.destroy();
    stdout.destroy();
    vi.useRealTimers();
  });

  function send(message: object) {
    stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
  async function nextMessage() {
    const line = await messages.next();
    if (line.done) throw new Error("Unexpected end of worker output");
    return JSON.parse(line.value);
  }

  send({ id: "init", method: "initialize", params: { manifest: { id: "acme.test" }, config: {} } });
  expect(await nextMessage()).toMatchObject({ id: "init", result: { ok: true } });

  async function nextRequest(method: string, params: object) {
    const request = await nextMessage();
    // Still deliver a reply on a shape mismatch so teardown doesn't reject an unobserved call.
    expect.soft(request).toStrictEqual({ jsonrpc: "2.0", method, id: expect.any(Number), params });
    return request.id as number;
  }

  async function read(stateKey: string) {
    const params = { scopeKind: "instance", stateKey } as const;
    const result = state.get(params);
    return { id: await nextRequest("state.get", params), result };
  }
  return { worker, stdin, state, send, nextMessage, nextRequest, read };
}

const actions = ["a-ok", "a-error", "b-ok", "b-error", "unmatched", "tick"] as const;
type Action = (typeof actions)[number];

// A starts at 0 ms, B at 5 ms. From that point A has one tick left and B has two.
// Project the history onto each call separately, taking its first decisive event.
function expected(key: "a" | "b", history: Action[]) {
  let ticksLeft = key === "a" ? 1 : 2;
  for (const [step, action] of history.entries()) {
    if (action === `${key}-ok`) return { value: step };
    if (action === `${key}-error`) return { code: -32603, data: { step } };
    if (action === "tick" && --ticksLeft === 0) return { code: PLUGIN_RPC_ERROR_CODES.TIMEOUT, data: undefined };
  }
  return "pending";
}

function observe(result: Promise<unknown>) {
  let outcome: unknown = "pending";
  result.then(
    (value) => {
      outcome = { value };
    },
    (error) => {
      outcome = error instanceof JsonRpcCallError ? { code: error.code, data: error.data } : { unexpectedError: error };
    },
  );
  return () => outcome;
}

describe("worker outbound RPC", () => {
  // Exhaust all 6³ traces, grouped by the first action for separate failure reports.
  it.each(actions)("settles each call on its first matching reply or deadline starting with %s", async (start) => {
    const { read, send } = await setup();
    const traces = actions.flatMap((y) => actions.map((z) => [start, y, z]));
    for (const trace of traces) {
      const a = await read("a");
      vi.advanceTimersByTime(5);
      const b = await read("b");
      expect(a.id).not.toBe(b.id);
      const first = observe(a.result);
      const second = observe(b.result);

      for (const [step, action] of trace.entries()) {
        if (action === "tick") {
          vi.advanceTimersByTime(5);
        } else if (action === "unmatched") {
          send({ id: String(a.id), result: "wrong id type" });
        } else {
          const id = action.startsWith("a-") ? a.id : b.id;
          if (action.endsWith("-ok")) send({ id, result: step });
          else send({ id, error: { code: -32603, message: "read failed", data: { step } } });
        }
        // Let the state client and both promise observers run without advancing the clock.
        await setImmediate();
        const history = trace.slice(0, step + 1);
        const model = [expected("a", history), expected("b", history)];
        expect([first(), second()], history.join(", ")).toStrictEqual(model);
        if (!model.includes("pending")) expect(vi.getTimerCount(), history.join(", ")).toBe(0);
      }
      vi.advanceTimersByTime(10);
    }
  });

  it("carries the full state address through all three calls and propagates structured host errors", async () => {
    const { state, send, nextRequest } = await setup();
    const key = { scopeKind: "issue", scopeId: "i-1", namespace: "sync", stateKey: "cursor\nλ" } as const;
    const write = state.set(key, false);
    send({ id: await nextRequest("state.set", { ...key, value: false }), result: null });
    await expect(write).resolves.toBeUndefined();

    const read = state.get(key);
    send({ id: await nextRequest("state.get", key), result: false });
    await expect(read).resolves.toBe(false);

    const remove = state.delete(key);
    const error = { code: -32603, message: "delete failed", data: { retry: true } };
    send({ id: await nextRequest("state.delete", key), error });
    await expect(remove).rejects.toMatchObject({ name: "JsonRpcCallError", ...error });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["stop", "EOF"])("rejects only outstanding calls on %s and refuses new calls", async (end) => {
    const { read, send, worker, stdin, state } = await setup();
    const a = await read("a");
    const b = await read("b");
    const c = await read("c");
    const results = Promise.allSettled([a.result, b.result, c.result]);
    send({ id: b.id, result: false });
    if (end === "stop") worker.stop();
    else stdin.end();

    const unavailable = {
      status: "rejected",
      reason: expect.objectContaining({ code: PLUGIN_RPC_ERROR_CODES.WORKER_UNAVAILABLE }),
    };
    expect(await results).toEqual([unavailable, { status: "fulfilled", value: false }, unavailable]);
    expect(worker.running).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    await expect(state.get({ scopeKind: "instance", stateKey: "d" })).rejects.toThrow(/not running/);
  });

  it("keeps a same-ID inbound request separate and accepts the reply 1 ms before timeout", async () => {
    const { read, send, nextMessage } = await setup();
    const { id, result } = await read("a");
    send({ id, method: "health", params: {} });
    expect(await nextMessage()).toEqual({ jsonrpc: "2.0", id, result: { status: "ok" } });
    vi.advanceTimersByTime(9);
    send({ id, result: { count: 0 } });
    await expect(result).resolves.toEqual({ count: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });
});
