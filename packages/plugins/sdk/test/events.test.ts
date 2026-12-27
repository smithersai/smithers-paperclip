import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { definePlugin } from "../src/define-plugin.js";
import type { PluginEventsClient } from "../src/types.js";
import { startWorkerRpcHost } from "../src/worker-rpc-host.js";
import { describe, expect, it, vi } from "vitest";
import { createTestHarness } from "../src/testing.js";

function setup() {
  return createTestHarness({
    manifest: {
      id: "acme.test",
      apiVersion: 1,
      version: "1.0.0",
      displayName: "Test",
      description: "Event filter tests",
      author: "Test",
      categories: ["automation"],
      capabilities: ["events.subscribe", "events.emit"],
      entrypoints: { worker: "./worker.js" },
    },
  });
}

describe("test harness event filters", () => {
  it("uses the envelope company even when the payload is empty or disagrees", async () => {
    const harness = setup();
    const handler = vi.fn(async () => {});
    harness.ctx.events.on("issue.created", { companyId: "c1" }, handler);

    await harness.emit("issue.created", {}, { companyId: "c1" });
    await harness.emit("issue.created", { companyId: "c1" }, { companyId: "c2" });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ companyId: "c1" }));
  });

  it("delivers plugin events to a matching company subscription", async () => {
    const harness = setup();
    const handler = vi.fn(async () => {});
    harness.ctx.events.on("plugin.acme.test.*", { companyId: "c1" }, handler);
    await harness.ctx.events.emit("done", "c1", null);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each(["project", "agent"] as const)("matches the primary %s by its entity ID", async (entityType) => {
    const harness = setup();
    const handler = vi.fn(async () => {});
    const filter = { [`${entityType}Id`]: "target" };
    const name = `${entityType}.created` as const;
    harness.ctx.events.on(name, filter, handler);
    await harness.emit(name, {}, { entityType, entityId: "target" });
    await harness.emit(name, filter, { entityType, entityId: "other" });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ entityId: "target" }));
  });

  it("still accepts payload-only fixtures and checks every filter", async () => {
    const harness = setup();
    const handler = vi.fn(async () => {});
    const filter = { companyId: "c1", agentId: "a1", projectId: "p1" };
    harness.ctx.events.on("issue.created", filter, handler);
    await harness.emit("issue.created", filter);
    await harness.emit("issue.created", { ...filter, projectId: "other" });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ companyId: "c1" }));
  });

  it("keeps plugin wildcard subscriptions within their dotted prefix", async () => {
    const harness = setup();
    const handler = vi.fn(async () => {});
    harness.ctx.events.on("plugin.acme.test.*", {}, handler);

    await harness.emit("plugin.acme.test.completed", {});
    await harness.emit("plugin.acme.testing.completed", {});

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ eventType: "plugin.acme.test.completed" }));
  });

  it("uses the test company when neither the envelope nor the payload supplies one", async () => {
    const harness = setup();
    const handler = vi.fn(async () => {});
    harness.ctx.events.on("issue.created", { companyId: "test-company" }, handler);
    await harness.emit("issue.created", null);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("event dispatch", () => {
  it.each(["harness", "worker"])("keeps the next listener after self-unsubscribe in the %s", async (mode) => {
    const seen: string[] = [];
    function register(events: PluginEventsClient) {
      const unsubscribe = events.on("issue.created", async () => {
        seen.push("once");
        unsubscribe();
        events.on("issue.created", async () => { seen.push("late"); });
      });
      events.on("issue.created", async () => { seen.push("persistent"); });
    }

    if (mode === "harness") {
      const harness = setup();
      register(harness.ctx.events);
      await harness.emit("issue.created", {});
      await harness.emit("issue.created", {});
    } else {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const lines = createInterface({ input: stdout });
      const messages = lines[Symbol.asyncIterator]();
      const plugin = definePlugin({ async setup(ctx) { register(ctx.events); } });
      const worker = startWorkerRpcHost({ plugin, stdin, stdout });
      async function request(id: number, method: string, params: unknown) {
        stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
        while (true) {
          const message = JSON.parse((await messages.next()).value);
          if (message.method === "events.subscribe") {
            stdin.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }) + "\n");
            continue;
          }
          expect(message.id).toBe(id);
          expect(message.error).toBeUndefined();
          return;
        }
      }
      try {
        await request(1, "initialize", { manifest: { id: "acme.test" }, config: {} });
        for (const id of [2, 3]) {
          await request(id, "onEvent", { event: { eventType: "issue.created", eventId: String(id) } });
        }
      } finally {
        worker.stop();
        lines.close();
        stdin.destroy();
        stdout.destroy();
      }
    }

    expect(seen).toEqual(["once", "persistent", "persistent", "late"]);
  });
});
