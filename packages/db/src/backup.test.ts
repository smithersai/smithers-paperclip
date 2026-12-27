import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { runDatabaseBackup } = vi.hoisted(() => ({ runDatabaseBackup: vi.fn() }));

vi.mock("./backup-lib.js", () => ({
  runDatabaseBackup,
  formatDatabaseBackupResult: () => "backup.sql.gz",
}));

const ORIGINAL_CWD = process.cwd();
let tempDir: string;

function writeFile(filePath: string, contents: string) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "paperclip-db-backup-cli-"));
  process.chdir(tempDir);
  for (const key of ["DATABASE_URL", "PAPERCLIP_CONFIG", "PAPERCLIP_INSTANCE_ID"]) vi.stubEnv(key, "");
  vi.stubEnv("PAPERCLIP_HOME", path.join(tempDir, "home"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.resetModules();
  runDatabaseBackup.mockClear();
});

afterEach(() => {
  process.chdir(ORIGINAL_CWD);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("backup CLI", () => {
  it("uses PAPERCLIP_CONFIG and includes the migration journal", async () => {
    const configPath = path.join(tempDir, "instance", "config.json");
    const connectionString = "postgres://cfg-user:cfg-pass@db.example.com:5432/paperclip";
    const backupDir = path.join(tempDir, "backups");
    writeFile(
      configPath,
      JSON.stringify({ database: { mode: "postgres", connectionString, backup: { dir: backupDir } } }),
    );
    vi.stubEnv("PAPERCLIP_CONFIG", configPath);

    await import("./backup.js");

    expect(runDatabaseBackup).toHaveBeenCalledWith(
      expect.objectContaining({ connectionString, backupDir, includeMigrationJournal: true }),
    );
  });

  it("uses DATABASE_URL from the repo-local .paperclip/.env", async () => {
    const connectionString = "postgres://file-user:file-pass@db.example.com:6543/paperclip";
    writeFile(path.join(tempDir, ".paperclip", "config.json"), "{}");
    writeFile(path.join(tempDir, ".paperclip", ".env"), `DATABASE_URL="${connectionString}"\n`);

    await import("./backup.js");

    expect(runDatabaseBackup).toHaveBeenCalledWith(expect.objectContaining({ connectionString }));
  });

  it("follows a running embedded cluster on its actual port", async () => {
    const dataDir = path.join(tempDir, "cluster");
    const configPath = path.join(tempDir, "config.json");
    writeFile(configPath, JSON.stringify({
      database: { mode: "embedded-postgres", embeddedPostgresPort: 54329, embeddedPostgresDataDir: dataDir },
    }));
    writeFile(path.join(dataDir, "postmaster.pid"), `${process.pid}\n${dataDir}\n0\n55432\n`);
    vi.stubEnv("PAPERCLIP_CONFIG", configPath);

    await import("./backup.js");

    expect(runDatabaseBackup).toHaveBeenCalledWith(
      expect.objectContaining({ connectionString: "postgres://paperclip:paperclip@127.0.0.1:55432/paperclip" }),
    );
  });

  it("does not silently use default retention when DATABASE_URL overrides a malformed config", async () => {
    const configPath = path.join(tempDir, "config.json");
    writeFile(configPath, "{");
    vi.stubEnv("PAPERCLIP_CONFIG", configPath);
    vi.stubEnv("DATABASE_URL", "postgres://localhost/fixture");

    await expect(import("./backup.js")).rejects.toThrow("Failed to parse config");
    expect(runDatabaseBackup).not.toHaveBeenCalled();
  });

  it("reports a malformed config instead of falling back to defaults", async () => {
    const configPath = path.join(tempDir, "config.json");
    writeFile(configPath, "{");
    vi.stubEnv("PAPERCLIP_CONFIG", configPath);

    await expect(import("./backup.js")).rejects.toThrow("Failed to parse config");
    expect(runDatabaseBackup).not.toHaveBeenCalled();
  });
});
