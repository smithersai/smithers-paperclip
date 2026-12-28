/**
 * Health check route.
 */

import { Hono } from "hono";
import type { ServerConfig } from "../../config.js";
import { getSqlite } from "../../domain/db/client.js";
import { databaseSchemaCompatibility } from "../../domain/db/migrate.js";
import { getSecretsHealth } from "../../secrets/index.js";
import { getStorageHealth } from "../../storage/index.js";
import type { AppEnv } from "../types.js";

const AUTH_TABLES = ["sessions", "board_api_keys", "agent_api_keys", "company_memberships"];

export function healthRoutes(config: ServerConfig) {
  const app = new Hono<AppEnv>();

  const handleHealth = () => {
    const timestamp = Math.floor(Date.now() / 1000);
    try {
      const db = getSqlite();
      const row = db.prepare("SELECT COUNT(*) as cnt FROM companies").get() as { cnt: number };
      const bootstrapStatus = row.cnt > 0 ? "ready" : "needs_setup";
      const schema = databaseSchemaCompatibility(db, config.deploymentMode === "authenticated" ? AUTH_TABLES : []);
      const storage = getStorageHealth();
      const secrets = getSecretsHealth();
      const dependencies = {
        database: { status: "ok" as const },
        schema: schema.compatible
          ? { status: "ok" as const }
          : {
              status: "error" as const,
              message: "Database schema is missing required tables",
              missingTables: schema.missingTables,
            },
        storage,
        secrets,
      };
      const hasHardDependencyError =
        dependencies.schema.status === "error"
        || dependencies.storage.status === "error"
        || dependencies.secrets.status === "error";

      return {
        status: hasHardDependencyError ? "unhealthy" : "ok",
        deploymentMode: config.deploymentMode,
        deploymentExposure: config.exposure,
        databaseMode: config.databaseMode,
        authReady: schema.compatible,
        bootstrapStatus,
        database: dependencies.database,
        schema: dependencies.schema,
        storage: dependencies.storage,
        secrets: dependencies.secrets,
        dependencies,
        timestamp,
      } as const;
    } catch {
      return {
        status: "unhealthy",
        deploymentMode: config.deploymentMode,
        deploymentExposure: config.exposure,
        databaseMode: config.databaseMode,
        authReady: false,
        bootstrapStatus: "needs_setup",
        database: { status: "error", message: "Database probe failed" },
        schema: { status: "error", message: "Database schema check unavailable" },
        storage: getStorageHealth(),
        secrets: getSecretsHealth(),
        dependencies: {
          database: { status: "error", message: "Database probe failed" },
          schema: { status: "error", message: "Database schema check unavailable" },
          storage: getStorageHealth(),
          secrets: getSecretsHealth(),
        },
        timestamp,
      } as const;
    }
  };

  app.on("GET", ["/", "/status"], (c) => {
    const payload = handleHealth();
    c.header("Cache-Control", "no-store");
    return c.json(payload, payload.status === "ok" ? 200 : 503);
  });

  return app;
}
