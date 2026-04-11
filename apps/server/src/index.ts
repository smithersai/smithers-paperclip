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
import { logger } from "hono/logger";
import { resolve } from "node:path";
import { Gateway } from "smithers-orchestrator";

import { resolveConfig } from "./config.js";
import { resolveInstancePath } from "./instance.js";
import { initDatabase, closeDatabase } from "./domain/db/client.js";
import { migrateDatabase } from "./domain/db/migrate.js";
import { createApiApp } from "./api/app.js";
import { initSecrets } from "./secrets/index.js";
import { createWorkflowGateway, gatewayPortForConfig, INTERNAL_GATEWAY_TOKEN } from "./workflows/gateway.js";
import { paperclipUnified } from "./workflows/index.js";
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

  console.log(`[paperclip-smithers] starting...`);
  console.log(`  instance: ${instancePath}`);
  console.log(`  database: ${dbPath}`);
  console.log(`  port:     ${config.port}`);
  console.log(`  mode:     ${config.deploymentMode}`);

  // Initialize database
  const db = initDatabase({ path: dbPath });
  await migrateDatabase(db);
  console.log(`[paperclip-smithers] database ready`);

  // Initialize secrets
  initSecrets(instancePath);

  // Initialize Smithers Gateway
  const gateway = createWorkflowGateway();
  attachGatewayLiveEventBridge(gateway);
  // Gateway listens on port+1 for workflow RPC
  const gatewayPort = gatewayPortForConfig(config);
  await gateway.listen({ port: gatewayPort });
  console.log(`[paperclip-smithers] gateway ready on port ${gatewayPort}`);

  // Create Hono app
  const app = new Hono();

  // Global middleware
  app.use("*", cors({
    origin: (origin) => origin || "*",
    credentials: true,
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-Company-Id"],
  }));
  app.use("*", logger());

  // Mount API routes
  const apiApp = createApiApp(db, config);
  app.route("/api", apiApp);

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

  console.error(`[paperclip-smithers] starting MCP server...`);
  console.error(`  instance: ${instancePath}`);
  console.error(`  database: ${dbPath}`);
  console.error(`  mode:     ${config.deploymentMode}`);

  const db = initDatabase({ path: dbPath });
  await migrateDatabase(db);
  initSecrets(instancePath);

  const gateway = createMcpWorkflowGateway();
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

function createMcpWorkflowGateway(): Gateway {
  const gateway = new Gateway({
    auth: {
      mode: "token",
      tokens: {
        [INTERNAL_GATEWAY_TOKEN]: {
          role: "operator",
          scopes: ["*"],
          userId: "paperclip-server",
        },
      },
    },
  });
  gateway.register("paperclip.unified", paperclipUnified);
  return gateway;
}

if (import.meta.main) {
  main({ registerSignalHandlers: true }).catch((err) => {
    console.error("[paperclip-smithers] fatal:", err);
    process.exit(1);
  });
}
