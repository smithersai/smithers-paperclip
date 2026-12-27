import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfig } from "./config.js";
import { DEFAULT_INSTANCE_DIR } from "./instance.js";
import { writeRuntimeEnv } from "./runtime-env.js";

describe("resolveConfig", () => {
  it("uses local-first defaults", () => {
    const config = resolveConfig({});

    expect(config).toEqual({
      deploymentMode: "local_trusted",
      exposure: "private",
      databaseMode: "sqlite-compat",
      port: 3100,
      host: "0.0.0.0",
      instanceDir: DEFAULT_INSTANCE_DIR,
      storageProvider: "local",
      secretProvider: "local",
      telemetry: false,
    });
  });

  it("parses supported environment overrides", () => {
    const config = resolveConfig({
      DEPLOYMENT_MODE: "authenticated",
      EXPOSURE: "public",
      PORT: "4200",
      HOST: "127.0.0.1",
      INSTANCE_DIR: "custom-instance",
      STORAGE_PROVIDER: "s3",
      SECRET_PROVIDER: "external",
      TELEMETRY: "yes",
    });

    expect(config).toEqual({
      deploymentMode: "authenticated",
      exposure: "public",
      databaseMode: "sqlite-compat",
      port: 4200,
      host: "127.0.0.1",
      instanceDir: "custom-instance",
      storageProvider: "s3",
      secretProvider: "external",
      telemetry: true,
    });
  });

  it("rejects invalid telemetry values", () => {
    expect(() => resolveConfig({ TELEMETRY: "enabled" })).toThrow(
      "TELEMETRY must be a boolean value",
    );
  });

  it("rejects unsupported database modes", () => {
    expect(() => resolveConfig({ DATABASE_MODE: "postgres" })).toThrow(
      "DATABASE_MODE must be 'sqlite-compat'",
    );
  });

  it("rejects invalid port values", () => {
    expect(() => resolveConfig({ PORT: "70000" })).toThrow(
      "PORT must be an integer between 1 and 65535",
    );
  });

  it("loads deployment values from runtime.env when process env is unset", () => {
    const workspace = mkdtempSync(join(tmpdir(), "paperclip-config-runtime-env-"));
    try {
      const instanceDir = join(workspace, "instance");
      writeRuntimeEnv(instanceDir, {
        DEPLOYMENT_MODE: "authenticated",
        EXPOSURE: "public",
        PORT: "4201",
        STORAGE_PROVIDER: "local",
        SECRET_PROVIDER: "local",
      });

      const config = resolveConfig({
        INSTANCE_DIR: instanceDir,
      });

      expect(config.deploymentMode).toBe("authenticated");
      expect(config.exposure).toBe("public");
      expect(config.port).toBe(4201);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});

describe("resolveConfig boolean values", () => {
  it("accepts trimmed, case-insensitive telemetry values", () => {
    expect(resolveConfig({ TELEMETRY: " YES " }).telemetry).toBe(true);
    expect(resolveConfig({ TELEMETRY: " OFF " }).telemetry).toBe(false);
  });
});
