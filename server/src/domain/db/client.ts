/**
 * Database client.
 *
 * Creates and manages the SQLite database connection using Drizzle ORM.
 * Supports both local file-based and in-memory databases.
 */

import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

let _db: ReturnType<typeof drizzle> | null = null;
let _sqlite: Database.Database | null = null;

export interface DbOptions {
  /** Path to SQLite file, or ":memory:" for in-memory */
  path: string;
  /** Enable WAL mode for better concurrent reads (default true) */
  wal?: boolean;
}

export function initDatabase(opts: DbOptions) {
  if (_db) return _db;

  if (opts.path !== ":memory:") {
    mkdirSync(dirname(opts.path), { recursive: true });
  }

  _sqlite = new Database(opts.path);

  // Performance pragmas
  _sqlite.pragma("journal_mode = WAL");
  _sqlite.pragma("synchronous = NORMAL");
  _sqlite.pragma("foreign_keys = ON");
  _sqlite.pragma("busy_timeout = 5000");

  _db = drizzle(_sqlite);
  return _db;
}

export function getDb() {
  if (!_db) throw new Error("Database not initialized. Call initDatabase() first.");
  return _db;
}

export function getSqlite() {
  if (!_sqlite) throw new Error("Database not initialized. Call initDatabase() first.");
  return _sqlite;
}

export function closeDatabase() {
  if (_sqlite) {
    _sqlite.close();
    _sqlite = null;
    _db = null;
  }
}

export type AppDatabase = ReturnType<typeof drizzle>;
