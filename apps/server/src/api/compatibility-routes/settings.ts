/**
 * Instance settings routes.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { httpError, nowEpoch, slugify } from "../helpers.js";
import { requireBoard, type Actor } from "../middleware/auth.js";
import { isInstanceAdminUser } from "../access-control.js";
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

  // GET /scheduler-heartbeats — scheduler policy/state for active agents
  app.get("/scheduler-heartbeats", (c) => {
    const accessError = requireInstanceAdminReadAccess(c);
    if (accessError) return accessError;

    const rows = getSqlite()
      .prepare(
        `SELECT a.id, a.company_id, a.name, a.url_key, a.role, a.title, a.status, a.runtime_type, a.runtime_config, a.last_heartbeat_at,
                c.name AS company_name, c.issue_prefix AS company_issue_prefix
         FROM agents a
         INNER JOIN companies c ON c.id = a.company_id
         ORDER BY c.name ASC, a.name ASC`,
      )
      .all() as Array<Record<string, unknown>>;

    const items = rows
      .map((row) => {
        const policy = parseSchedulerHeartbeatPolicy(row.runtime_config);
        const status = typeof row.status === "string" ? row.status : "active";
        const statusEligible =
          status !== "paused"
          && status !== "terminated"
          && status !== "pending_approval";

        const name = typeof row.name === "string" ? row.name : "agent";
        const id = typeof row.id === "string" ? row.id : "";
        const urlKey = typeof row.url_key === "string" && row.url_key.trim().length > 0
          ? row.url_key
          : `${slugify(name) || "agent"}-${id.slice(0, 6)}`;
        const lastHeartbeatAt = Number(row.last_heartbeat_at);

        return {
          id,
          companyId: typeof row.company_id === "string" ? row.company_id : "",
          companyName: typeof row.company_name === "string" ? row.company_name : "",
          companyIssuePrefix:
            typeof row.company_issue_prefix === "string" ? row.company_issue_prefix : null,
          agentName: name,
          agentUrlKey: urlKey,
          role: typeof row.role === "string" ? row.role : "general",
          title: typeof row.title === "string" ? row.title : null,
          status,
          adapterType:
            typeof row.runtime_type === "string" ? row.runtime_type : "claude_local",
          intervalSec: policy.intervalSec,
          heartbeatEnabled: policy.enabled,
          schedulerActive: statusEligible && policy.enabled && policy.intervalSec > 0,
          lastHeartbeatAt:
            Number.isFinite(lastHeartbeatAt) && lastHeartbeatAt > 0
              ? new Date(lastHeartbeatAt * 1000).toISOString()
              : null,
        };
      })
      .filter((item) =>
        item.status !== "paused"
        && item.status !== "terminated"
        && item.status !== "pending_approval"
      )
      .sort((left, right) => {
        if (left.schedulerActive !== right.schedulerActive) {
          return left.schedulerActive ? -1 : 1;
        }
        const companyOrder = left.companyName.localeCompare(right.companyName);
        if (companyOrder !== 0) return companyOrder;
        return left.agentName.localeCompare(right.agentName);
      });

    return c.json(items);
  });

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

function parseBooleanLike(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
    return null;
  }
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") {
    return false;
  }
  return null;
}

function parseNumberLike(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function parseRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : null;
    } catch {
      return null;
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function parseSchedulerHeartbeatPolicy(runtimeConfig: unknown): { enabled: boolean; intervalSec: number } {
  const config = parseRecord(runtimeConfig) ?? {};
  const heartbeat = parseRecord(config.heartbeat) ?? {};
  return {
    enabled: parseBooleanLike(heartbeat.enabled) ?? false,
    intervalSec: Math.max(0, parseNumberLike(heartbeat.intervalSec) ?? 0),
  };
}

function requireInstanceAdminReadAccess(c: any) {
  const actor = c.get("actor") as Actor | undefined;
  if (!actor || actor.type !== "board") {
    return httpError(c, 401, "UNAUTHORIZED", "Board access required");
  }
  if (actor.id === "__local_board__" || actor.id === "__api_key__") {
    return null;
  }
  if (!actor.id || !isInstanceAdminUser(actor.id)) {
    return httpError(c, 403, "FORBIDDEN", "Instance admin access required");
  }
  return null;
}
