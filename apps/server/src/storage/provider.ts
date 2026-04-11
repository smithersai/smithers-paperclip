import type { ServerConfig } from "../config.js";
import { getRuntimeEnvValue } from "../runtime-env.js";
import { LocalStorageProvider } from "./local.js";
import type { StorageProvider, StorageProviderHealth } from "./index.js";

const S3_REQUIRED_ENV_KEYS = [
  "S3_BUCKET",
  "S3_REGION",
] as const;

export function createConfiguredStorageProvider(
  config: Pick<ServerConfig, "storageProvider" | "instanceDir">,
  instancePath: string,
): {
  provider: StorageProvider;
  health: StorageProviderHealth;
} {
  if (config.storageProvider === "local") {
    return {
      provider: new LocalStorageProvider(instancePath),
      health: {
        configuredProvider: "local",
        effectiveProvider: "local",
        status: "ok",
      },
    };
  }

  const missing = S3_REQUIRED_ENV_KEYS.filter(
    (key) => !getRuntimeEnvValue(key, { instanceDir: config.instanceDir }),
  );
  const message =
    missing.length > 0
      ? `S3 storage requested but missing required settings: ${missing.join(", ")}. Falling back to local storage.`
      : "S3 storage is not available in this build. Falling back to local storage.";

  return {
    provider: new LocalStorageProvider(instancePath),
    health: {
      configuredProvider: "s3",
      effectiveProvider: "local",
      status: "degraded",
      message,
      details: missing.length > 0 ? { missing } : undefined,
    },
  };
}
