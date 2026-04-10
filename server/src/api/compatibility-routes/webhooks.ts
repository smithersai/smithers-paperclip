/**
 * Webhook routes for routine triggers.
 */

import { Hono } from "hono";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { routineService } from "../../domain/services/routine-service.js";
import { toJson, enrichRow, httpError, nowEpoch } from "../helpers.js";
import type { AppEnv } from "../types.js";

export function webhookRoutes() {
  const app = new Hono<AppEnv>();
  routineService.ensureRoutineSchedulingSchema();

  // POST /webhooks/routines/:publicTriggerId — fire a routine webhook
  app.post("/webhooks/routines/:publicTriggerId", async (c) => {
    const publicTriggerId = c.req.param("publicTriggerId") as string;
    const db = getSqlite();
    const rawBody = await c.req.text();

    // Look up the trigger by public_trigger_id or public_id
    const trigger = db
      .prepare(
        "SELECT * FROM routine_triggers WHERE public_trigger_id = ? OR public_id = ?"
      )
      .get(publicTriggerId, publicTriggerId) as any;
    if (!trigger) {
      return httpError(c, 404, "NOT_FOUND", "Webhook trigger not found");
    }
    if ((trigger.type ?? trigger.kind) !== "webhook") {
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
    const signingMode = trigger.signing_mode ?? "none";
    if (signingMode && signingMode !== "none") {
      const isValid = validateWebhookSignature(c, signingMode, trigger.signing_secret ?? trigger.secret_id, rawBody);
      if (!isValid) {
        return httpError(c, 403, "INVALID_SIGNATURE", "Webhook signature validation failed");
      }
    }

    // Get request payload
    let payload: Record<string, any> = {};
    try {
      const contentType = c.req.header("Content-Type") ?? "";
      if (contentType.includes("application/json")) {
        payload = rawBody ? JSON.parse(rawBody) : {};
      } else if (rawBody) {
        payload = { body: rawBody };
      }
    } catch {
      // Non-JSON payload is acceptable
    }

    const now = nowEpoch();
    const result = routineService.dispatchRoutine({
      companyId: routine.company_id,
      routineId: routine.id,
      triggerId: trigger.id,
      source: "webhook",
      payload,
      idempotencyKey: c.req.header("Idempotency-Key") ?? c.req.header("X-Idempotency-Key") ?? null,
    });
    routineService.markTriggerFired(
      trigger.id,
      result.skipped ? "skipped" : result.coalesced ? "coalesced" : "fired",
      now,
    );

    return c.json(toJson(enrichRow(result.run, "routineRun")), 201);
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
    return safeCompare(token, secret);
  }

  if (mode === "hmac_sha256") {
    const signature =
      c.req.header("X-Signature-256") ??
      c.req.header("X-Smithers-Signature-256") ??
      c.req.header("X-Hub-Signature-256") ??
      "";
    return validateHmac(signature, secret, rawBody);
  }

  if (mode === "github_hmac") {
    const signature = c.req.header("X-Hub-Signature-256") ?? "";
    return validateHmac(signature, secret, rawBody);
  }

  return false;
}

function validateHmac(signature: string, secret: string, rawBody: string): boolean {
  const expectedHex = createHmac("sha256", secret).update(rawBody).digest("hex");
  const normalized = signature.startsWith("sha256=") ? signature.slice("sha256=".length) : signature;
  return safeCompare(normalized, expectedHex);
}

function safeCompare(actual: string, expected: string): boolean {
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(actualBuffer, expectedBuffer);
}
