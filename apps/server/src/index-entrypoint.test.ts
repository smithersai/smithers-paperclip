import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const entryPoint = join(dirname(fileURLToPath(import.meta.url)), "index.ts");

describe("server entry point", () => {
  // An invalid value reaches the boolean parser and exits before opening a database or port.
  it.each([
    { mode: "http", args: [] as string[] },
    { mode: "mcp", args: ["--mcp"] },
  ])("parses MIGRATIONS_AUTO_APPLY when run directly in $mode mode", ({ args }) => {
    const instanceDir = mkdtempSync(join(tmpdir(), "paperclip-entrypoint-"));
    try {
      const result = spawnSync("bun", [entryPoint, ...args], {
        encoding: "utf8",
        timeout: 20_000,
        env: {
          ...process.env,
          INSTANCE_DIR: instanceDir,
          MIGRATIONS_AUTO_APPLY: "not-a-boolean",
        },
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("MIGRATIONS_AUTO_APPLY must be a boolean value");
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });
});
