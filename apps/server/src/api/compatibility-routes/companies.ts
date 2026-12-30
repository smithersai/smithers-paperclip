/**
 * Company CRUD routes.
 */

import { Hono, type Context } from "hono";
import { companyPortabilityImportSchema } from "@paperclipai/shared";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch, canActorAccessCompany } from "../helpers.js";
import { upsertUserCompanyMembership } from "../access-control.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";
import { publishActivityLogged } from "../../events/live-events.js";
import { portabilityService } from "../../domain/services/portability-service.js";
import { companyPortabilityMarkdownService } from "../../domain/services/company-portability-markdown-service.js";

// A scoped import adds records to the selected company. Its name and settings stay intact.
async function importIntoCompany(c: Context<AppEnv>, operation: "preview" | "apply") {
  const companyId = c.get("companyId");
  const body = await c.req.json().catch(() => null);
  const parsed = companyPortabilityImportSchema.strict().safeParse(body);
  if (!parsed.success || parsed.data.target.mode !== "existing_company" || parsed.data.target.companyId !== companyId) {
    return httpError(c, 400, "VALIDATION", "Expected a company package targeting the company in the URL");
  }

  const input = parsed.data;
  if (operation === "preview") {
    const preview = companyPortabilityMarkdownService.previewImport(input);
    // Report the child-record merge separately from the global API's company action.
    if (preview.plan.companyAction === "update") preview.plan.companyAction = "none";
    return c.json(preview, preview.errors.length > 0 ? 400 : 200);
  }

  try {
    const result = companyPortabilityMarkdownService.importBundle(input);
    if (result.company.action === "updated") result.company.action = "unchanged";
    return c.json(result);
  } catch (error) {
    return httpError(c, 400, "VALIDATION", error instanceof Error ? error.message : "Import failed");
  }
}

export function companyRoutes() {
  const app = new Hono<AppEnv>();

  // GET / — list all companies (filtered by actor access)
  app.get("/", (c) => {
    const actor = c.get("actor") as Actor;
    if (!actor || actor.type === "none") {
      return httpError(c, 401, "UNAUTHORIZED", "Authentication required");
    }
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    let rows: any[];
    if (actor.type === "board" && actor.id === "__local_board__") {
      rows = db
        .prepare("SELECT * FROM companies ORDER BY created_at DESC LIMIT ? OFFSET ?")
        .all(limit, offset);
    } else {
      const placeholders = actor.companyIds.map(() => "?").join(",");
      if (actor.companyIds.length === 0) {
        rows = [];
      } else {
        rows = db
          .prepare(
            `SELECT * FROM companies WHERE id IN (${placeholders}) ORDER BY created_at DESC LIMIT ? OFFSET ?`
          )
          .all(...actor.companyIds, limit, offset);
      }
    }

    return c.json(rows.map((r) => toJson(enrichRow(r, "company"))));
  });

  // POST / — create company
  app.post("/", async (c) => {
    const body = await c.req.json();
    if (!body.name) {
      return httpError(c, 400, "VALIDATION", "name is required");
    }

    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    if (!actor || actor.type !== "board") {
      // Anonymous or agent actors could create companies without instance authority.
      return httpError(c, 401, "UNAUTHORIZED", "Board access required");
    }
    const id = randomUUID();

    // Generate a unique 3-letter prefix
    let prefix = generatePrefix(body.name);
    let attempt = 0;
    while (attempt < 100) {
      const exists = db
        .prepare("SELECT id FROM companies WHERE issue_prefix = ?")
        .get(prefix);
      if (!exists) break;
      prefix = generateRandomPrefix();
      attempt++;
    }

    const now = nowEpoch();
    const budgetMonthlyCents = body.budgetMonthlyCents ?? body.monthlyBudget ?? null;
    const requireBoardApproval =
      body.requireBoardApprovalForNewAgents ?? body.requireBoardApproval ?? false;
    const feedbackSharing =
      body.feedbackDataSharingEnabled ?? body.feedbackSharing ?? false;
    db.prepare(
      `INSERT INTO companies (id, name, description, issue_prefix, issue_counter, brand_color, logo_asset_id, monthly_budget, require_board_approval, feedback_sharing, consent_at, consent_by_user_id, terms_version, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
    ).run(
      id,
      body.name,
      body.description ?? null,
      prefix,
      body.brandColor ?? null,
      body.logoAssetId ?? null,
      budgetMonthlyCents,
      requireBoardApproval ? 1 : 0,
      feedbackSharing ? 1 : 0,
      feedbackSharing ? now : null,
      feedbackSharing ? actor.id : null,
      feedbackSharing ? (body.feedbackDataSharingTermsVersion ?? null) : null,
      now,
      now
    );

    if (actor.id && !actor.id.startsWith("__")) {
      upsertUserCompanyMembership(id, actor.id, "admin");
    }

    const row = db.prepare("SELECT * FROM companies WHERE id = ?").get(id) as any;
    publishCompanyActivity(id, c.get("actor") as Actor, "company.created", row);
    return c.json(toJson(enrichRow(row, "company")), 201);
  });

  app.post("/:companyId/imports/preview", companyScopeMiddleware(), (c) => importIntoCompany(c, "preview"));
  app.post("/:companyId/imports/apply", companyScopeMiddleware(), (c) => importIntoCompany(c, "apply"));

  // POST /import/preview — validate and summarize a portable company package
  app.post("/import/preview", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const actor = c.get("actor") as Actor;
    const targetCompanyId = body?.targetCompanyId
      ?? body?.target?.companyId
      ?? (body?.target?.mode === "existing_company" ? body?.target?.companyId : null)
      ?? null;
    if (targetCompanyId && !canActorAccessCompany(actor, targetCompanyId)) {
      return httpError(c, 403, "FORBIDDEN", "Access denied");
    }

    if (body?.source) {
      const preview = companyPortabilityMarkdownService.previewImport(body);
      return c.json(preview, preview.errors.length > 0 ? 400 : 200);
    }

    const preview = portabilityService.previewImport(body);
    return c.json(preview);
  });

  // POST /import — apply a portable company package to a new or existing company
  app.post("/import", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const actor = c.get("actor") as Actor;
    const targetCompanyId = body?.targetCompanyId
      ?? body?.target?.companyId
      ?? (body?.target?.mode === "existing_company" ? body?.target?.companyId : null)
      ?? null;

    if (targetCompanyId && !canActorAccessCompany(actor, targetCompanyId)) {
      return httpError(c, 403, "FORBIDDEN", "Access denied");
    }
    if (!targetCompanyId && actor.type !== "board") {
      return httpError(c, 401, "UNAUTHORIZED", "Board access required");
    }

    if (body?.source) {
      try {
        const result = companyPortabilityMarkdownService.importBundle(body);
        return c.json(result, result.company.action === "created" ? 201 : 200);
      } catch (error) {
        return httpError(
          c,
          400,
          "VALIDATION",
          error instanceof Error ? error.message : "Import failed",
        );
      }
    }

    const result = portabilityService.importApply({
      ...body,
      actorId: actor.id ?? null,
    });
    if (!result.valid) {
      return c.json(result, 400);
    }
    return c.json(result, result.company.action === "created" ? 201 : 200);
  });

  // GET /:companyId — get company by ID
  app.get("/:companyId", companyScopeMiddleware(), (c) => {
    const db = getSqlite();
    const id = c.req.param("companyId") as string;
    const row = db.prepare("SELECT * FROM companies WHERE id = ?").get(id);
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }
    return c.json(toJson(enrichRow(row, "company")));
  });

  // POST /:companyId/export — export a company as a JSON portability package
  app.post("/:companyId/export", companyScopeMiddleware(), async (c) => {
    const id = c.req.param("companyId") as string;
    const body = await c.req.json().catch(() => ({}));
    try {
      if (body?.format === "markdown" || body?.format === "bundle") {
        return c.json(
          companyPortabilityMarkdownService.exportBundle(id, { include: body?.include }),
        );
      }
      const packageData = portabilityService.exportCompany(id, {
        include: body?.include,
      });
      return c.json(packageData);
    } catch (error) {
      return httpError(
        c,
        404,
        "NOT_FOUND",
        error instanceof Error ? error.message : "Company not found",
      );
    }
  });

  // PATCH /:companyId — update company
  app.patch("/:companyId", companyScopeMiddleware(), async (c) => {
    const db = getSqlite();
    const id = c.req.param("companyId") as string;
    const body = await c.req.json();

    const existing = db.prepare("SELECT * FROM companies WHERE id = ?").get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }

    const allowedFields: Record<string, string> = {
      name: "name",
      description: "description",
      status: "status",
      pauseReason: "pause_reason",
      monthlyBudget: "monthly_budget",
      requireBoardApproval: "require_board_approval",
      feedbackSharing: "feedback_sharing",
      brandColor: "brand_color",
      logoAssetId: "logo_asset_id",
    };

    const sets: string[] = [];
    const vals: any[] = [];
    const patch = { ...body };
    if ("budgetMonthlyCents" in body && !("monthlyBudget" in patch)) {
      patch.monthlyBudget = body.budgetMonthlyCents;
    }
    if ("requireBoardApprovalForNewAgents" in body && !("requireBoardApproval" in patch)) {
      patch.requireBoardApproval = body.requireBoardApprovalForNewAgents;
    }
    if ("feedbackDataSharingEnabled" in body && !("feedbackSharing" in patch)) {
      patch.feedbackSharing = body.feedbackDataSharingEnabled;
    }
    for (const [camel, snake] of Object.entries(allowedFields)) {
      if (camel in patch) {
        sets.push(`${snake} = ?`);
        let val = patch[camel];
        if (snake === "require_board_approval" || snake === "feedback_sharing") {
          val = val ? 1 : 0;
        }
        vals.push(val);
      }
    }

    if (patch.status === "paused" && patch.pauseReason) {
      sets.push("paused_at = ?");
      vals.push(nowEpoch());
    }
    if ("feedbackSharing" in patch) {
      if (patch.feedbackSharing) {
        sets.push("consent_at = ?", "consent_by_user_id = ?");
        vals.push(nowEpoch(), (c.get("actor") as Actor).id);
      } else {
        sets.push("consent_at = NULL", "consent_by_user_id = NULL", "terms_version = NULL");
      }
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);

    db.prepare(`UPDATE companies SET ${sets.join(", ")} WHERE id = ?`).run(...vals);

    const row = db.prepare("SELECT * FROM companies WHERE id = ?").get(id) as any;
    publishCompanyActivity(id, c.get("actor") as Actor, "company.updated", row, {
      fields: Object.keys(body),
    });
    return c.json(toJson(enrichRow(row, "company")));
  });

  // POST /:companyId/archive — archive company
  app.post("/:companyId/archive", companyScopeMiddleware(), (c) => {
    const db = getSqlite();
    const id = c.req.param("companyId") as string;
    const now = nowEpoch();

    const existing = db.prepare("SELECT * FROM companies WHERE id = ?").get(id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }

    db.prepare("UPDATE companies SET status = 'archived', updated_at = ? WHERE id = ?").run(now, id);

    const row = db.prepare("SELECT * FROM companies WHERE id = ?").get(id) as any;
    publishCompanyActivity(id, c.get("actor") as Actor, "company.updated", row, {
      fields: ["status"],
      archived: true,
    });
    return c.json(toJson(enrichRow(row, "company")));
  });

  // DELETE /:companyId — delete company (cascade handled by FK)
  app.delete("/:companyId", companyScopeMiddleware(), (c) => {
    const db = getSqlite();
    const id = c.req.param("companyId") as string;

    const existing = db.prepare("SELECT id FROM companies WHERE id = ?").get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }

    publishCompanyActivity(id, c.get("actor") as Actor, "company.deleted", existing, {
      deleted: true,
    });
    db.prepare("DELETE FROM companies WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  // GET /:companyId/stats — company statistics
  app.get("/:companyId/stats", companyScopeMiddleware(), (c) => {
    const db = getSqlite();
    const id = c.req.param("companyId") as string;

    const company = db.prepare("SELECT id FROM companies WHERE id = ?").get(id);
    if (!company) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }

    const agentCount = (
      db.prepare("SELECT COUNT(*) as cnt FROM agents WHERE company_id = ?").get(id) as {
        cnt: number;
      }
    ).cnt;
    const issueCount = (
      db.prepare("SELECT COUNT(*) as cnt FROM issues WHERE company_id = ?").get(id) as {
        cnt: number;
      }
    ).cnt;
    const projectCount = (
      db.prepare("SELECT COUNT(*) as cnt FROM projects WHERE company_id = ?").get(id) as {
        cnt: number;
      }
    ).cnt;
    const goalCount = (
      db.prepare("SELECT COUNT(*) as cnt FROM goals WHERE company_id = ?").get(id) as {
        cnt: number;
      }
    ).cnt;
    const activeAgents = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM agents WHERE company_id = ? AND status = 'active'"
        )
        .get(id) as { cnt: number }
    ).cnt;
    const openIssues = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM issues WHERE company_id = ? AND status NOT IN ('done', 'cancelled')"
        )
        .get(id) as { cnt: number }
    ).cnt;
    const pendingApprovals = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM approvals WHERE company_id = ? AND status = 'pending'"
        )
        .get(id) as { cnt: number }
    ).cnt;

    return c.json({
        companyId: id,
        agentCount,
        activeAgents,
        issueCount,
        openIssues,
        projectCount,
        goalCount,
        pendingApprovals,
      });
  });

  // PATCH /:companyId/branding — update brand color / logo
  app.patch("/:companyId/branding", companyScopeMiddleware(), async (c) => {
    const db = getSqlite();
    const id = c.req.param("companyId") as string;
    const body = await c.req.json().catch(() => ({}));
    const payload =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const actor = c.get("actor") as Actor;

    const existing = db.prepare("SELECT id FROM companies WHERE id = ?").get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }

    const keys = Object.keys(payload);
    const allowedKeys = new Set(["brandColor", "logoAssetId"]);
    if (keys.length === 0) {
      return httpError(c, 400, "VALIDATION", "No branding fields to update");
    }
    const invalidKeys = keys.filter((key) => !allowedKeys.has(key));
    if (invalidKeys.length > 0) {
      return httpError(
        c,
        400,
        "VALIDATION",
        `Only branding fields are allowed: brandColor, logoAssetId (received: ${invalidKeys.join(", ")})`,
      );
    }

    if (actor.type !== "board") {
      if (actor.type !== "agent" || !actor.agentId) {
        return httpError(c, 403, "FORBIDDEN", "Only board members or the company CEO can update branding");
      }
      const agent = db
        .prepare("SELECT role FROM agents WHERE id = ? AND company_id = ?")
        .get(actor.agentId, id) as { role: string } | undefined;
      if (!agent || String(agent.role || "").toLowerCase() !== "ceo") {
        return httpError(c, 403, "FORBIDDEN", "Only board members or the company CEO can update branding");
      }
    }

    const sets: string[] = [];
    const vals: any[] = [];
    if ("brandColor" in payload) {
      sets.push("brand_color = ?");
      vals.push(payload.brandColor);
    }
    if ("logoAssetId" in payload) {
      const logoAssetId = payload.logoAssetId;
      if (logoAssetId !== null && logoAssetId !== undefined) {
        if (typeof logoAssetId !== "string") {
          return httpError(c, 400, "VALIDATION", "logoAssetId must be a string or null");
        }
        const asset = db
          .prepare("SELECT id FROM assets WHERE id = ? AND company_id = ?")
          .get(logoAssetId, id);
        if (!asset) {
          return httpError(c, 400, "VALIDATION", "logoAssetId must refer to an asset owned by this company");
        }
      }
      sets.push("logo_asset_id = ?");
      vals.push(logoAssetId ?? null);
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No branding fields to update");
    }

    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);

    db.prepare(`UPDATE companies SET ${sets.join(", ")} WHERE id = ?`).run(...vals);

    const row = db.prepare("SELECT * FROM companies WHERE id = ?").get(id) as any;
    publishCompanyActivity(id, actor, "company.updated", row, {
      fields: Object.keys(payload),
      branding: true,
    });
    return c.json(toJson(enrichRow(row, "company")));
  });

  return app;
}

/** Generate a 3-letter prefix from a company name. */
function generatePrefix(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z]/g, "").toUpperCase();
  if (cleaned.length >= 3) return cleaned.slice(0, 3);
  return (cleaned + "XYZ").slice(0, 3);
}

/** Generate a random 3-letter prefix. */
function generateRandomPrefix(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return (
    chars[Math.floor(Math.random() * 26)] +
    chars[Math.floor(Math.random() * 26)] +
    chars[Math.floor(Math.random() * 26)]
  );
}

function publishCompanyActivity(
  companyId: string | undefined,
  actor: Actor | undefined,
  action: string,
  company: any,
  details: Record<string, unknown> = {},
) {
  publishActivityLogged(companyId, {
    actorType: actor?.type ?? "system",
    actorId: actor?.id ?? null,
    action,
    entityType: "company",
    entityId: companyId,
    details: {
      name: company?.name ?? null,
      status: company?.status ?? null,
      ...details,
    },
  });
}
