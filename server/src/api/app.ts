/**
 * Main API app factory.
 *
 * Mounts all route groups under the /api prefix. The parent Hono app
 * in index.ts mounts this under /api, so routes here are relative.
 */

import { Hono } from "hono";
import type { AppDatabase } from "../domain/db/client.js";
import type { ServerConfig } from "../config.js";
import { authMiddleware, requireAuth, requireBoard } from "./middleware/auth.js";

// Route factories
import { healthRoutes } from "./compatibility-routes/health.js";
import { companyRoutes } from "./compatibility-routes/companies.js";
import { agentRoutes } from "./compatibility-routes/agents.js";
import { goalRoutes } from "./compatibility-routes/goals.js";
import { projectRoutes } from "./compatibility-routes/projects.js";
import { issueRoutes } from "./compatibility-routes/issues.js";
import { commentRoutes } from "./compatibility-routes/comments.js";
import { documentRoutes } from "./compatibility-routes/documents.js";
import { attachmentRoutes } from "./compatibility-routes/attachments.js";
import { approvalRoutes } from "./compatibility-routes/approvals.js";
import { routineRoutes } from "./compatibility-routes/routines.js";
import { costRoutes } from "./compatibility-routes/costs.js";
import { budgetRoutes } from "./compatibility-routes/budgets.js";
import { activityRoutes } from "./compatibility-routes/activity.js";
import { dashboardRoutes } from "./compatibility-routes/dashboard.js";
import { inboxRoutes } from "./compatibility-routes/inbox.js";
import { labelRoutes } from "./compatibility-routes/labels.js";
import { settingsRoutes } from "./compatibility-routes/settings.js";
import { runRoutes } from "./compatibility-routes/runs.js";
import { assetRoutes } from "./compatibility-routes/assets.js";
import { secretRoutes } from "./compatibility-routes/secrets.js";
import { workProductRoutes } from "./compatibility-routes/work-products.js";
import { webhookRoutes } from "./compatibility-routes/webhooks.js";

export function createApiApp(_db: AppDatabase, config: ServerConfig): Hono {
  const app = new Hono();

  // ── Auth middleware (runs on all routes) ──────────────────────────
  app.use("*", authMiddleware(config));

  // ── Public routes ─────────────────────────────────────────────────
  app.route("/health", healthRoutes(config));

  // Webhooks are public (they have their own signature verification)
  app.route("/webhooks", webhookRoutes());

  // ── Authenticated routes ──────────────────────────────────────────
  // For local_trusted mode, all requests pass through as board.
  // For authenticated mode, requireAuth/requireBoard guards apply.

  // Instance settings
  app.route("/instance", settingsRoutes());

  // Asset management
  app.route("/assets", assetRoutes());

  // Company CRUD (top-level)
  app.route("/companies", companyRoutes());

  // Company-scoped routes
  app.route("/companies/:companyId/agents", agentRoutes());
  app.route("/companies/:companyId/goals", goalRoutes());
  app.route("/companies/:companyId/projects", projectRoutes());
  app.route("/companies/:companyId/issues", issueRoutes());
  app.route("/companies/:companyId/issues/:issueId/comments", commentRoutes());
  app.route("/companies/:companyId/issues/:issueId/documents", documentRoutes());
  app.route("/companies/:companyId/issues/:issueId/attachments", attachmentRoutes());
  app.route("/companies/:companyId/issues/:issueId/work-products", workProductRoutes());
  app.route("/companies/:companyId/approvals", approvalRoutes());
  app.route("/companies/:companyId/routines", routineRoutes());
  app.route("/companies/:companyId/costs", costRoutes());
  app.route("/companies/:companyId/budgets", budgetRoutes());
  app.route("/companies/:companyId/activity", activityRoutes());
  app.route("/companies/:companyId/dashboard", dashboardRoutes());
  app.route("/companies/:companyId/inbox", inboxRoutes());
  app.route("/companies/:companyId/labels", labelRoutes());
  app.route("/companies/:companyId/runs", runRoutes());
  app.route("/companies/:companyId/secrets", secretRoutes());

  // ── 404 catch-all ─────────────────────────────────────────────────
  app.all("*", (c) => {
    return c.json(
      { error: { code: "NOT_FOUND", message: "Endpoint not found" } },
      404
    );
  });

  return app;
}
