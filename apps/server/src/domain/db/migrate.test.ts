import { afterEach, describe, expect, it } from "vitest";
import { closeDatabase, initDatabase } from "./client.js";
import {
  assertDatabaseSchemaCompatibility,
  databaseSchemaCompatibility,
  migrateDatabase,
} from "./migrate.js";

describe("database schema compatibility", () => {
  afterEach(() => {
    closeDatabase();
  });

  it("is compatible after migrations apply", async () => {
    const db = initDatabase({ path: ":memory:" });
    await migrateDatabase(db);
    const compatibility = databaseSchemaCompatibility(db);
    expect(compatibility.compatible).toBe(true);
    expect(compatibility.missingTables).toEqual([]);
    expect(() => assertDatabaseSchemaCompatibility(db)).not.toThrow();
  });

  it("reports missing tables when migrations are not applied", () => {
    const db = initDatabase({ path: ":memory:" });
    const compatibility = databaseSchemaCompatibility(db);
    expect(compatibility.compatible).toBe(false);
    expect(compatibility.missingTables.length).toBeGreaterThan(0);
    expect(() => assertDatabaseSchemaCompatibility(db)).toThrow(
      "Database schema is missing required tables",
    );
  });
});
