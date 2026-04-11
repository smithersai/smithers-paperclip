import { defineConfig } from "vitest/config";

export default defineConfig({
  ssr: {
    external: ["bun:sqlite"],
  },
  test: {
    include: ["e2e/**/*.test.ts", "apps/server/e2e/**/*.test.ts"],
    testTimeout: 30_000,
    fileParallelism: false,
    server: {
      deps: {
        external: [/^bun:/],
        inline: [/smithers-orchestrator/, /zod/],
      },
    },
  },
});
