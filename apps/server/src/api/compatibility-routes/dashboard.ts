/**
 * Dashboard summary route.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { httpError, toJson } from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function dashboardRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — dashboard summary
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();

    const company = db
      .prepare("SELECT * FROM companies WHERE id = ?")
      .get(companyId) as any;
    if (!company) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }

    // Agent counts
    const agentCounts = db
      .prepare(
        `SELECT
           COUNT(*) as total,
           SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) as active,
           SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) as running,
           SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) as paused,
           SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error,
           SUM(CASE WHEN status = 'terminated' THEN 1 ELSE 0 END) as terminated
         FROM agents WHERE company_id = ?`
      )
      .get(companyId) as any;

    // Issue counts
    const issueCounts = db
      .prepare(
        `SELECT
           COUNT(*) as total,
           SUM(CASE WHEN status = 'backlog' THEN 1 ELSE 0 END) as backlog,
           SUM(CASE WHEN status = 'todo' THEN 1 ELSE 0 END) as todo,
           SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) as in_progress,
           SUM(CASE WHEN status = 'in_review' THEN 1 ELSE 0 END) as in_review,
           SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) as done,
           SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled
         FROM issues WHERE company_id = ?`
      )
      .get(companyId) as any;

    // Project count
    const projectCount = (
      db
        .prepare("SELECT COUNT(*) as cnt FROM projects WHERE company_id = ?")
        .get(companyId) as { cnt: number }
    ).cnt;

    // Pending approvals
    const pendingApprovals = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM approvals WHERE company_id = ? AND status = 'pending'"
        )
        .get(companyId) as { cnt: number }
    ).cnt;

    // Current month spend
    const currentMonthSpend = company.current_month_spend ?? 0;
    const monthlyBudget = company.monthly_budget;

    // Recent activity (last 10)
    const recentActivity = db
      .prepare(
        "SELECT * FROM activity_events WHERE company_id = ? ORDER BY created_at DESC LIMIT 10"
      )
      .all(companyId);

    // Active runs
    const activeRuns = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM heartbeat_runs WHERE company_id = ? AND status IN ('queued', 'running')"
        )
        .get(companyId) as { cnt: number }
    ).cnt;

    const activeBudgetIncidents = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM budget_incidents WHERE company_id = ? AND status = 'active'"
        )
        .get(companyId) as { cnt: number }
    ).cnt;
    const pendingBudgetApprovals = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM approvals WHERE company_id = ? AND status = 'pending' AND type LIKE 'budget%'"
        )
        .get(companyId) as { cnt: number }
    ).cnt;
    const pausedAgents = agentCounts.paused ?? 0;
    const pausedProjects = (
      db
        .prepare("SELECT COUNT(*) as cnt FROM projects WHERE company_id = ? AND status = 'paused'")
        .get(companyId) as { cnt: number }
    ).cnt;
    const openTasks =
      (issueCounts.backlog ?? 0) +
      (issueCounts.todo ?? 0) +
      (issueCounts.in_progress ?? 0) +
      (issueCounts.in_review ?? 0);
    const monthSpendCents = Math.round(Number(currentMonthSpend ?? 0));
    const monthBudgetCents = Math.round(Number(monthlyBudget ?? 0));
    const monthUtilizationPercent =
      monthBudgetCents > 0 ? Math.round((monthSpendCents / monthBudgetCents) * 100) : 0;

    return c.json({
        companyId,
        agents: {
          active: agentCounts.active ?? 0,
          running: agentCounts.running ?? 0,
          paused: agentCounts.paused ?? 0,
          error: agentCounts.error ?? 0,
          total: agentCounts.total ?? 0,
          terminated: agentCounts.terminated ?? 0,
        },
        tasks: {
          open: openTasks,
          inProgress: issueCounts.in_progress ?? 0,
          blocked: 0,
          done: issueCounts.done ?? 0,
        },
        issues: {
          total: issueCounts.total ?? 0,
          backlog: issueCounts.backlog ?? 0,
          todo: issueCounts.todo ?? 0,
          inProgress: issueCounts.in_progress ?? 0,
          inReview: issueCounts.in_review ?? 0,
          done: issueCounts.done ?? 0,
          cancelled: issueCounts.cancelled ?? 0,
        },
        projectCount,
        pendingApprovals,
        activeRuns,
        costs: {
          monthSpendCents,
          monthBudgetCents,
          monthUtilizationPercent,
        },
        budgets: {
          activeIncidents: activeBudgetIncidents,
          activeIncidentCount: activeBudgetIncidents,
          utilizationPercent: monthUtilizationPercent,
          pendingApprovals: pendingBudgetApprovals,
          pausedAgents,
          pausedProjects,
        },
        spend: {
          currentMonth: currentMonthSpend,
          budget: monthlyBudget,
        },
        recentActivity: recentActivity.map((r) => toJson(r)),
      });
  });

  return app;
}
