import { defineConfig } from "@playwright/test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const configDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(configDir, "../..");
const serverDir = resolve(repoRoot, "apps/server");
const runningAuthAccessControlSpec =
  process.argv.some((arg) => arg.includes("auth-access-control.spec.ts"))
  || process.env.PAPERCLIP_PLAYWRIGHT_AUTH_ACCESS_CONTROL === "1";
const deploymentMode = runningAuthAccessControlSpec ? "authenticated" : "local_trusted";
const reuseExistingServer = runningAuthAccessControlSpec ? false : !process.env.CI;
const apiPort = Number(process.env.PAPERCLIP_E2E_API_PORT ?? (runningAuthAccessControlSpec ? "3310" : "3100"));
const uiPort = Number(process.env.PAPERCLIP_E2E_UI_PORT ?? (runningAuthAccessControlSpec ? "5373" : "5173"));
const instanceDir =
  process.env.PAPERCLIP_E2E_INSTANCE_DIR
  ?? (runningAuthAccessControlSpec ? ".paperclip-test-auth" : `.paperclip-test-${apiPort}`);
const apiBaseUrl = `http://localhost:${apiPort}`;
const uiBaseUrl = `http://localhost:${uiPort}`;

process.env.PAPERCLIP_E2E_API_BASE = `${apiBaseUrl}/api`;
process.env.PAPERCLIP_E2E_UI_BASE = uiBaseUrl;

export default defineConfig({
  // Keep discovery scoped to the primary browser-e2e suite in this repository.
  testDir: resolve(repoRoot, "tests/e2e-browser"),
  testMatch: "**/*.spec.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: uiBaseUrl,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: `cd ${JSON.stringify(serverDir)} && rm -rf ${instanceDir} && INSTANCE_DIR=${instanceDir} DEPLOYMENT_MODE=${deploymentMode} AUTH_RATE_LIMIT_MAX=200 PORT=${apiPort} bun src/index.ts`,
      url: `${apiBaseUrl}/api/health`,
      reuseExistingServer,
      timeout: 30_000,
    },
    {
      command: `cd ${JSON.stringify(repoRoot)} && API_PROXY_TARGET=${JSON.stringify(apiBaseUrl)} UI_DEV_PORT=${uiPort} pnpm --filter @paperclipai/ui dev`,
      url: uiBaseUrl,
      reuseExistingServer,
      timeout: 30_000,
    },
  ],
});
