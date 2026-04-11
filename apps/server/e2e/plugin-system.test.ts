import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import path from "node:path";

describe("Plugin System", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  const pluginPath = path.resolve(process.cwd(), "server/src/plugins/examples/hello-world");
  let pluginId: string;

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
    expect(body.pluginKey).toBe("hello-world");
    expect(body.status).toBe("ready");
    expect(body.workerAlive).toBe(true);
    expect(body.healthy).toBe(true);
    expect(body.lastError).toBeNull();
    expect(body.toolCount).toBe(1);
    expect(body.enabledToolCount).toBe(1);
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
