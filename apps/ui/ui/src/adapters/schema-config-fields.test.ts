import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigFieldSchema } from "./adapter-utils";
import { fetchConfigSchema, fillSchemaDefaults, resolveComboboxCommit } from "./schema-config-fields";

describe("fillSchemaDefaults", () => {
  const fields: ConfigFieldSchema[] = [
    { key: "provider", label: "Provider", type: "text", default: "auto" },
    { key: "verbose", label: "Verbose", type: "toggle" },
  ];

  it("keeps existing values and fills only missing ones", () => {
    expect(fillSchemaDefaults(fields, { provider: "x" })).toEqual({ provider: "x", verbose: false });
  });

  it("returns null when nothing is missing", () => {
    expect(fillSchemaDefaults(fields, { provider: "x", verbose: true })).toBeNull();
  });
});

describe("resolveComboboxCommit", () => {
  it("commits edited or cleared text on blur", () => {
    expect(resolveComboboxCommit("blur", "custom-model", "old", [])).toBe("custom-model");
    expect(resolveComboboxCommit("blur", "", "old", [])).toBe("");
    expect(resolveComboboxCommit("blur", null, "old", [])).toBeNull();
    expect(resolveComboboxCommit("blur", "old", "old", [])).toBeNull();
  });

  it("clears on Enter and still autocompletes a single match", () => {
    expect(resolveComboboxCommit("enter", "", "old", ["old"])).toBe("");
    expect(resolveComboboxCommit("enter", "mini", "old", ["gpt-5-mini"])).toBe("gpt-5-mini");
    expect(resolveComboboxCommit("enter", "custom", "old", [])).toBe("custom");
  });
});

describe("fetchConfigSchema", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("retries transient failures", async () => {
    const schema = { fields: [] };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response(JSON.stringify(schema), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    expect(await fetchConfigSchema("schema_retry")).toBeNull();
    expect(await fetchConfigSchema("schema_retry")).toBeNull();
    expect(await fetchConfigSchema("schema_retry")).toEqual(schema);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});


