/**
 * Paperclip-Smithers Server
 *
 * Main entry point. Bootstraps:
 * - SQLite database with Drizzle ORM
 * - Hono HTTP API with Paperclip-compatible routes
 * - Local instance directory and config resolution
 * - WebSocket support for live events
 */

import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { resolve } from "node:path";

import { resolveConfig } from "./config.js";
import { resolveInstancePath } from "./instance.js";
import { initDatabase, closeDatabase } from "./domain/db/client.js";
import { migrateDatabase } from "./domain/db/migrate.js";
import { createApiApp } from "./api/app.js";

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

  // Start server
  const server = serve({
    fetch: app.fetch,
    port: config.port,
    hostname: config.host,
  }, (info) => {
    console.log(`[paperclip-smithers] listening on http://localhost:${info.port}`);
  });

  // Graceful shutdown
  const shutdown = () => {
    console.log(`[paperclip-smithers] shutting down...`);
    closeDatabase();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[paperclip-smithers] fatal:", err);
  process.exit(1);
});
