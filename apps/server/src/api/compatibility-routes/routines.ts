/**
 * Routine CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { routineService } from "../../domain/services/routine-service.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";
import type { ServerTelemetry } from "../../telemetry.js";

export function routineRoutes(telemetry: ServerTelemetry) {
  const app = new Hono<AppEnv>();
  routineService.ensureRoutineSchedulingSchema();

  app.use("/*", companyScopeMiddleware());

  // GET / — list routines
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);
    const status = c.req.query("status");

    let query = "SELECT * FROM routines WHERE company_id = ?";
    const params: any[] = [companyId];

    if (status) {
      query += " AND status = ?";
      params.push(status);
    }

    query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params);
    return c.json(rows.map((r) => toJson(enrichRow(r, "routine"))));
  });

  // POST / — create routine
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    if (!body.title) {
      return httpError(c, 400, "VALIDATION", "title is required");
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO routines (id, company_id, project_id, goal_id, parent_issue_id, title, description, assignee_id, priority, status, concurrency_policy, catch_up_policy, variables, created_by_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      companyId,
      body.projectId ?? null,
      body.goalId ?? null,
      body.parentIssueId ?? null,
      body.title,
      body.description ?? null,
      body.assigneeId ?? null,
      body.priority ?? "medium",
      body.status ?? "active",
      body.concurrencyPolicy ?? "coalesce_if_active",
      body.catchUpPolicy ?? "skip_missed",
      body.variables ? JSON.stringify(body.variables) : "[]",
      actor.id,
      now,
      now
    );

    if (Array.isArray(body.triggers)) {
      for (const trigger of body.triggers) {
        const triggerType = trigger.type ?? trigger.kind;
        if (!triggerType) continue;
        const created = routineService.addTrigger(companyId, id, {
          type: triggerType,
          label: trigger.label,
          enabled: trigger.enabled,
          cronExpression: trigger.cronExpression,
          timezone: trigger.timezone,
          publicTriggerId: trigger.publicTriggerId,
          publicId: trigger.publicId,
          signingMode: trigger.signingMode,
          signingSecret: trigger.signingSecret,
          replayWindowSec: trigger.replayWindowSec,
        });
        if (triggerType === "schedule") {
          await routineService.syncGatewayCronForTrigger(created.id);
        }
      }
    }

    const row = db.prepare("SELECT * FROM routines WHERE id = ?").get(id);
    await telemetry.trackRoutineCreated();
    return c.json(toJson(enrichRow(row, "routine")), 201);
  });

  // GET /:id/runs — list routine runs with linked issues
  app.get("/:id/runs", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const { limit } = paginate(c);
    const db = getSqlite();
    const routine = db
      .prepare("SELECT id FROM routines WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!routine) {
      return httpError(c, 404, "NOT_FOUND", "Routine not found");
    }

    const rows = routineService.listRunsWithIssues(companyId, id, limit);
    return c.json(rows);
  });

  // GET /:id — get routine detail with triggers and recent runs
  app.get("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const row = db
      .prepare("SELECT * FROM routines WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Routine not found");
    }

    const triggers = db
      .prepare("SELECT * FROM routine_triggers WHERE routine_id = ? ORDER BY created_at ASC")
      .all(id);

    const recentRuns = routineService.listRunsWithIssues(companyId, id, 10);

    const result = toJson(enrichRow(row, "routine"));
    result.triggers = triggers.map((t) => toJson(enrichRow(t, "routineTrigger")));
    result.recentRuns = recentRuns.map((r) => toJson(enrichRow(r, "routineRun")));

    return c.json(result);
  });

  // PATCH /:id — update routine
  app.patch("/:id", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const existing = db
      .prepare("SELECT id FROM routines WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Routine not found");
    }

    const allowedFields: Record<string, string> = {
      title: "title",
      description: "description",
      assigneeId: "assignee_id",
      priority: "priority",
      status: "status",
      concurrencyPolicy: "concurrency_policy",
      catchUpPolicy: "catch_up_policy",
      projectId: "project_id",
      goalId: "goal_id",
      parentIssueId: "parent_issue_id",
    };
    const jsonFields: Record<string, string> = {
      variables: "variables",
    };

    const sets: string[] = [];
    const vals: any[] = [];
    for (const [camel, snake] of Object.entries(allowedFields)) {
      if (camel in body) {
        sets.push(`${snake} = ?`);
        vals.push(body[camel]);
      }
    }
    for (const [camel, snake] of Object.entries(jsonFields)) {
      if (camel in body) {
        sets.push(`${snake} = ?`);
        vals.push(JSON.stringify(body[camel]));
      }
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    sets.push("updated_by_id = ?");
    vals.push(actor.id);
    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);

    db.prepare(`UPDATE routines SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
    await routineService.syncGatewayCronForRoutine(companyId, id);

    const row = db.prepare("SELECT * FROM routines WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "routine")));
  });

  // DELETE /:id — delete routine
  app.delete("/:id", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM routines WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Routine not found");
    }

    await routineService.removeGatewayCronForRoutine(companyId, id);
    db.prepare("DELETE FROM routines WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  // POST /:id/triggers — add trigger
  app.post("/:id/triggers", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const routineId = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const routine = db
      .prepare("SELECT id FROM routines WHERE id = ? AND company_id = ?")
      .get(routineId, companyId);
    if (!routine) {
      return httpError(c, 404, "NOT_FOUND", "Routine not found");
    }

    const triggerType = body.type ?? body.kind;
    if (!triggerType) {
      return httpError(c, 400, "VALIDATION", "type or kind is required");
    }

    const row = routineService.addTrigger(companyId, routineId, {
      type: triggerType,
      label: body.label,
      enabled: body.enabled,
      cronExpression: body.cronExpression,
      timezone: body.timezone,
      publicTriggerId: body.publicTriggerId,
      publicId: body.publicId,
      signingMode: body.signingMode,
      signingSecret: body.signingSecret,
      replayWindowSec: body.replayWindowSec,
    });
    if (triggerType === "schedule") {
      await routineService.syncGatewayCronForTrigger(row.id);
    }
    return c.json(toJson(enrichRow(row, "routineTrigger")), 201);
  });

  // PATCH /:id/triggers/:tid — update trigger
  app.patch("/:id/triggers/:tid", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const routineId = c.req.param("id") as string;
    const tid = c.req.param("tid") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare(
        "SELECT id FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?"
      )
      .get(tid, routineId, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Trigger not found");
    }

    const validFields = [
      "label",
      "type",
      "kind",
      "enabled",
      "cronExpression",
      "timezone",
      "publicTriggerId",
      "publicId",
      "signingMode",
      "signingSecret",
      "replayWindowSec",
      "secretId",
      "lastRotatedAt",
    ];
    const patch: Record<string, any> = {};
    for (const field of validFields) {
      if (field in body) patch[field] = body[field];
    }

    if (Object.keys(patch).length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    const row = routineService.updateTrigger(companyId, routineId, tid, patch);
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Trigger not found");
    }
    await routineService.syncGatewayCronForTrigger(tid);
    return c.json(toJson(enrichRow(row, "routineTrigger")));
  });

  // DELETE /:id/triggers/:tid — delete trigger
  app.delete("/:id/triggers/:tid", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const routineId = c.req.param("id") as string;
    const tid = c.req.param("tid") as string;
    const db = getSqlite();

    const existing = db
      .prepare(
        "SELECT id FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?"
      )
      .get(tid, routineId, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Trigger not found");
    }

    await routineService.removeGatewayCronForTrigger(tid);
    routineService.deleteTrigger(companyId, routineId, tid);
    return c.body(null, 204);
  });

  // POST /:id/triggers/:tid/rotate-secret — rotate webhook trigger secret
  app.post("/:id/triggers/:tid/rotate-secret", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const routineId = c.req.param("id") as string;
    const tid = c.req.param("tid") as string;
    const db = getSqlite();

    const existing = db
      .prepare(
        "SELECT id FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?",
      )
      .get(tid, routineId, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Trigger not found");
    }

    try {
      const rotated = routineService.rotateTriggerSecret(companyId, tid);
      if (!rotated) {
        return httpError(c, 404, "NOT_FOUND", "Trigger not found");
      }
      return c.json({
        trigger: toJson(enrichRow(rotated.trigger, "routineTrigger")),
        secretMaterial: {
          webhookUrl: `/api/webhooks/routines/${rotated.webhookPublicId}`,
          webhookSecret: rotated.signingSecret,
        },
      });
    } catch (error) {
      return httpError(
        c,
        400,
        "VALIDATION",
        error instanceof Error ? error.message : "Unable to rotate trigger secret",
      );
    }
  });

  // POST /:id/run — manual run
  app.post("/:id/run", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const routineId = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();

    const routine = db
      .prepare("SELECT * FROM routines WHERE id = ? AND company_id = ?")
      .get(routineId, companyId) as any;
    if (!routine) {
      return httpError(c, 404, "NOT_FOUND", "Routine not found");
    }
    if (routine.status !== "active") {
      return httpError(c, 400, "INVALID_STATE", "Routine must be active to run");
    }

    const source = body.source === "api" ? "api" : "manual";
    const result = routineService.dispatchRoutine({
      companyId,
      routineId,
      source,
      payload: body.payload ?? {},
      idempotencyKey: body.idempotencyKey ?? c.req.header("Idempotency-Key") ?? c.req.header("X-Idempotency-Key") ?? null,
      createdStatus: "pending",
    });
    return c.json(toJson(enrichRow(result.run, "routineRun")), 201);
  });

  return app;
}
