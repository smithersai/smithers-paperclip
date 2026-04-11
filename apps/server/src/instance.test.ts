import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_INSTANCE_DIR, resolveInstancePath } from "./instance.js";

describe("resolveInstancePath", () => {
  it("resolves relative instance paths from a provided cwd", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "paperclip-instance-"));
    try {
      const resolved = resolveInstancePath(
        { instanceDir: DEFAULT_INSTANCE_DIR },
        { cwd: tempRoot },
      );

      expect(resolved).toBe(join(tempRoot, DEFAULT_INSTANCE_DIR));
      expect(existsSync(join(resolved, "storage"))).toBe(true);
      expect(existsSync(join(resolved, "secrets"))).toBe(true);
      expect(existsSync(join(resolved, "workspaces"))).toBe(true);
      expect(existsSync(join(resolved, "plugins"))).toBe(true);
      expect(existsSync(join(resolved, "tmp"))).toBe(true);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("keeps absolute instance paths unchanged", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "paperclip-instance-abs-"));
    try {
      const absoluteInstanceDir = join(tempRoot, "instance", "a");
      const resolved = resolveInstancePath(
        { instanceDir: absoluteInstanceDir },
        { cwd: join(tempRoot, "unused") },
      );
      expect(resolved).toBe(absoluteInstanceDir);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
