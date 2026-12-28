import fs from "node:fs";
import type { PaperclipConfig } from "../config/schema.js";
import type { CheckResult } from "./index.js";
import { resolveRuntimeLikePath } from "./path-resolver.js";

type ClosableDb = {
  $client?: { end?: (options?: { timeout?: number }) => Promise<void> };
};

async function closeDb(db: unknown): Promise<void> {
  try {
    await (db as ClosableDb).$client?.end?.({ timeout: 5 });
  } catch {
    // Cleanup must not replace the result of the connection check.
  }
}

export async function databaseCheck(config: PaperclipConfig, configPath?: string): Promise<CheckResult> {
  if (config.database.mode === "postgres") {
    if (!config.database.connectionString) {
      return {
        name: "Database",
        status: "fail",
        message: "PostgreSQL mode selected but no connection string configured",
        canRepair: false,
        repairHint: "Run `paperclipai configure --section database`",
      };
    }

    try {
      const { createDb } = await import("@paperclipai/db");
      const db = createDb(config.database.connectionString);
      try {
        await db.execute("SELECT 1");
      } finally {
        await closeDb(db);
      }
      return {
        name: "Database",
        status: "pass",
        message: "PostgreSQL connection successful",
      };
    } catch (err) {
      return {
        name: "Database",
        status: "fail",
        message: `Cannot connect to PostgreSQL: ${err instanceof Error ? err.message : String(err)}`,
        canRepair: false,
        repairHint: "Check your connection string and ensure PostgreSQL is running",
      };
    }
  }

  if (config.database.mode === "embedded-postgres") {
    const dataDir = resolveRuntimeLikePath(config.database.embeddedPostgresDataDir, configPath);
    const reportedPath = dataDir;
    try {
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(reportedPath, { recursive: true });
      }
    } catch (err) {
      return {
        name: "Database",
        status: "fail",
        message: `Cannot create embedded PostgreSQL data directory ${dataDir}: ${err instanceof Error ? err.message : String(err)}`,
        canRepair: false,
        repairHint: "Check file permissions for database.embeddedPostgresDataDir",
      };
    }

    return {
      name: "Database",
      status: "pass",
      message: `Embedded PostgreSQL configured at ${dataDir} (port ${config.database.embeddedPostgresPort})`,
    };
  }

  return {
    name: "Database",
    status: "fail",
    message: `Unknown database mode: ${String(config.database.mode)}`,
    canRepair: false,
    repairHint: "Run `paperclipai configure --section database`",
  };
}
