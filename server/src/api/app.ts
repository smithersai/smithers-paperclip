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
import type { AppEnv } from "./types.js";
import { normalizeResponseTimestamps } from "./helpers.js";

// Route factories
import { healthRoutes } from "./compatibility-routes/health.js";
import { companyRoutes } from "./compatibility-routes/companies.js";
import { agentRoutes, agentTopLevelRoutes } from "./compatibility-routes/agents.js";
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
import { inboxRoutes, inboxActionRoutes } from "./compatibility-routes/inbox.js";
import { labelRoutes, labelTopLevelRoutes } from "./compatibility-routes/labels.js";
import { settingsRoutes } from "./compatibility-routes/settings.js";
import { runRoutes } from "./compatibility-routes/runs.js";
import { assetRoutes } from "./compatibility-routes/assets.js";
import { secretRoutes } from "./compatibility-routes/secrets.js";
import { workProductRoutes } from "./compatibility-routes/work-products.js";
import { webhookRoutes } from "./compatibility-routes/webhooks.js";
import { authRoutes } from "./compatibility-routes/auth-routes.js";
import { accessRoutes } from "./compatibility-routes/access.js";
import { pluginRoutes } from "./compatibility-routes/plugins.js";
import { skillRoutes } from "./compatibility-routes/skills.js";
import { feedbackRoutes } from "./compatibility-routes/feedback.js";
import { executionWorkspaceRoutes } from "./compatibility-routes/execution-workspaces.js";
import { wsEventsRoutes } from "./compatibility-routes/ws-events.js";
import { uiMissingRoutes } from "./compatibility-routes/ui-missing.js";

export function createApiApp(_db: AppDatabase, config: ServerConfig): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // ── Auth middleware (runs on all routes) ──────────────────────────
  app.use("*", authMiddleware(config));

  // Compatibility routes historically returned { data: payload }. The Vite UI
  // client consumes response bodies directly, so unwrap that envelope once.
  app.use("*", async (c, next) => {
    await next();

    const res = c.res;
    if (res.status >= 400) return;
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) return;

    const body = await res.clone().json().catch(() => undefined);
    if (!body || Array.isArray(body) || typeof body !== "object") return;
    if (!Object.prototype.hasOwnProperty.call(body, "data")) return;

    const keys = Object.keys(body);
    const isDataEnvelope =
      keys.length === 1 || keys.every((key) => key === "data" || key === "pagination");
    if (!isDataEnvelope) return;

    const headers = new Headers(res.headers);
    headers.delete("content-length");
    c.res = new Response(JSON.stringify(normalizeResponseTimestamps((body as { data: unknown }).data)), {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  });

  // ── Public routes ─────────────────────────────────────────────────
  app.route("/health", healthRoutes(config));

  // ── Authenticated routes ──────────────────────────────────────────
  // For local_trusted mode, all requests pass through as board.
  // For authenticated mode, requireAuth/requireBoard guards apply.

  // Instance settings
  app.route("/instance", settingsRoutes());

  // Specific top-level agent workflow routes must be registered before the
  // broad UI compatibility bundle, which also owns /agents/:id/* fallbacks.
  app.route("/", agentTopLevelRoutes(config));

  // UI compatibility routes that need to be registered before older
  // parameterized route groups such as /companies/:id and /plugins/:id.
  app.route("/", uiMissingRoutes());

  // Company CRUD (top-level)
  app.route("/companies", companyRoutes());

  // Company-scoped routes (use relative paths within their Hono instances)
  app.route("/companies/:companyId/agents", agentRoutes(config));
  app.route("/companies/:companyId/goals", goalRoutes());
  app.route("/companies/:companyId/projects", projectRoutes());
  app.route("/companies/:companyId/issues", issueRoutes());
  app.route("/companies/:companyId/issues/:issueId/comments", commentRoutes());
  app.route("/companies/:companyId/issues/:issueId/documents", documentRoutes());
  app.route("/companies/:companyId/issues/:issueId/attachments", attachmentRoutes());
  app.route("/companies/:companyId/approvals", approvalRoutes());
  app.route("/companies/:companyId/routines", routineRoutes());
  app.route("/companies/:companyId/costs", costRoutes());
  app.route("/companies/:companyId/budgets", budgetRoutes());
  app.route("/companies/:companyId/activity", activityRoutes());
  app.route("/companies/:companyId/dashboard", dashboardRoutes());
  app.route("/companies/:companyId/inbox", inboxRoutes());
  app.route("/companies/:companyId/labels", labelRoutes());

  // Routes with full internal paths — mount at root
  app.route("/", runRoutes());
  app.route("/", assetRoutes());
  app.route("/", secretRoutes());
  app.route("/", workProductRoutes());
  app.route("/", webhookRoutes());
  app.route("/", feedbackRoutes());
  app.route("/", executionWorkspaceRoutes());
  app.route("/", skillRoutes());
  app.route("/", accessRoutes());
  app.route("/", inboxActionRoutes());
  app.route("/", labelTopLevelRoutes());

  // Auth routes (public — no requireAuth guard)
  app.route("/", authRoutes());

  // Plugin routes (instance-level, not company-scoped)
  app.route("/", pluginRoutes());

  // WebSocket / SSE live events
  app.route("/", wsEventsRoutes);

  // ── 404 catch-all ─────────────────────────────────────────────────
  app.all("*", (c) => {
    return c.json(
      { error: { code: "NOT_FOUND", message: "Endpoint not found" } },
      404
    );
  });

  return app;
}
