/**
 * Paperclip-Smithers Server
 *
 * Main entry point. Bootstraps:
 * - SQLite database (bun:sqlite)
 * - Hono HTTP API with Paperclip-compatible routes
 * - Smithers Gateway for workflows, cron, approvals, and live events
 * - Local instance directory and config resolution
 */

import { Hono } from "hono";
import { cors } from "hono/cors";
import { resolve } from "node:path";

import { resolveConfig } from "./config.js";
import { resolveInstancePath } from "./instance.js";
import { initDatabase, closeDatabase } from "./domain/db/client.js";
import { assertDatabaseSchemaCompatibility, migrateDatabase } from "./domain/db/migrate.js";
import { createApiApp } from "./api/app.js";
import { requestLogger } from "./api/middleware/request-logger.js";
import { initSecrets } from "./secrets/index.js";
import { getRuntimeEnvValue } from "./runtime-env.js";
import { initStorage } from "./storage/index.js";
import { createConfiguredStorageProvider } from "./storage/provider.js";
import { createWorkflowGateway, gatewayPortForConfig } from "./workflows/gateway.js";
import { resolvePluginUiAsset } from "./plugins/ui-assets.js";
import {
  closeLiveEventsSocket,
  handleLiveEventsUpgrade,
  messageLiveEventsSocket,
  openLiveEventsSocket,
  pongLiveEventsSocket,
} from "./events/live-events.js";
import { attachGatewayLiveEventBridge } from "./events/compatibility-translator.js";
import { serveProductMcpServer } from "./mcp/server.js";

export type RunningServer = {
  config: ReturnType<typeof resolveConfig>;
  instancePath: string;
  dbPath: string;
  gateway: ReturnType<typeof createWorkflowGateway>;
  server: ReturnType<typeof Bun.serve>;
  url: string;
  close: () => Promise<void>;
};

export async function main(options: { registerSignalHandlers?: boolean } = {}): Promise<RunningServer | void> {
  if (process.argv.includes("--mcp")) {
    await startMcpMode();
    return;
  }

  const config = resolveConfig();
  const instancePath = resolveInstancePath(config);
  const dbPath = resolve(instancePath, "paperclip.db");
  const migrationsAutoApply = parseBooleanEnv(
    "MIGRATIONS_AUTO_APPLY",
    getRuntimeEnvValue("MIGRATIONS_AUTO_APPLY", {
      instanceDir: config.instanceDir,
    }),
    true,
  );

  console.log(`[paperclip-smithers] starting...`);
  console.log(`  instance: ${instancePath}`);
  console.log(`  database: ${dbPath}`);
  console.log(`  database_mode: ${config.databaseMode}`);
  console.log(`  port:     ${config.port}`);
  console.log(`  mode:     ${config.deploymentMode}`);
  console.log(`  exposure: ${config.exposure}`);
  console.log(`  migrations_auto_apply: ${migrationsAutoApply}`);

  // Initialize database
  const db = initDatabase({ path: dbPath });
  if (migrationsAutoApply) {
    await migrateDatabase(db);
  } else {
    assertDatabaseSchemaCompatibility(db);
  }
  console.log(`[paperclip-smithers] database ready`);

  // Initialize secrets
  initSecrets(instancePath, {
    provider: config.secretProvider,
    externalKeyMaterial: getRuntimeEnvValue("EXTERNAL_SECRET_KEY", {
      instanceDir: config.instanceDir,
    }),
  });

  // Initialize storage provider
  const storage = createConfiguredStorageProvider(config, instancePath);
  initStorage(storage.provider, storage.health);
  if (storage.health.status !== "ok") {
    console.warn(`[paperclip-smithers] storage warning: ${storage.health.message ?? "degraded"}`);
  }

  // Initialize Smithers Gateway
  const gateway = createWorkflowGateway();
  attachGatewayLiveEventBridge(gateway);
  // Gateway listens on port+1 for workflow RPC
  const gatewayPort = gatewayPortForConfig(config);
  await gateway.listen({ port: gatewayPort });
  console.log(`[paperclip-smithers] gateway ready on port ${gatewayPort}`);

  // Create Hono app
  const app = new Hono();

  // CORS handles preflight before any API or page routes run.
  const logNonApiRequest = requestLogger({ recordApiMetrics: false });
  app.options("*", logNonApiRequest);
  app.use("*", cors({
    origin: (origin) => origin || "*",
    credentials: true,
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-Company-Id"],
    exposeHeaders: ["X-Request-Id"],
  }));
  // The API owns its logger and catch-all. Keep non-API requests out of API metrics.
  app.route("/api", createApiApp(db, config));
  app.use("*", logNonApiRequest);
  app.onError((_error, c) => c.text("Internal Server Error", 500));

  // Static liveness endpoint for container checks.
  app.get("/health", (c) => c.json({ status: "ok" }));

  // Serve plugin UI bundle assets as same-origin trusted code for host module loading.
  app.get("/_plugins/:pluginId/ui/*", async (c) => {
    const pluginId = c.req.param("pluginId");
    const assetPath = c.req.param("*") ?? "";
    const resolved = await resolvePluginUiAsset(pluginId, assetPath);
    if (!resolved.ok) {
      return c.json({ error: { code: resolved.code, message: resolved.message } }, resolved.status as any);
    }

    return new Response(Bun.file(resolved.filePath), {
      headers: {
        "Content-Type": resolved.contentType,
        "Cache-Control": "public, max-age=60",
      },
    });
  });

  // Start server using Bun.serve
  const server = Bun.serve({
    port: config.port,
    hostname: config.host,
    fetch(req, server) {
      const upgradeResponse = handleLiveEventsUpgrade(req, server, config);
      if (upgradeResponse !== null) return upgradeResponse;
      return app.fetch(req);
    },
    websocket: {
      idleTimeout: 90,
      open: openLiveEventsSocket,
      message: messageLiveEventsSocket,
      close: closeLiveEventsSocket,
      pong: pongLiveEventsSocket,
      sendPings: false,
    },
  });

  console.log(`[paperclip-smithers] listening on http://localhost:${server.port}`);

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    console.log(`[paperclip-smithers] shutting down...`);
    await gateway.close();
    closeDatabase();
    server.stop(true);
  };

  if (options.registerSignalHandlers) {
    const shutdown = () => {
      void close().finally(() => process.exit(0));
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }

  return {
    config,
    instancePath,
    dbPath,
    gateway,
    server,
    url: `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${server.port}`,
    close,
  };
}

async function startMcpMode() {
  const config = resolveConfig();
  const instancePath = resolveInstancePath(config);
  const dbPath = resolve(instancePath, "paperclip.db");
  const migrationsAutoApply = parseBooleanEnv(
    "MIGRATIONS_AUTO_APPLY",
    getRuntimeEnvValue("MIGRATIONS_AUTO_APPLY", {
      instanceDir: config.instanceDir,
    }),
    true,
  );

  console.error(`[paperclip-smithers] starting MCP server...`);
  console.error(`  instance: ${instancePath}`);
  console.error(`  database: ${dbPath}`);
  console.error(`  database_mode: ${config.databaseMode}`);
  console.error(`  mode:     ${config.deploymentMode}`);
  console.error(`  migrations_auto_apply: ${migrationsAutoApply}`);

  const db = initDatabase({ path: dbPath });
  if (migrationsAutoApply) {
    await migrateDatabase(db);
  } else {
    assertDatabaseSchemaCompatibility(db);
  }
  initSecrets(instancePath, {
    provider: config.secretProvider,
    externalKeyMaterial: getRuntimeEnvValue("EXTERNAL_SECRET_KEY", {
      instanceDir: config.instanceDir,
    }),
  });
  const storage = createConfiguredStorageProvider(config, instancePath);
  initStorage(storage.provider, storage.health);
  if (storage.health.status !== "ok") {
    console.error(`[paperclip-smithers] storage warning: ${storage.health.message ?? "degraded"}`);
  }

  const gateway = createWorkflowGateway();
  attachGatewayLiveEventBridge(gateway);
  const gatewayPort = gatewayPortForConfig(config);
  await gateway.listen({ port: gatewayPort });
  console.error(`[paperclip-smithers] gateway ready on port ${gatewayPort}`);

  const mcpServer = await serveProductMcpServer({ config });
  console.error(`[paperclip-smithers] MCP stdio server ready`);

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`[paperclip-smithers] shutting down MCP server...`);
    void mcpServer.close().finally(() => {
      void gateway.close().finally(() => {
        closeDatabase();
        process.exit(0);
      });
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("end", shutdown);
}

// Must be initialized before the entry-point call below, which reads them synchronously.
const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off"]);

if (import.meta.main) {
  main({ registerSignalHandlers: true }).catch((err) => {
    console.error("[paperclip-smithers] fatal:", err);
    process.exit(1);
  });
}

function parseBooleanEnv(varName: string, value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined) return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (TRUE_VALUES.has(normalized)) return true;
  if (FALSE_VALUES.has(normalized)) return false;
  throw new Error(`${varName} must be a boolean value`);
}
