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

import { resolveConfig } from "./config.js";
import { resolveInstancePath } from "./instance.js";
import { initDatabase, closeDatabase } from "./domain/db/client.js";
import { migrateDatabase } from "./domain/db/migrate.js";
import { createApiApp } from "./api/app.js";
import { initSecrets } from "./secrets/index.js";
import { Gateway } from "smithers-orchestrator";
import { registerWorkflows } from "./workflows/index.js";

async function main() {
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
  const gateway = new Gateway({
    auth: { mode: "token", tokens: { "internal": { role: "operator", scopes: ["*"] } } },
  });
  registerWorkflows(gateway);
  // Gateway listens on port+1 for workflow RPC
  await gateway.listen({ port: config.port + 1 });
  console.log(`[paperclip-smithers] gateway ready on port ${config.port + 1}`);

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
    fetch: app.fetch,
  });

  console.log(`[paperclip-smithers] listening on http://localhost:${server.port}`);

  // Graceful shutdown
  process.on("SIGINT", () => {
    console.log(`[paperclip-smithers] shutting down...`);
    closeDatabase();
    server.stop();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    console.log(`[paperclip-smithers] shutting down...`);
    closeDatabase();
    server.stop();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("[paperclip-smithers] fatal:", err);
  process.exit(1);
});
