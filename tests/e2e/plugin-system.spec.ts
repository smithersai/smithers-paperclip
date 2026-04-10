import { expect, test } from "@playwright/test";
import path from "node:path";

test.describe.serial("Plugin System", () => {
  const pluginPath = path.resolve(process.cwd(), "server/src/plugins/examples/hello-world");
  let pluginId: string;

  test("install plugin from a local path", async ({ request }) => {
    const res = await request.post("/api/plugins/install", {
      data: { path: pluginPath },
    });

    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.pluginKey).toBe("hello-world");
    expect(body.version).toBe("1.0.0");
    expect(body.status).toBe("installed");
    expect(body.packagePath).toBe(pluginPath);
    pluginId = body.id;
  });

  test("verify tools registered", async ({ request }) => {
    const res = await request.get(`/api/plugins/${pluginId}/tools`);

    expect(res.ok()).toBeTruthy();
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

  test("disable plugin toggles tool availability off", async ({ request }) => {
    const res = await request.post(`/api/plugins/${pluginId}/disable`);

    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("disabled");

    const toolsRes = await request.get(`/api/plugins/${pluginId}/tools`);
    const tools = await toolsRes.json();
    expect(tools.find((tool: any) => tool.name === "hello.greet")?.enabled).toBe(false);
  });

  test("enable plugin toggles tool availability on", async ({ request }) => {
    const res = await request.post(`/api/plugins/${pluginId}/enable`);

    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("ready");

    const toolsRes = await request.get(`/api/plugins/${pluginId}/tools`);
    const tools = await toolsRes.json();
    expect(tools.find((tool: any) => tool.name === "hello.greet")?.enabled).toBe(true);
  });

  test("plugin health check reports worker status", async ({ request }) => {
    const res = await request.get(`/api/plugins/${pluginId}/health`);

    expect(res.ok()).toBeTruthy();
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

  test("uninstall plugin", async ({ request }) => {
    const res = await request.delete(`/api/plugins/${pluginId}`);
    expect(res.status()).toBe(204);

    const pluginRes = await request.get(`/api/plugins/${pluginId}`);
    expect(pluginRes.ok()).toBeTruthy();
    const plugin = await pluginRes.json();
    expect(plugin.status).toBe("uninstalled");

    const toolsRes = await request.get(`/api/plugins/${pluginId}/tools`);
    expect(toolsRes.ok()).toBeTruthy();
    expect(await toolsRes.json()).toEqual([]);
  });
});
