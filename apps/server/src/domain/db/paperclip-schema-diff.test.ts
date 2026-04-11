import { afterEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closeDatabase, initDatabase } from "./client.js";
import { migrateDatabase } from "./migrate.js";

function expectedPaperclipTables(): string[] {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(testDir, "../../../../..");
  const schemaDir = path.resolve(repoRoot, "packages/db/src/schema");
  const tableNames = new Set<string>();
  const tablePattern = /pgTable\(\s*"([a-z0-9_]+)"/g;

  for (const fileName of readdirSync(schemaDir).filter((entry) => entry.endsWith(".ts"))) {
    const content = readFileSync(path.resolve(schemaDir, fileName), "utf8");
    let match: RegExpExecArray | null = null;
    while (true) {
      match = tablePattern.exec(content);
      if (!match) break;
      tableNames.add(match[1]);
    }
  }

  return [...tableNames].sort((a, b) => a.localeCompare(b));
}

describe("paperclip schema diff coverage", () => {
  afterEach(() => {
    closeDatabase();
  });

  it("covers every paperclip table name with a table or compatibility view", async () => {
    const db = initDatabase({ path: ":memory:" });
    await migrateDatabase(db);

    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
      .all() as { name: string }[];
    const actual = new Set(rows.map((row) => row.name));
    const expected = expectedPaperclipTables();
    const missing = expected.filter((tableName) => !actual.has(tableName));

    expect(missing, "Missing Paperclip table names in sqlite compatibility schema").toEqual([]);
  });
});
