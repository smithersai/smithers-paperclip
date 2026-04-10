import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: "http://localhost:3100",
    extraHTTPHeaders: {
      "Content-Type": "application/json",
    },
  },
  // Start the server before tests — zero mocks, real database
  webServer: {
    command: "cd server && bun src/index.ts",
    port: 3100,
    reuseExistingServer: false,
    timeout: 15_000,
    env: {
      INSTANCE_DIR: ".paperclip-test",
    },
  },
});
