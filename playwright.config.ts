import { defineConfig } from "@playwright/test";

const browserE2EFlag = "PAPERCLIP_PLAYWRIGHT_BROWSER_E2E";
const authAccessControlFlag = "PAPERCLIP_PLAYWRIGHT_AUTH_ACCESS_CONTROL";
const runningBrowserE2EFromArgs = process.argv.some((arg) => arg.includes("tests/e2e-browser/"));
const runningAuthAccessControlFromArgs = process.argv.some((arg) => arg.includes("auth-access-control.spec.ts"));
if (runningBrowserE2EFromArgs) {
  process.env[browserE2EFlag] = "1";
}
if (runningAuthAccessControlFromArgs) {
  process.env[authAccessControlFlag] = "1";
}
const runningBrowserE2E = runningBrowserE2EFromArgs || process.env[browserE2EFlag] === "1";
const browserE2EConfig = runningBrowserE2E
  ? (await import("./tests/e2e-browser/playwright.config")).default
  : null;

export default runningBrowserE2E
  ? browserE2EConfig!
  : defineConfig({
    testDir: "./tests/e2e",
    timeout: 60_000,
    retries: 0,
    use: {
      baseURL: "http://localhost:3100",
      extraHTTPHeaders: {
        "Content-Type": "application/json",
      },
    },
    webServer: {
      command: "cd apps/server && bun src/index.ts",
      port: 3100,
      reuseExistingServer: !process.env.CI,
      timeout: 15_000,
      env: {
        INSTANCE_DIR: ".paperclip-test",
      },
    },
  });
