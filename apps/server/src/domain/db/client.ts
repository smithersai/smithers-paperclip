/**
 * Database client.
 *
 * Uses Bun's SQLite in Bun runtime and node:sqlite in Node runtime.
 */

import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";

export type SqliteStatement = {
  run: (...args: any[]) => any;
  get: (...args: any[]) => any;
  all: (...args: any[]) => any;
  [key: string]: any;
};

type SqliteDriver = {
  prepare: (sql: string) => SqliteStatement;
  exec: (sql: string) => any;
  transaction?: <TArgs extends any[], TResult>(
    fn: (...args: TArgs) => TResult
  ) => (...args: TArgs) => TResult;
  close: () => void;
  [key: string]: any;
};

export type AppDatabase = SqliteDriver & Required<Pick<SqliteDriver, "transaction">>;

type DatabaseConstructor = new (path: string) => SqliteDriver;

function resolveDatabaseConstructor(): DatabaseConstructor {
  const require = createRequire(import.meta.url);
  const bunSqliteSpecifier = ["bun", "sqlite"].join(":");
  const nodeSqliteSpecifier = ["node", "sqlite"].join(":");

  if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
    try {
      const module = require(bunSqliteSpecifier) as { Database?: DatabaseConstructor };
      if (typeof module.Database === "function") {
        return module.Database;
      }
    } catch {
      // Bun module unavailable in this runtime.
    }
  }

  try {
    const module = require(nodeSqliteSpecifier) as { DatabaseSync?: DatabaseConstructor };
    if (typeof module.DatabaseSync === "function") {
      return module.DatabaseSync as unknown as DatabaseConstructor;
    }
  } catch {
    // Node SQLite module unavailable in this runtime.
  }

  throw new Error("Unable to initialize SQLite database constructor");
}

const Database = resolveDatabaseConstructor();

let _db: AppDatabase | null = null;

export interface DbOptions {
  /** Path to SQLite file, or ":memory:" for in-memory */
  path: string;
}

export function initDatabase(opts: DbOptions): AppDatabase {
  if (_db) return _db;

  if (opts.path !== ":memory:") {
    mkdirSync(dirname(opts.path), { recursive: true });
  }

  const db = new Database(opts.path);
  ensureTransactionApi(db);
  _db = db;

  // Performance pragmas
  _db.exec("PRAGMA journal_mode = WAL");
  _db.exec("PRAGMA synchronous = NORMAL");
  _db.exec("PRAGMA foreign_keys = ON");
  _db.exec("PRAGMA busy_timeout = 5000");

  return _db;
}

function ensureTransactionApi(db: SqliteDriver): asserts db is AppDatabase {
  if (typeof db.transaction === "function") {
    return;
  }

  db.transaction = <TArgs extends any[], TResult>(
    fn: (...args: TArgs) => TResult
  ) => {
    return (...args: TArgs): TResult => {
      db.exec("BEGIN");
      try {
        const result = fn(...args);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Ignore rollback failures and rethrow original error.
        }
        throw error;
      }
    };
  };
}

export function getDb(): AppDatabase {
  if (!_db) throw new Error("Database not initialized. Call initDatabase() first.");
  return _db;
}

/** Alias for getDb() — used by services and routes */
export function getSqlite(): AppDatabase {
  return getDb();
}

export function closeDatabase() {
  if (_db) {
    _db.close();
    _db = null;
  }
}
