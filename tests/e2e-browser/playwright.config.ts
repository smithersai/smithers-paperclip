import { defineConfig } from "@playwright/test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const configDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(configDir, "../..");
const serverDir = resolve(repoRoot, "server");
const uiDir = resolve(repoRoot, "ui/ui");
const workspaceUiDir = resolve(repoRoot, "ui");

const uiDevCommand =
  `cd ${JSON.stringify(uiDir)} && ` +
  // Prefer the requested nested UI package, but fall back to the workspace UI
  // when dependencies are installed only for the pnpm workspace package.
  `if [ -e node_modules/lexical/Lexical.mjs ]; then ` +
  `bun run dev -- --host 127.0.0.1 --port 5173 --strictPort; ` +
  `else cd ${JSON.stringify(workspaceUiDir)} && bun run dev -- --host 127.0.0.1 --port 5173 --strictPort; fi`;

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: "http://localhost:5173",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: `cd ${JSON.stringify(serverDir)} && INSTANCE_DIR=.paperclip-test bun src/index.ts`,
      url: "http://localhost:3100/api/health",
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command: uiDevCommand,
      url: "http://localhost:5173",
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
  ],
});
