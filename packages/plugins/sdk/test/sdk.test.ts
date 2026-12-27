import { describe, expect, expectTypeOf, it } from "vitest";
import { createPluginBundlerPresets } from "../src/bundlers.js";
import {
  createErrorResponse,
  createNotification,
  createRequest,
  createSuccessResponse,
  isJsonRpcResponse,
  isJsonRpcSuccessResponse,
  parseMessage,
  serializeMessage,
} from "../src/protocol.js";
import type {
  PluginGlobalToolbarButtonProps,
  PluginHostContext,
  PluginToolbarButtonProps,
} from "../src/ui/index.js";

describe("plugin SDK contracts", () => {
  it("bundles local manifest imports and keeps the SDK external", () => {
    const { esbuild, rollup } = createPluginBundlerPresets();
    expect(esbuild.manifest.bundle).toBe(true);
    expect(esbuild.manifest.external).toEqual(rollup.manifest.external);
    expect(esbuild.manifest.external).toContain("@paperclipai/plugin-sdk");
  });

  it("exposes entity and global toolbar contexts through the UI entry point", () => {
    expectTypeOf<PluginToolbarButtonProps["context"]["entityId"]>().toEqualTypeOf<string>();
    expectTypeOf<PluginToolbarButtonProps["context"]["entityType"]>().toEqualTypeOf<string>();
    expectTypeOf<PluginGlobalToolbarButtonProps["context"]>().toEqualTypeOf<PluginHostContext>();
  });

  it("preserves void successes as JSON-RPC responses on the wire", () => {
    const response = createSuccessResponse(1, undefined);
    const parsed = parseMessage(serializeMessage(response));
    expect(parsed).toEqual({ jsonrpc: "2.0", id: 1, result: null });
    expect(isJsonRpcResponse(parsed) && isJsonRpcSuccessResponse(parsed)).toBe(true);
    expect(response.result).toBeUndefined();
  });

  it("leaves other JSON-RPC envelopes and values unchanged", () => {
    for (const message of [
      createRequest("test", {}, 1),
      createNotification("test", null),
      createErrorResponse(0, -32601, "unknown method"),
      ...[null, false, 0, ""].map((result) => createSuccessResponse("id", result)),
    ]) {
      expect(parseMessage(serializeMessage(message))).toEqual(message);
    }
  });
});
