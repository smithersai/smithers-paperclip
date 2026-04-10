import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  retries: 0,

  projects: [
    {
      name: "api",
      testMatch: "e2e/**/*.spec.ts",
      use: {
        baseURL: "http://localhost:3100",
        extraHTTPHeaders: {
          "Content-Type": "application/json",
        },
      },
    },
    {
      name: "browser",
      testMatch: "e2e-browser/**/*.spec.ts",
      use: {
        baseURL: "http://localhost:5173",
        viewport: { width: 1280, height: 900 },
      },
    },
  ],

  // Browser tests need both the Bun API server and the Vite UI dev server.
  webServer: [
    {
      command: "cd server && bun src/index.ts",
      port: 3100,
      reuseExistingServer: !process.env.CI,
      timeout: 15_000,
      env: {
        INSTANCE_DIR: ".paperclip-test",
      },
    },
    {
      command: "pnpm --filter @paperclipai/ui dev -- --host 127.0.0.1",
      port: 5173,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
  ],
});
