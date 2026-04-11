/**
 * Database client.
 *
 * Uses Bun's built-in SQLite for zero-dependency local persistence.
 */

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

let _db: Database | null = null;

export interface DbOptions {
  /** Path to SQLite file, or ":memory:" for in-memory */
  path: string;
}

export function initDatabase(opts: DbOptions): Database {
  if (_db) return _db;

  if (opts.path !== ":memory:") {
    mkdirSync(dirname(opts.path), { recursive: true });
  }

  _db = new Database(opts.path);

  // Performance pragmas
  _db.exec("PRAGMA journal_mode = WAL");
  _db.exec("PRAGMA synchronous = NORMAL");
  _db.exec("PRAGMA foreign_keys = ON");
  _db.exec("PRAGMA busy_timeout = 5000");

  return _db;
}

export function getDb(): Database {
  if (!_db) throw new Error("Database not initialized. Call initDatabase() first.");
  return _db;
}

/** Alias for getDb() — used by services and routes */
export function getSqlite(): Database {
  return getDb();
}

export function closeDatabase() {
  if (_db) {
    _db.close();
    _db = null;
  }
}

export type AppDatabase = Database;
