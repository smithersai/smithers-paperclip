import { defineConfig } from "@playwright/test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const configDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(configDir, "../..");
const serverDir = resolve(repoRoot, "apps/server");
const runningAuthAccessControlSpec =
  process.argv.some((arg) => arg.includes("auth-access-control.spec.ts"))
  || process.env.PAPERCLIP_PLAYWRIGHT_AUTH_ACCESS_CONTROL === "1";
// The worker process loads the config again without the parent CLI arguments.
if (runningAuthAccessControlSpec) process.env.PAPERCLIP_PLAYWRIGHT_AUTH_ACCESS_CONTROL = "1";
const deploymentMode = runningAuthAccessControlSpec ? "authenticated" : "local_trusted";
function testPort(value: string | undefined, fallback: number) {
  const port = Number(value ?? fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 3100 || port === 5173) {
    throw new Error("Use a dedicated browser test port outside the development ports");
  }
  return port;
}
const apiPort = testPort(process.env.PAPERCLIP_E2E_API_PORT, runningAuthAccessControlSpec ? 3310 : 3210);
const uiPort = testPort(process.env.PAPERCLIP_E2E_UI_PORT, runningAuthAccessControlSpec ? 5373 : 5273);
if (apiPort === uiPort) throw new Error("Browser test ports must be distinct");
const apiBaseUrl = `http://localhost:${apiPort}`;
const uiBaseUrl = `http://localhost:${uiPort}`;

process.env.PAPERCLIP_E2E_API_BASE = `${apiBaseUrl}/api`;
process.env.PAPERCLIP_E2E_UI_BASE = uiBaseUrl;

export default defineConfig({
  // Keep discovery scoped to the primary browser-e2e suite in this repository.
  testDir: resolve(repoRoot, "tests/e2e-browser"),
  testMatch: "**/*.spec.ts",
  testIgnore: process.env.PAPERCLIP_PLAYWRIGHT_AUTH_ACCESS_CONTROL === "0" ? "**/auth-access-control.spec.ts" : [],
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
      cwd: serverDir,
      command: "bun --preload ../../tests/e2e-browser/isolated-instance.ts src/index.ts",
      env: { DEPLOYMENT_MODE: deploymentMode, AUTH_RATE_LIMIT_MAX: "200", PORT: String(apiPort) },
      url: `${apiBaseUrl}/api/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      cwd: repoRoot,
      command: "pnpm --filter @paperclipai/ui dev",
      env: { API_PROXY_TARGET: apiBaseUrl, UI_DEV_PORT: String(uiPort) },
      url: uiBaseUrl,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
