/**
 * Instance settings routes.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { httpError, nowEpoch } from "../helpers.js";
import { requireBoard, type Actor } from "../middleware/auth.js";
import type { AppEnv } from "../types.js";

const DEFAULT_FEEDBACK_SHARING_PREFERENCE = "prompt";
const DEFAULT_BACKUP_RETENTION = {
  dailyDays: 7,
  weeklyWeeks: 4,
  monthlyMonths: 1,
};

export function settingsRoutes() {
  const app = new Hono<AppEnv>();

  // Instance settings were reachable without an actor; only board users may read or mutate them.
  app.use("*", requireBoard());

  // GET /settings — get all instance settings
  app.get("/settings", (c) => {
    const db = getSqlite();

    const rows = db.prepare("SELECT * FROM instance_settings ORDER BY key ASC").all() as {
      key: string;
      value: string;
      updated_at: number;
    }[];

    // Convert to key-value map
    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json(settings);
  });

  // PATCH /settings — update instance settings
  app.patch("/settings", async (c) => {
    const accessError = requireInstanceAdminWriteAccess(c);
    if (accessError) return accessError;

    const body = await c.req.json();
    const db = getSqlite();

    if (typeof body !== "object" || body === null) {
      return httpError(c, 400, "VALIDATION", "Request body must be an object of key-value pairs");
    }

    const now = nowEpoch();

    const upsert = db.prepare(
      `INSERT INTO instance_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    );

    const patch = normalizeIncomingGeneralPatch(body as Record<string, unknown>);
    const updateMany = db.transaction((entries: [string, any][]) => {
      for (const [key, value] of entries) {
        const serialized = typeof value === "string" ? value : JSON.stringify(value);
        upsert.run(key, serialized, now);
      }
    });

    updateMany(Object.entries(patch));

    // Return updated settings
    const rows = db.prepare("SELECT * FROM instance_settings ORDER BY key ASC").all() as {
      key: string;
      value: string;
      updated_at: number;
    }[];

    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json(settings);
  });

  // GET /settings/general — get general settings
  app.get("/settings/general", (c) => {
    const db = getSqlite();

    const generalKeys = [
      "instance_name",
      "instance_url",
      "default_language",
      "timezone",
      "theme",
      "telemetry_enabled",
      "auto_update_enabled",
      "censor_username_in_logs",
      "keyboard_shortcuts",
      "feedback_data_sharing_preference",
      "backup_retention",
    ];

    const placeholders = generalKeys.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM instance_settings WHERE key IN (${placeholders}) ORDER BY key ASC`
      )
      .all(...generalKeys) as { key: string; value: string; updated_at: number }[];

    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json(normalizeGeneralSettings(settings));
  });

  // PATCH /settings/general — update general settings
  app.patch("/settings/general", async (c) => {
    const accessError = requireInstanceAdminWriteAccess(c);
    if (accessError) return accessError;

    const body = await c.req.json();
    const db = getSqlite();

    if (typeof body !== "object" || body === null) {
      return httpError(c, 400, "VALIDATION", "Request body must be an object of key-value pairs");
    }

    const now = nowEpoch();

    const upsert = db.prepare(
      `INSERT INTO instance_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    );

    const updateMany = db.transaction((entries: [string, any][]) => {
      for (const [key, value] of entries) {
        const serialized = typeof value === "string" ? value : JSON.stringify(value);
        upsert.run(key, serialized, now);
      }
    });

    updateMany(Object.entries(body));

    // Return updated general settings
    const generalKeys = [
      "instance_name",
      "instance_url",
      "default_language",
      "timezone",
      "theme",
      "telemetry_enabled",
      "auto_update_enabled",
      "censor_username_in_logs",
      "keyboard_shortcuts",
      "feedback_data_sharing_preference",
      "backup_retention",
    ];

    const placeholders = generalKeys.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM instance_settings WHERE key IN (${placeholders}) ORDER BY key ASC`
      )
      .all(...generalKeys) as { key: string; value: string; updated_at: number }[];

    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json(normalizeGeneralSettings(settings));
  });

  // GET /settings/experimental — get experimental settings
  app.get("/settings/experimental", (c) => {
    const db = getSqlite();

    const experimentalKeys = [
      "experimental_agent_autonomy",
      "experimental_multi_agent",
      "experimental_code_execution",
      "experimental_plugin_system",
      "experimental_mcp_enabled",
      "experimental_worktrees",
    ];

    const placeholders = experimentalKeys.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM instance_settings WHERE key IN (${placeholders}) ORDER BY key ASC`
      )
      .all(...experimentalKeys) as { key: string; value: string; updated_at: number }[];

    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json(settings);
  });

  // PATCH /settings/experimental — update experimental settings
  app.patch("/settings/experimental", async (c) => {
    const accessError = requireInstanceAdminWriteAccess(c);
    if (accessError) return accessError;

    const body = await c.req.json();
    const db = getSqlite();

    if (typeof body !== "object" || body === null) {
      return httpError(c, 400, "VALIDATION", "Request body must be an object of key-value pairs");
    }

    const now = nowEpoch();

    const upsert = db.prepare(
      `INSERT INTO instance_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    );

    const updateMany = db.transaction((entries: [string, any][]) => {
      for (const [key, value] of entries) {
        const serialized = typeof value === "string" ? value : JSON.stringify(value);
        upsert.run(key, serialized, now);
      }
    });

    updateMany(Object.entries(body));

    // Return updated experimental settings
    const experimentalKeys = [
      "experimental_agent_autonomy",
      "experimental_multi_agent",
      "experimental_code_execution",
      "experimental_plugin_system",
      "experimental_mcp_enabled",
      "experimental_worktrees",
    ];

    const placeholders = experimentalKeys.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM instance_settings WHERE key IN (${placeholders}) ORDER BY key ASC`
      )
      .all(...experimentalKeys) as { key: string; value: string; updated_at: number }[];

    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json(settings);
  });

  return app;
}

function normalizeIncomingGeneralPatch(body: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = { ...body };
  if ("keyboardShortcuts" in body && !("keyboard_shortcuts" in body)) {
    patch.keyboard_shortcuts = body.keyboardShortcuts;
  }
  if ("censorUsernameInLogs" in body && !("censor_username_in_logs" in body)) {
    patch.censor_username_in_logs = body.censorUsernameInLogs;
  }
  if ("feedbackDataSharingPreference" in body && !("feedback_data_sharing_preference" in body)) {
    patch.feedback_data_sharing_preference = body.feedbackDataSharingPreference;
  }
  if ("backupRetention" in body && !("backup_retention" in body)) {
    patch.backup_retention = body.backupRetention;
  }
  return patch;
}

function normalizeGeneralSettings(settings: Record<string, any>): Record<string, any> {
  const feedbackPreferenceRaw =
    settings.feedback_data_sharing_preference ?? settings.feedbackDataSharingPreference;
  const feedbackDataSharingPreference =
    feedbackPreferenceRaw === "allowed" || feedbackPreferenceRaw === "not_allowed" || feedbackPreferenceRaw === "prompt"
      ? feedbackPreferenceRaw
      : DEFAULT_FEEDBACK_SHARING_PREFERENCE;

  const backupRetentionRaw = settings.backup_retention ?? settings.backupRetention;
  const backupRetention =
    backupRetentionRaw && typeof backupRetentionRaw === "object"
      ? {
          dailyDays: Number((backupRetentionRaw as Record<string, unknown>).dailyDays ?? DEFAULT_BACKUP_RETENTION.dailyDays),
          weeklyWeeks: Number((backupRetentionRaw as Record<string, unknown>).weeklyWeeks ?? DEFAULT_BACKUP_RETENTION.weeklyWeeks),
          monthlyMonths: Number((backupRetentionRaw as Record<string, unknown>).monthlyMonths ?? DEFAULT_BACKUP_RETENTION.monthlyMonths),
        }
      : DEFAULT_BACKUP_RETENTION;

  const keyboardShortcuts = settings.keyboard_shortcuts === true || settings.keyboardShortcuts === true;
  const censorUsernameInLogs = settings.censor_username_in_logs === true || settings.censorUsernameInLogs === true;

  return {
    ...settings,
    keyboardShortcuts,
    keyboard_shortcuts: keyboardShortcuts,
    censorUsernameInLogs,
    censor_username_in_logs: censorUsernameInLogs,
    feedbackDataSharingPreference,
    feedback_data_sharing_preference: feedbackDataSharingPreference,
    backupRetention,
    backup_retention: backupRetention,
  };
}

function requireInstanceAdminWriteAccess(c: any) {
  const actor = c.get("actor") as Actor | undefined;
  if (!actor || actor.type !== "board") {
    return httpError(c, 401, "UNAUTHORIZED", "Board access required");
  }
  if (actor.id === "__local_board__" || actor.id === "__api_key__") {
    return null;
  }

  const db = getSqlite();
  const user = db
    .prepare("SELECT is_instance_admin FROM users WHERE id = ?")
    .get(actor.id) as { is_instance_admin: number } | undefined;
  if (!user?.is_instance_admin) {
    return httpError(c, 403, "FORBIDDEN", "Instance admin access required for settings updates");
  }
  return null;
}
