import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  addAllowedHostname,
  createDatabaseBackup,
  exportEnvironment,
  listAllowedHostnames,
  removeAllowedHostname,
  resolveRuntimePaths,
  restoreDatabaseBackup,
} from "./runtime-ops.js";
import { writeRuntimeEnv } from "../runtime-env.js";

describe("CLI runtime ops", () => {
  const workdirs: string[] = [];

  afterEach(() => {
    while (workdirs.length > 0) {
      const dir = workdirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates and restores backup directories for product and Smithers DBs", () => {
    const cwd = mkdtempSync(join(tmpdir(), "paperclip-runtime-ops-"));
    workdirs.push(cwd);
    const env = {
      ...process.env,
      INSTANCE_DIR: join(cwd, "instance"),
      DEPLOYMENT_MODE: "authenticated",
      EXPOSURE: "private",
    };
    const paths = resolveRuntimePaths(env, { cwd });

    writeFileSync(paths.productDbPath, "product-db");
    writeFileSync(paths.smithersDbPath, "smithers-db");
    writeFileSync(`${paths.productDbPath}-wal`, "wal");
    writeRuntimeEnv(paths.config.instanceDir, {
      PRIVATE_HOST_ALLOWLIST: "foo.local",
      EXTERNAL_SECRET_KEY: "super-secret-key",
    });

    const backup = createDatabaseBackup(paths);
    expect(backup.copiedFiles.length).toBeGreaterThanOrEqual(3);
    expect(readFileSync(join(backup.backupPath, "paperclip.db"), "utf8")).toBe("product-db");
    expect(readFileSync(join(backup.backupPath, "smithers.db"), "utf8")).toBe("smithers-db");

    rmSync(paths.productDbPath, { force: true });
    rmSync(paths.smithersDbPath, { force: true });
    rmSync(`${paths.productDbPath}-wal`, { force: true });

    const restored = restoreDatabaseBackup(backup.backupPath, paths, { force: true });
    expect(restored.restoredFiles).toContain(paths.productDbPath);
    expect(restored.restoredFiles).toContain(paths.smithersDbPath);
    expect(readFileSync(paths.productDbPath, "utf8")).toBe("product-db");
    expect(readFileSync(paths.smithersDbPath, "utf8")).toBe("smithers-db");
  });

  it("exports environment variables with secret redaction by default", () => {
    const cwd = mkdtempSync(join(tmpdir(), "paperclip-runtime-ops-env-"));
    workdirs.push(cwd);
    const env = {
      ...process.env,
      INSTANCE_DIR: join(cwd, "instance"),
    };
    const paths = resolveRuntimePaths(env, { cwd });
    writeRuntimeEnv(paths.config.instanceDir, {
      EXTERNAL_SECRET_KEY: "do-not-print",
      PRIVATE_HOST_ALLOWLIST: "api.local",
    });

    const redacted = exportEnvironment(paths);
    expect(redacted).toContain("EXTERNAL_SECRET_KEY=[REDACTED]");
    expect(redacted).toContain("PRIVATE_HOST_ALLOWLIST=api.local");

    const raw = exportEnvironment(paths, { redactSecrets: false });
    expect(raw).toContain("EXTERNAL_SECRET_KEY=do-not-print");
  });

  it("manages allowed hostnames in runtime env", () => {
    const cwd = mkdtempSync(join(tmpdir(), "paperclip-runtime-ops-hostnames-"));
    workdirs.push(cwd);
    const env = {
      ...process.env,
      INSTANCE_DIR: join(cwd, "instance"),
    };
    const paths = resolveRuntimePaths(env, { cwd });

    expect(listAllowedHostnames(paths)).toEqual([]);
    expect(addAllowedHostname(paths, "http://api.internal:3100")).toEqual(["api.internal"]);
    expect(addAllowedHostname(paths, "api.internal")).toEqual(["api.internal"]);
    expect(addAllowedHostname(paths, "corp.local")).toEqual(["api.internal", "corp.local"]);
    expect(removeAllowedHostname(paths, "api.internal")).toEqual(["corp.local"]);
  });
});
