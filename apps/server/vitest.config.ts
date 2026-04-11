import { defineConfig } from "vitest/config";

export default defineConfig({
  ssr: {
    external: ["bun:sqlite"],
  },
  test: {
    include: ["src/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    server: {
      deps: {
        external: [/^bun:/],
        inline: [/smithers-orchestrator/, /zod/],
      },
    },
  },
});
