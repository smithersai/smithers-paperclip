/**
 * Config loader.
 *
 * Reads deployment mode, port, storage, secrets, and telemetry settings
 * from environment variables with sensible local-first defaults.
 */

export interface ServerConfig {
  /** "local_trusted" (no login) or "authenticated" (requires sessions) */
  deploymentMode: "local_trusted" | "authenticated";
  /** HTTP port for the API server */
  port: number;
  /** Host to bind to */
  host: string;
  /** Base directory for local instance data */
  instanceDir: string;
  /** Storage provider: "local" or "s3" */
  storageProvider: "local" | "s3";
  /** Secret provider: "local" or "external" */
  secretProvider: "local" | "external";
  /** Enable telemetry */
  telemetry: boolean;
}

export function resolveConfig(): ServerConfig {
  return {
    deploymentMode:
      (process.env.DEPLOYMENT_MODE as ServerConfig["deploymentMode"]) ?? "local_trusted",
    port: parseInt(process.env.PORT ?? "3100", 10),
    host: process.env.HOST ?? "0.0.0.0",
    instanceDir: process.env.INSTANCE_DIR ?? ".paperclip",
    storageProvider:
      (process.env.STORAGE_PROVIDER as ServerConfig["storageProvider"]) ?? "local",
    secretProvider:
      (process.env.SECRET_PROVIDER as ServerConfig["secretProvider"]) ?? "local",
    telemetry: process.env.TELEMETRY === "true",
  };
}
