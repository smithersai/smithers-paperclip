import { defineConfig } from "@playwright/test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const configDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(configDir, "../..");
const serverDir = resolve(repoRoot, "apps/server");

const apiPort = Number.parseInt(process.env.PAPERCLIP_RELEASE_SMOKE_API_PORT ?? "3300", 10);
const uiPort = Number.parseInt(process.env.PAPERCLIP_RELEASE_SMOKE_UI_PORT ?? "5174", 10);

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: `http://localhost:${uiPort}`,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command:
        `cd ${JSON.stringify(serverDir)} && ` +
        `INSTANCE_DIR=.paperclip-release-smoke DEPLOYMENT_MODE=authenticated EXPOSURE=public PORT=${apiPort} HOST=127.0.0.1 DISABLE_PLUGIN_SCHEDULER=true bun src/index.ts`,
      url: `http://localhost:${apiPort}/api/health`,
      reuseExistingServer: false,
      timeout: 45_000,
    },
    {
      command:
        `cd ${JSON.stringify(repoRoot)} && ` +
        `API_PROXY_TARGET=http://localhost:${apiPort} pnpm --filter @paperclipai/ui exec vite --port ${uiPort}`,
      url: `http://localhost:${uiPort}`,
      reuseExistingServer: false,
      timeout: 45_000,
    },
  ],
});
