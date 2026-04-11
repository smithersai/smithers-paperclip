import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const THIS_FILE = fileURLToPath(import.meta.url);
const DB_SRC_DIR = path.dirname(THIS_FILE);
const REPO_ROOT = path.resolve(DB_SRC_DIR, "../../..");

const LOCAL_DB_SRC = path.resolve(REPO_ROOT, "packages/db/src");
const REFERENCE_DB_SRC = path.resolve(REPO_ROOT, "paperclip/packages/db/src");

function assertReferenceSnapshotExists() {
  if (!existsSync(REFERENCE_DB_SRC)) {
    throw new Error(
      `Reference Paperclip DB package was not found at ${REFERENCE_DB_SRC}. ` +
        "This parity suite requires the embedded paperclip snapshot.",
    );
  }
}

function listSqlMigrations(dbSrcDir: string): string[] {
  const migrationsDir = path.resolve(dbSrcDir, "migrations");
  return readdirSync(migrationsDir)
    .filter((entry) => entry.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
}

function listSchemaFiles(dbSrcDir: string): string[] {
  const schemaDir = path.resolve(dbSrcDir, "schema");
  return readdirSync(schemaDir)
    .filter((entry) => entry.endsWith(".ts") && entry !== "index.ts")
    .sort((a, b) => a.localeCompare(b));
}

function extractPgTableNames(content: string): string[] {
  const names = new Set<string>();
  const pattern = /pgTable\(\s*"([a-z0-9_]+)"/g;
  let match: RegExpExecArray | null = null;

  while (true) {
    match = pattern.exec(content);
    if (!match) break;
    names.add(match[1]);
  }

  return [...names].sort((a, b) => a.localeCompare(b));
}

function extractIndexNamesFromSql(content: string): string[] {
  const names = new Set<string>();
  const pattern = /CREATE\s+(?:UNIQUE\s+)?INDEX(?:\s+IF\s+NOT\s+EXISTS)?\s+(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/gi;
  let match: RegExpExecArray | null = null;

  while (true) {
    match = pattern.exec(content);
    if (!match) break;
    const name = (match[1] ?? match[2] ?? "").trim();
    if (name.length > 0) names.add(name);
  }

  return [...names].sort((a, b) => a.localeCompare(b));
}

function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function diffStrings(expected: string[], actual: string[]) {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  const missing = expected.filter((entry) => !actualSet.has(entry));
  const extra = actual.filter((entry) => !expectedSet.has(entry));
  return { missing, extra };
}

describe("db package parity against paperclip snapshot", () => {
  it("keeps migration file inventory and contents in sync", () => {
    assertReferenceSnapshotExists();

    const referenceMigrations = listSqlMigrations(REFERENCE_DB_SRC);
    const localMigrations = listSqlMigrations(LOCAL_DB_SRC);
    const { missing, extra } = diffStrings(referenceMigrations, localMigrations);

    expect(missing, "Missing migration files compared to paperclip reference").toEqual([]);
    expect(extra, "Unexpected local migration files not present in paperclip reference").toEqual([]);

    const changedMigrations: string[] = [];
    for (const migrationFile of referenceMigrations) {
      const referenceContent = readFileSync(
        path.resolve(REFERENCE_DB_SRC, "migrations", migrationFile),
        "utf8",
      );
      const localContent = readFileSync(
        path.resolve(LOCAL_DB_SRC, "migrations", migrationFile),
        "utf8",
      );
      if (sha256(referenceContent) !== sha256(localContent)) {
        changedMigrations.push(migrationFile);
      }
    }

    expect(changedMigrations, "Migration SQL files diverged from paperclip reference").toEqual([]);
  });

  it("keeps schema table inventory in sync", () => {
    assertReferenceSnapshotExists();

    const referenceSchemaFiles = listSchemaFiles(REFERENCE_DB_SRC);
    const localSchemaFiles = listSchemaFiles(LOCAL_DB_SRC);

    const referenceTables = new Set<string>();
    const localTables = new Set<string>();

    for (const schemaFile of referenceSchemaFiles) {
      const content = readFileSync(path.resolve(REFERENCE_DB_SRC, "schema", schemaFile), "utf8");
      for (const tableName of extractPgTableNames(content)) referenceTables.add(tableName);
    }
    for (const schemaFile of localSchemaFiles) {
      const content = readFileSync(path.resolve(LOCAL_DB_SRC, "schema", schemaFile), "utf8");
      for (const tableName of extractPgTableNames(content)) localTables.add(tableName);
    }

    const { missing, extra } = diffStrings(
      [...referenceTables].sort((a, b) => a.localeCompare(b)),
      [...localTables].sort((a, b) => a.localeCompare(b)),
    );

    expect(missing, "Missing schema tables compared to paperclip reference").toEqual([]);
    expect(extra, "Unexpected extra schema tables not present in paperclip reference").toEqual([]);
  });

  it("keeps migration index inventory in sync", () => {
    assertReferenceSnapshotExists();

    const referenceMigrations = listSqlMigrations(REFERENCE_DB_SRC);
    const localMigrations = listSqlMigrations(LOCAL_DB_SRC);
    const referenceIndexes = new Set<string>();
    const localIndexes = new Set<string>();

    for (const migrationFile of referenceMigrations) {
      const content = readFileSync(path.resolve(REFERENCE_DB_SRC, "migrations", migrationFile), "utf8");
      for (const indexName of extractIndexNamesFromSql(content)) referenceIndexes.add(indexName);
    }

    for (const migrationFile of localMigrations) {
      const content = readFileSync(path.resolve(LOCAL_DB_SRC, "migrations", migrationFile), "utf8");
      for (const indexName of extractIndexNamesFromSql(content)) localIndexes.add(indexName);
    }

    const { missing, extra } = diffStrings(
      [...referenceIndexes].sort((a, b) => a.localeCompare(b)),
      [...localIndexes].sort((a, b) => a.localeCompare(b)),
    );

    expect(missing, "Missing migration indexes compared to paperclip reference").toEqual([]);
    expect(extra, "Unexpected extra migration indexes not present in paperclip reference").toEqual([]);
  });
});
