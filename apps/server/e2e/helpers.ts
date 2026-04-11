/**
 * Shared test helpers for API e2e tests.
 *
 * Creates an in-memory Hono app with a fresh SQLite database per test suite,
 * and exposes a Playwright-style `request` object so the original test logic
 * stays almost identical.
 */

import { Hono } from "hono";
import type { ServerConfig } from "../src/config.js";
import { closeDatabase, initDatabase } from "../src/domain/db/client.js";
import { migrateDatabase } from "../src/domain/db/migrate.js";
import { createApiApp } from "../src/api/app.js";

export interface TestRequest {
  get(url: string): Promise<Response>;
  post(url: string, opts?: { data?: unknown }): Promise<Response>;
  patch(url: string, opts?: { data?: unknown }): Promise<Response>;
  put(url: string, opts?: { data?: unknown }): Promise<Response>;
  delete(url: string): Promise<Response>;
}

export interface TestContext {
  app: Hono;
  request: TestRequest;
  config: ServerConfig;
  cleanup: () => void;
}

export async function setupTestApp(): Promise<TestContext> {
  closeDatabase();

  const db = initDatabase({ path: ":memory:" });
  await migrateDatabase(db);

  const config: ServerConfig = {
    deploymentMode: "local_trusted",
    port: 0,
    host: "127.0.0.1",
    instanceDir: ".paperclip-test-e2e",
    storageProvider: "local",
    secretProvider: "local",
    telemetry: false,
  };

  const app = new Hono();
  app.route("/api", createApiApp(db, config));

  const request: TestRequest = {
    get: (url) => app.request(url),
    post: (url, opts) =>
      app.request(url, {
        method: "POST",
        body: opts?.data ? JSON.stringify(opts.data) : undefined,
        headers: opts?.data ? { "Content-Type": "application/json" } : {},
      }),
    patch: (url, opts) =>
      app.request(url, {
        method: "PATCH",
        body: opts?.data ? JSON.stringify(opts.data) : undefined,
        headers: opts?.data ? { "Content-Type": "application/json" } : {},
      }),
    put: (url, opts) =>
      app.request(url, {
        method: "PUT",
        body: opts?.data ? JSON.stringify(opts.data) : undefined,
        headers: opts?.data ? { "Content-Type": "application/json" } : {},
      }),
    delete: (url) => app.request(url, { method: "DELETE" }),
  };

  return { app, request, config, cleanup: () => closeDatabase() };
}
