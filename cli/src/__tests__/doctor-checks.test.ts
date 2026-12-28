import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseCheck } from "../checks/database-check.js";
import { logCheck } from "../checks/log-check.js";
import { storageCheck } from "../checks/storage-check.js";
import type { PaperclipConfig } from "../config/schema.js";

const { createDbMock } = vi.hoisted(() => ({ createDbMock: vi.fn() }));

vi.mock("@paperclipai/db", () => ({ createDb: createDbMock }));

function partialConfig(config: unknown): PaperclipConfig {
  return config as PaperclipConfig;
}

describe("doctor directory checks", () => {
  let root = "";
  let blockedDir = "";

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "paperclip-doctor-checks-"));
    const regularFile = path.join(root, "regular-file");
    fs.writeFileSync(regularFile, "");
    blockedDir = path.join(regularFile, "child");
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("reports a failure when the log directory cannot be created", () => {
    const result = logCheck(partialConfig({ logging: { mode: "file", logDir: blockedDir } }));

    expect(result).toMatchObject({ name: "Log directory", status: "fail" });
    expect(result.repairHint).toBeTruthy();
  });

  it("reports a failure when the storage directory cannot be created", () => {
    const result = storageCheck(
      partialConfig({ storage: { provider: "local_disk", localDisk: { baseDir: blockedDir } } }),
    );

    expect(result).toMatchObject({ name: "Storage", status: "fail" });
    expect(result.repairHint).toBeTruthy();
  });

  it("reports a failure when the embedded database directory cannot be created", async () => {
    const result = await databaseCheck(
      partialConfig({
        database: {
          mode: "embedded-postgres",
          embeddedPostgresDataDir: blockedDir,
          embeddedPostgresPort: 54329,
        },
      }),
    );

    expect(result).toMatchObject({ name: "Database", status: "fail" });
    expect(result.repairHint).toBeTruthy();
  });
});

describe("PostgreSQL connection check", () => {
  const config = partialConfig({
    database: { mode: "postgres", connectionString: "postgres://localhost/paperclip" },
  });

  beforeEach(() => {
    createDbMock.mockReset();
  });

  it("closes the client after a successful query", async () => {
    const end = vi.fn().mockResolvedValue(undefined);
    createDbMock.mockReturnValue({ execute: vi.fn().mockResolvedValue([]), $client: { end } });

    expect((await databaseCheck(config)).status).toBe("pass");
    expect(end).toHaveBeenCalledOnce();
  });

  it("closes the client and keeps the query error after a failed query", async () => {
    const end = vi.fn().mockRejectedValue(new Error("close failed"));
    createDbMock.mockReturnValue({
      execute: vi.fn().mockRejectedValue(new Error("query failed")),
      $client: { end },
    });

    const result = await databaseCheck(config);

    expect(result.status).toBe("fail");
    expect(result.message).toContain("query failed");
    expect(end).toHaveBeenCalledOnce();
  });
});
