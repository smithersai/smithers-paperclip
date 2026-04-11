import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

describe("Plugin System", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  const pluginPath = path.resolve(fileURLToPath(new URL("../src/plugins/examples/hello-world", import.meta.url)));
  let pluginId: string;

  async function poll<T>(fn: () => Promise<T>, predicate: (value: T) => boolean, retries = 20, delayMs = 50): Promise<T> {
    let last = await fn();
    if (predicate(last)) return last;
    for (let attempt = 0; attempt < retries; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      last = await fn();
      if (predicate(last)) return last;
    }
    return last;
  }

  it("install plugin from a local path", async () => {
    const res = await ctx.request.post("/api/plugins/install", {
      data: { path: pluginPath },
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.pluginKey).toBe("hello-world");
    expect(body.version).toBe("1.0.0");
    expect(body.status).toBe("installed");
    expect(body.packagePath).toBe(pluginPath);
    pluginId = body.id;
  });

  it("verify tools registered", async () => {
    const res = await ctx.request.get(`/api/plugins/${pluginId}/tools`);

    expect(res.ok).toBeTruthy();
    const tools = await res.json();
    expect(tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pluginId,
          pluginKey: "hello-world",
          name: "hello.greet",
          enabled: true,
          capabilities: ["tool:hello.greet"],
        }),
      ]),
    );
  });

  it("plugin UI contribution is discoverable", async () => {
    const res = await ctx.request.get("/api/plugins/ui-contributions");
    expect(res.ok).toBeTruthy();

    const body = await res.json();
    const contribution = body.find((entry: any) => entry.pluginId === pluginId);
    expect(contribution).toBeTruthy();
    expect(contribution.uiEntryFile).toBe("index.js");
    expect(Array.isArray(contribution.slots)).toBe(true);
    expect(contribution.slots.length).toBeGreaterThan(0);
  });

  it("plugin UI bundle can be fetched from API asset route", async () => {
    const res = await ctx.request.get(`/api/_plugins/${pluginId}/ui/index.js`);
    expect(res.ok).toBeTruthy();
    const text = await res.text();
    expect(text).toContain("HelloToolbarButton");
  });

  it("plugin config can be saved and read", async () => {
    const save = await ctx.request.post(`/api/plugins/${pluginId}/config`, {
      data: { configJson: { greetingPrefix: "Hi" } },
    });
    expect(save.ok).toBeTruthy();
    const savedBody = await save.json();
    expect(savedBody.configJson).toEqual({ greetingPrefix: "Hi" });

    const get = await ctx.request.get(`/api/plugins/${pluginId}/config`);
    expect(get.ok).toBeTruthy();
    const readBody = await get.json();
    expect(readBody.configJson).toEqual({ greetingPrefix: "Hi" });
  });

  it("plugin bridge enforces declared capabilities", async () => {
    const res = await ctx.request.post(`/api/plugins/${pluginId}/data/issues.list`, {
      data: { companyId: "company-test", params: {} },
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("CAPABILITY_DENIED");
  });

  it("plugin job workflow run is recorded", async () => {
    const trigger = await ctx.request.post(`/api/plugins/${pluginId}/jobs/sync/run`, {
      data: {},
    });
    expect(trigger.status).toBe(202);

    const dashboard = await poll(
      async () => {
        const res = await ctx.request.get(`/api/plugins/${pluginId}/dashboard`);
        return await res.json();
      },
      (value: any) => Array.isArray(value.recentJobRuns) && value.recentJobRuns.length > 0,
    );

    const run = dashboard.recentJobRuns[0];
    expect(run).toBeTruthy();
    expect(["succeeded", "failed", "running"]).toContain(run.status);
  });

  it("plugin webhook delivery is recorded", async () => {
    const trigger = await ctx.request.post(`/api/plugins/${pluginId}/webhooks/incoming`, {
      data: { ping: true },
    });
    expect(trigger.status).toBe(202);

    const dashboard = await poll(
      async () => {
        const res = await ctx.request.get(`/api/plugins/${pluginId}/dashboard`);
        return await res.json();
      },
      (value: any) => Array.isArray(value.recentWebhookDeliveries) && value.recentWebhookDeliveries.length > 0,
    );

    const delivery = dashboard.recentWebhookDeliveries[0];
    expect(delivery).toBeTruthy();
    expect(["success", "failed", "pending"]).toContain(delivery.status);
  });

  it("disable plugin toggles tool availability off", async () => {
    const res = await ctx.request.post(`/api/plugins/${pluginId}/disable`);

    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("disabled");

    const toolsRes = await ctx.request.get(`/api/plugins/${pluginId}/tools`);
    const tools = await toolsRes.json();
    expect(tools.find((tool: any) => tool.name === "hello.greet")?.enabled).toBe(false);
  });

  it("enable plugin toggles tool availability on", async () => {
    const res = await ctx.request.post(`/api/plugins/${pluginId}/enable`);

    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("ready");

    const toolsRes = await ctx.request.get(`/api/plugins/${pluginId}/tools`);
    const tools = await toolsRes.json();
    expect(tools.find((tool: any) => tool.name === "hello.greet")?.enabled).toBe(true);
  });

  it("plugin health check reports worker status", async () => {
    const res = await ctx.request.get(`/api/plugins/${pluginId}/health`);

    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.pluginId).toBe(pluginId);
    expect(body.status).toBe("ready");
    expect(body.healthy).toBe(true);
    expect(Array.isArray(body.checks)).toBe(true);
  });

  it("uninstall plugin", async () => {
    const res = await ctx.request.delete(`/api/plugins/${pluginId}`);
    expect(res.status).toBe(204);

    const pluginRes = await ctx.request.get(`/api/plugins/${pluginId}`);
    expect(pluginRes.ok).toBeTruthy();
    const plugin = await pluginRes.json();
    expect(plugin.status).toBe("uninstalled");

    const toolsRes = await ctx.request.get(`/api/plugins/${pluginId}/tools`);
    expect(toolsRes.ok).toBeTruthy();
    expect(await toolsRes.json()).toEqual([]);
  });
});
