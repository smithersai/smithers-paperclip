/**
 * Activity domain service.
 *
 * Records and queries company-scoped activity events.
 * Projects from Smithers events where possible, maintains
 * compatibility activity rows where the UI needs custom filters.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, parseJson, nowEpoch } from "./helpers.js";
import { redactSensitiveFields } from "./redaction.js";

function db() {
  return getSqlite();
}

function hydrateEvent(row: Record<string, any>): Record<string, any> {
  const event = toCamel(row);
  event.details = redactSensitiveFields(parseJson(row.details) ?? {});
  return redactSensitiveFields(event);
}

export const activityService = {
  /** Record an activity event. */
  log(
    companyId: string,
    data: {
      actorType: string;
      actorId?: string;
      action: string;
      entityType: string;
      entityId: string;
      agentId?: string;
      runId?: string;
      details?: any;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();

    db()
      .prepare(
        `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id,
         agent_id, run_id, details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        data.actorType,
        data.actorId ?? null,
        data.action,
        data.entityType,
        data.entityId,
        data.agentId ?? null,
        data.runId ?? null,
        JSON.stringify(redactSensitiveFields(data.details ?? {})),
        now,
      );

    const row = db().prepare("SELECT * FROM activity_events WHERE id = ?").get(id) as Record<string, any>;
    return hydrateEvent(row);
  },

  /** List activity events for a company. */
  list(companyId: string, limit = 50, offset = 0) {
    const rows = db()
      .prepare(
        "SELECT * FROM activity_events WHERE company_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?",
      )
      .all(companyId, limit, offset) as Record<string, any>[];
    return rows.map(hydrateEvent);
  },
};
