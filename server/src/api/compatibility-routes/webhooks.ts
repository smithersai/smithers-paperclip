/**
 * Webhook routes for routine triggers.
 */

import { Hono } from "hono";
import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, nowEpoch } from "../helpers.js";
import type { AppEnv } from "../types.js";

export function webhookRoutes() {
  const app = new Hono<AppEnv>();

  // POST /webhooks/routines/:publicTriggerId — fire a routine webhook
  app.post("/webhooks/routines/:publicTriggerId", async (c) => {
    const publicTriggerId = c.req.param("publicTriggerId");
    const db = getSqlite();

    // Look up the trigger by public_trigger_id or public_id
    const trigger = db
      .prepare(
        "SELECT * FROM routine_triggers WHERE public_trigger_id = ? OR public_id = ?"
      )
      .get(publicTriggerId, publicTriggerId) as any;
    if (!trigger) {
      return httpError(c, 404, "NOT_FOUND", "Webhook trigger not found");
    }

    // Check trigger is enabled
    if (trigger.enabled === 0) {
      return httpError(c, 400, "DISABLED", "This webhook trigger is disabled");
    }

    // Look up the routine
    const routine = db
      .prepare("SELECT * FROM routines WHERE id = ?")
      .get(trigger.routine_id) as any;
    if (!routine || routine.status !== "active") {
      return httpError(c, 400, "INVALID_STATE", "Routine is not active");
    }

    // Validate signing if configured
    const signingMode = trigger.signing_mode;
    if (signingMode && signingMode !== "none") {
      const rawBody = await c.req.text();
      const isValid = validateWebhookSignature(c, signingMode, trigger.signing_secret ?? trigger.secret_id, rawBody);
      if (!isValid) {
        return httpError(c, 401, "INVALID_SIGNATURE", "Webhook signature validation failed");
      }
    }

    // Get request payload
    let payload: Record<string, any> = {};
    try {
      const contentType = c.req.header("Content-Type") ?? "";
      if (contentType.includes("application/json")) {
        payload = await c.req.json();
      }
    } catch {
      // Non-JSON payload is acceptable
    }

    const now = nowEpoch();
    const runId = randomUUID();

    // Create routine run
    db.prepare(
      `INSERT INTO routine_runs (id, routine_id, company_id, trigger_id, source, status, trigger_payload, triggered_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'webhook', 'received', ?, ?, ?, ?)`
    ).run(
      runId,
      routine.id,
      routine.company_id,
      trigger.id,
      JSON.stringify(payload),
      now,
      now,
      now
    );

    // Update trigger last_fired_at
    db.prepare(
      "UPDATE routine_triggers SET last_fired_at = ?, updated_at = ? WHERE id = ?"
    ).run(now, now, trigger.id);

    // Update routine last_triggered_at
    db.prepare(
      "UPDATE routines SET last_triggered_at = ?, last_enqueued_at = ?, updated_at = ? WHERE id = ?"
    ).run(now, now, now, routine.id);

    const row = db.prepare("SELECT * FROM routine_runs WHERE id = ?").get(runId);
    return c.json({ data: toJson(enrichRow(row)) }, 201);
  });

  return app;
}

/** Validate webhook signature based on signing mode. */
function validateWebhookSignature(
  c: any,
  mode: string,
  secret: string | null,
  rawBody: string
): boolean {
  if (!secret) return false;

  if (mode === "bearer") {
    const authHeader = c.req.header("Authorization") ?? "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    return token === secret;
  }

  if (mode === "hmac_sha256") {
    const signature = c.req.header("X-Signature-256") ?? c.req.header("X-Hub-Signature-256") ?? "";
    const expected = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
    try {
      return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
    } catch {
      return false;
    }
  }

  if (mode === "github_hmac") {
    const signature = c.req.header("X-Hub-Signature-256") ?? "";
    const expected = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
    try {
      return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
    } catch {
      return false;
    }
  }

  return false;
}
