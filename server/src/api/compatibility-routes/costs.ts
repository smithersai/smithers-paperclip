/**
 * Cost reporting routes.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { costService } from "../../domain/services/cost-service.js";
import { toJson, httpError, paginate } from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function costRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // POST / — record a cost event and enforce active budget policies
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json().catch(() => ({})) as Record<string, any>;

    if (!body.agentId) {
      return httpError(c, 400, "VALIDATION", "agentId is required");
    }

    const costCents = Number(body.costCents);
    if (!Number.isFinite(costCents) || costCents < 0) {
      return httpError(c, 400, "VALIDATION", "costCents must be a non-negative number");
    }

    const db = getSqlite();
    const agent = db
      .prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?")
      .get(body.agentId, companyId);
    if (!agent) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }

    if (body.projectId) {
      const project = db
        .prepare("SELECT id FROM projects WHERE id = ? AND company_id = ?")
        .get(body.projectId, companyId);
      if (!project) {
        return httpError(c, 404, "NOT_FOUND", "Project not found");
      }
    }

    const event = costService.recordCost(companyId, {
      agentId: body.agentId,
      issueId: body.issueId,
      projectId: body.projectId,
      goalId: body.goalId,
      heartbeatRunId: body.heartbeatRunId,
      billingCode: body.billingCode,
      provider: body.provider,
      biller: body.biller,
      billingType: body.billingType,
      model: body.model,
      inputTokens: Number(body.inputTokens ?? 0),
      cachedInputTokens: Number(body.cachedInputTokens ?? 0),
      outputTokens: Number(body.outputTokens ?? 0),
      costCents,
    });

    return c.json(toJson(event), 201);
  });

  // GET / — cost summary
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();

    const from = c.req.query("from");
    const to = c.req.query("to");

    let timeFilter = "";
    const params: any[] = [companyId];
    if (from) {
      timeFilter += " AND occurred_at >= ?";
      params.push(parseInt(from, 10));
    }
    if (to) {
      timeFilter += " AND occurred_at <= ?";
      params.push(parseInt(to, 10));
    }

    const summary = db
      .prepare(
        `SELECT
           COALESCE(SUM(cost_cents), 0) as total_cost_cents,
           COALESCE(SUM(input_tokens), 0) as total_input_tokens,
           COALESCE(SUM(cached_input_tokens), 0) as total_cached_input_tokens,
           COALESCE(SUM(output_tokens), 0) as total_output_tokens,
           COUNT(*) as event_count
         FROM cost_events
         WHERE company_id = ?${timeFilter}`
      )
      .get(...params) as any;

    const company = db
      .prepare("SELECT current_month_spend, monthly_budget FROM companies WHERE id = ?")
      .get(companyId) as any;

    return c.json({
        totalCostCents: summary.total_cost_cents,
        totalInputTokens: summary.total_input_tokens,
        totalCachedInputTokens: summary.total_cached_input_tokens,
        totalOutputTokens: summary.total_output_tokens,
        eventCount: summary.event_count,
        currentMonthSpend: company?.current_month_spend ?? 0,
        monthlyBudget: company?.monthly_budget ?? null,
      });
  });

  // GET /by-agent — costs grouped by agent
  app.get("/by-agent", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();

    const from = c.req.query("from");
    const to = c.req.query("to");

    let timeFilter = "";
    const params: any[] = [companyId];
    if (from) {
      timeFilter += " AND ce.occurred_at >= ?";
      params.push(parseInt(from, 10));
    }
    if (to) {
      timeFilter += " AND ce.occurred_at <= ?";
      params.push(parseInt(to, 10));
    }

    const rows = db
      .prepare(
        `SELECT
           ce.agent_id,
           a.name as agent_name,
           COALESCE(SUM(ce.cost_cents), 0) as total_cost_cents,
           COALESCE(SUM(ce.input_tokens), 0) as total_input_tokens,
           COALESCE(SUM(ce.output_tokens), 0) as total_output_tokens,
           COUNT(*) as event_count
         FROM cost_events ce
         LEFT JOIN agents a ON ce.agent_id = a.id
         WHERE ce.company_id = ?${timeFilter}
         GROUP BY ce.agent_id
         ORDER BY total_cost_cents DESC`
      )
      .all(...params);

    return c.json(rows.map((r) => toJson(r)));
  });

  // GET /by-model — costs grouped by model
  app.get("/by-model", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();

    const from = c.req.query("from");
    const to = c.req.query("to");

    let timeFilter = "";
    const params: any[] = [companyId];
    if (from) {
      timeFilter += " AND occurred_at >= ?";
      params.push(parseInt(from, 10));
    }
    if (to) {
      timeFilter += " AND occurred_at <= ?";
      params.push(parseInt(to, 10));
    }

    const rows = db
      .prepare(
        `SELECT
           model,
           provider,
           COALESCE(SUM(cost_cents), 0) as total_cost_cents,
           COALESCE(SUM(input_tokens), 0) as total_input_tokens,
           COALESCE(SUM(output_tokens), 0) as total_output_tokens,
           COUNT(*) as event_count
         FROM cost_events
         WHERE company_id = ?${timeFilter}
         GROUP BY model, provider
         ORDER BY total_cost_cents DESC`
      )
      .all(...params);

    return c.json(rows.map((r) => toJson(r)));
  });

  // GET /by-project — costs grouped by project
  app.get("/by-project", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();

    const from = c.req.query("from");
    const to = c.req.query("to");

    let timeFilter = "";
    const params: any[] = [companyId];
    if (from) {
      timeFilter += " AND ce.occurred_at >= ?";
      params.push(parseInt(from, 10));
    }
    if (to) {
      timeFilter += " AND ce.occurred_at <= ?";
      params.push(parseInt(to, 10));
    }

    const rows = db
      .prepare(
        `SELECT
           ce.project_id,
           p.name as project_name,
           COALESCE(SUM(ce.cost_cents), 0) as total_cost_cents,
           COALESCE(SUM(ce.input_tokens), 0) as total_input_tokens,
           COALESCE(SUM(ce.output_tokens), 0) as total_output_tokens,
           COUNT(*) as event_count
         FROM cost_events ce
         LEFT JOIN projects p ON ce.project_id = p.id
         WHERE ce.company_id = ?${timeFilter}
         GROUP BY ce.project_id
         ORDER BY total_cost_cents DESC`
      )
      .all(...params);

    return c.json(rows.map((r) => toJson(r)));
  });

  // GET /events — list cost events
  app.get("/events", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const agentId = c.req.query("agentId");
    const from = c.req.query("from");
    const to = c.req.query("to");

    let query = "SELECT * FROM cost_events WHERE company_id = ?";
    const params: any[] = [companyId];

    if (agentId) {
      query += " AND agent_id = ?";
      params.push(agentId);
    }
    if (from) {
      query += " AND occurred_at >= ?";
      params.push(parseInt(from, 10));
    }
    if (to) {
      query += " AND occurred_at <= ?";
      params.push(parseInt(to, 10));
    }

    query += " ORDER BY occurred_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params);
    return c.json(rows.map((r) => toJson(r)));
  });

  return app;
}
