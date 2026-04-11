import { describe, expect, it } from "vitest";
import { validatePluginManifest, PluginManifestValidationError } from "../src/plugins/loader.js";
import { executePluginTool, PluginCapabilityError } from "../src/plugins/sandbox.js";

describe("Plugin Runtime Validation", () => {
  it("rejects tool capabilities that are not declared by the plugin manifest", () => {
    expect(() =>
      validatePluginManifest({
        name: "invalid-plugin",
        version: "1.0.0",
        capabilities: ["capability.a"],
        entrypoint: "index.js",
        tools: [
          {
            name: "invalid.tool",
            description: "invalid",
            capabilities: ["capability.b"],
            inputSchema: { type: "object" },
          },
        ],
      }),
    ).toThrow(PluginManifestValidationError);
  });

  it("fails fast when a tool requires a missing capability", async () => {
    await expect(
      executePluginTool({
        plugin: {
          id: "plugin-id",
          pluginKey: "plugin-key",
          packageName: "plugin-package",
          version: "1.0.0",
          apiVersion: 1,
          categories: [],
          capabilities: [],
          packagePath: process.cwd(),
          entrypointPath: `${process.cwd()}/missing-entrypoint.js`,
          uiEntrypointPath: null,
          manifest: {
            id: "plugin-key",
            name: "plugin-key",
            version: "1.0.0",
            capabilities: [],
            entrypoint: "missing-entrypoint.js",
            entrypoints: { worker: "missing-entrypoint.js" },
            tools: [],
            jobs: [],
            webhooks: [],
            ui: { slots: [], launchers: [] },
            launchers: [],
            categories: [],
            apiVersion: 1,
          },
        },
        tool: {
          name: "plugin.secureTool",
          description: "secure tool",
          exportName: "secureTool",
          capabilities: ["plugin.state.read"],
          inputSchema: { type: "object" },
          sideEffect: false,
          idempotent: true,
        },
        args: {},
      }),
    ).rejects.toBeInstanceOf(PluginCapabilityError);
  });
});
