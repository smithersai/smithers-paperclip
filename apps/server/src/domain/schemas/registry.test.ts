import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createProductSchemaRegistry, productSchemaTableNames } from "./registry.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("product schema registry bootstrap", () => {
  it("initializes product tables from the Smithers Zod registry", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "paperclip-product-schemas-"));
    tempDirs.push(tempDir);

    const dbPath = join(tempDir, "product-schemas.db");
    const registry = createProductSchemaRegistry(dbPath);

    const sqlite = new Database(dbPath);
    const tableRows = sqlite
      .query("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as { name: string }[];
    const tableNames = new Set(tableRows.map((row) => row.name));

    const expectedProductTables = productSchemaTableNames();
    expect(expectedProductTables.length).toBeGreaterThan(60);
    for (const table of expectedProductTables) {
      expect(tableNames.has(table), `Missing product schema table: ${table}`).toBe(true);
    }

    const runLogColumns = sqlite
      .query("PRAGMA table_info(run_log)")
      .all() as { name: string }[];
    const runLogColumnNames = new Set(runLogColumns.map((column) => column.name));
    expect(runLogColumnNames.has("run_id")).toBe(true);
    expect(runLogColumnNames.has("product_run_id")).toBe(true);

    sqlite.close();
    (registry as any).db?.$client?.close?.();
  });
});
