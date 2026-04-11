import type { Database } from "bun:sqlite";

function ensureTable(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workflow_task_idempotency (
      key TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    )
  `);
}

export function claimWorkflowTaskKey(db: Database, key: string): boolean {
  ensureTable(db);
  const result = db
    .prepare("INSERT OR IGNORE INTO workflow_task_idempotency (key, created_at) VALUES (?, ?)")
    .run(key, Math.floor(Date.now() / 1000));
  return result.changes > 0;
}

export function withWorkflowTaskIdempotency<T>(
  db: Database,
  key: string,
  action: () => T,
): { created: boolean; value: T | null } {
  if (!claimWorkflowTaskKey(db, key)) {
    return { created: false, value: null };
  }

  try {
    return { created: true, value: action() };
  } catch (error) {
    // Roll back claim so the task can retry safely.
    db.prepare("DELETE FROM workflow_task_idempotency WHERE key = ?").run(key);
    throw error;
  }
}
