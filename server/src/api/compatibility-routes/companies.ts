/**
 * Company CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import type { AppEnv } from "../types.js";
import { publishActivityLogged } from "../../events/live-events.js";

export function companyRoutes() {
  const app = new Hono<AppEnv>();

  // GET / — list all companies (filtered by actor access)
  app.get("/", (c) => {
    const actor = c.get("actor") as Actor;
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

    return c.json({ data: rows.map((r) => toJson(enrichRow(r))) });
  });

  // POST / — create company
  app.post("/", async (c) => {
    const body = await c.req.json();
    if (!body.name) {
      return httpError(c, 400, "VALIDATION", "name is required");
    }

    const db = getSqlite();
    const actor = c.get("actor") as Actor;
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

    const row = db.prepare("SELECT * FROM companies WHERE id = ?").get(id) as any;
    publishCompanyActivity(id, c.get("actor") as Actor, "company.created", row);
    return c.json({ data: toJson(enrichRow(row)) }, 201);
  });

  // GET /:id — get company by ID
  app.get("/:id", (c) => {
    const db = getSqlite();
    const id = c.req.param("id");
    const row = db.prepare("SELECT * FROM companies WHERE id = ?").get(id);
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }
    return c.json({ data: toJson(enrichRow(row)) });
  });

  // PATCH /:id — update company
  app.patch("/:id", async (c) => {
    const db = getSqlite();
    const id = c.req.param("id");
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
    return c.json({ data: toJson(enrichRow(row)) });
  });

  // DELETE /:id — delete company (cascade handled by FK)
  app.delete("/:id", (c) => {
    const db = getSqlite();
    const id = c.req.param("id");

    const existing = db.prepare("SELECT id FROM companies WHERE id = ?").get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }

    publishCompanyActivity(id, c.get("actor") as Actor, "company.deleted", existing, {
      deleted: true,
    });
    db.prepare("DELETE FROM companies WHERE id = ?").run(id);
    return c.json({ data: { id, deleted: true } });
  });

  // GET /:id/stats — company statistics
  app.get("/:id/stats", (c) => {
    const db = getSqlite();
    const id = c.req.param("id");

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
      data: {
        companyId: id,
        agentCount,
        activeAgents,
        issueCount,
        openIssues,
        projectCount,
        goalCount,
        pendingApprovals,
      },
    });
  });

  // PATCH /:id/branding — update brand color / logo
  app.patch("/:id/branding", async (c) => {
    const db = getSqlite();
    const id = c.req.param("id");
    const body = await c.req.json();

    const existing = db.prepare("SELECT id FROM companies WHERE id = ?").get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }

    const sets: string[] = [];
    const vals: any[] = [];
    if ("brandColor" in body) {
      sets.push("brand_color = ?");
      vals.push(body.brandColor);
    }
    if ("logoAssetId" in body) {
      sets.push("logo_asset_id = ?");
      vals.push(body.logoAssetId);
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No branding fields to update");
    }

    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);

    db.prepare(`UPDATE companies SET ${sets.join(", ")} WHERE id = ?`).run(...vals);

    const row = db.prepare("SELECT * FROM companies WHERE id = ?").get(id) as any;
    publishCompanyActivity(id, c.get("actor") as Actor, "company.updated", row, {
      fields: Object.keys(body),
      branding: true,
    });
    return c.json({ data: toJson(enrichRow(row)) });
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
