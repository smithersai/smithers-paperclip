import { describe, expect, it } from "vitest";
import { telemetryConfigSchema } from "../config-schema.js";
import { envConfigSchema } from "./secret.js";

describe("environment records", () => {
  it("preserves inline and structured values under arbitrary names", () => {
    const bindings = {
      EXISTING: "legacy",
      LABEL: { type: "plain", value: "demo" },
      API_KEY: { type: "secret_ref", secretId: "01234567-89ab-4cde-8012-3456789abcde" },
    };
    expect(envConfigSchema.parse(bindings)).toEqual(bindings);
  });

  it("reports invalid bindings at the offending key", () => {
    const result = envConfigSchema.safeParse({ BAD: 42 });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(["BAD"]);
  });
});

describe("telemetry defaults", () => {
  it("applies nested defaults for missing configuration and respects opt-out", () => {
    expect(telemetryConfigSchema.parse(undefined)).toEqual({ enabled: true });
    expect(telemetryConfigSchema.parse({})).toEqual({ enabled: true });
    expect(telemetryConfigSchema.parse({ enabled: false })).toEqual({ enabled: false });
  });
});
