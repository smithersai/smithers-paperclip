/**
 * Instance settings domain service.
 *
 * Manages instance-level configuration: general settings,
 * experimental flags, runtime/plugin manager settings,
 * auth bootstrap state, and CLI auth.
 */

import { getSqlite } from "../db/client.js";
import { nowEpoch } from "./helpers.js";

function db() {
  return getSqlite();
}

export const instanceSettingsService = {
  /** Fetch an instance setting value. */
  get(key: string): string | null {
    const row = db()
      .prepare("SELECT value FROM instance_settings WHERE key = ?")
      .get(key) as { value: string } | undefined;
    return row?.value ?? null;
  },

  /** Persist an instance setting value. */
  set(key: string, value: string) {
    const now = nowEpoch();
    db()
      .prepare(
        `INSERT INTO instance_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, now);
  },

  /** Fetch all instance settings. */
  getAll(): Record<string, string> {
    const rows = db()
      .prepare("SELECT key, value FROM instance_settings ORDER BY key")
      .all() as { key: string; value: string }[];
    const result: Record<string, string> = {};
    for (const row of rows) {
      result[row.key] = row.value;
    }
    return result;
  },

  /** Update multiple instance settings. */
  updateBatch(settings: Record<string, string>) {
    const now = nowEpoch();
    const stmt = db().prepare(
      `INSERT INTO instance_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );

    const txn = db().transaction(() => {
      for (const [key, value] of Object.entries(settings)) {
        stmt.run(key, value, now);
      }
    });
    txn();
  },
};
