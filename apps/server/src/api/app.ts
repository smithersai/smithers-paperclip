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
import {
  agentMutationScopeGuard,
  privateHostnameGuard,
  trustedOriginBoardMutationGuard,
} from "./middleware/request-guards.js";
import { rateLimitSensitiveRoutes } from "./middleware/rate-limit.js";
import { requestLogger } from "./middleware/request-logger.js";
import type { AppEnv } from "./types.js";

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
import { paperclipParityRoutes } from "./compatibility-routes/paperclip-parity.js";
import { metricsRoutes } from "./compatibility-routes/metrics.js";
import { runtimeAdapterRoutes } from "./compatibility-routes/runtime-adapters.js";
import { llmReflectionRoutes } from "./compatibility-routes/llms.js";
import { createServerTelemetry } from "../telemetry.js";

export function createApiApp(_db: AppDatabase, config: ServerConfig): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const telemetry = createServerTelemetry(config);

  app.use("*", requestLogger());
  app.use("*", rateLimitSensitiveRoutes(config));

  // Authenticated/private deployments only accept private hostnames.
  app.use("*", privateHostnameGuard(config));

  // Public readiness must still run when the local board cannot query companies.
  app.route("/health", healthRoutes(config));
  app.route("/status", healthRoutes(config));

  // Metrics and application routes require the normal actor and mutation guards.
  app.use("*", authMiddleware(config));
  app.use("*", trustedOriginBoardMutationGuard(config));
  app.use("*", agentMutationScopeGuard());

  // Unhandled async errors used to bubble default responses with internal messages.
  app.onError((error, c) => {
    const message = error instanceof Error ? error.message : String(error);
    const isBadRequest =
      error instanceof SyntaxError || /json|body|parse|invalid request/i.test(message);
    return c.json(
      {
        error: {
          code: isBadRequest ? "BAD_REQUEST" : "INTERNAL_ERROR",
          message: isBadRequest ? "Invalid request body" : "Internal server error",
        },
      },
      isBadRequest ? 400 : 500,
    );
  });

  app.route("/metrics", metricsRoutes());

  // ── Authenticated routes ──────────────────────────────────────────
  // For local_trusted mode, all requests pass through as board.
  // For authenticated mode, requireAuth/requireBoard guards apply.

  // Instance settings
  app.route("/instance", settingsRoutes());

  // Specific top-level agent workflow routes must be registered before parity
  // aliases that also own /agents/:id/* routes.
  app.route("/", agentTopLevelRoutes(config));

  // Auth/access compatibility routes are mounted early so dedicated handlers
  // win over generic aliases.
  app.route("/", accessRoutes());

  // Workspace routes are mounted before parity aliases so concrete runtime
  // lifecycle and close-readiness handlers are always selected.
  app.route("/", executionWorkspaceRoutes());

  // Runtime adapter routes are mounted before parity aliases so explicit
  // handlers own adapter and skill discovery contracts.
  app.route("/", runtimeAdapterRoutes());
  app.route("/", llmReflectionRoutes());

  // Paperclip parity aliases that are still top-level.
  app.route("/", paperclipParityRoutes());

  // Company CRUD (top-level)
  app.route("/companies", companyRoutes());

  // Company-scoped routes (use relative paths within their Hono instances)
  app.route("/companies/:companyId/agents", agentRoutes(config));
  app.route("/companies/:companyId/goals", goalRoutes());
  app.route("/companies/:companyId/projects", projectRoutes(telemetry));
  app.route("/companies/:companyId/issues", issueRoutes());
  app.route("/companies/:companyId/issues/:issueId/comments", commentRoutes());
  app.route("/companies/:companyId/issues/:issueId/documents", documentRoutes());
  app.route("/companies/:companyId/issues/:issueId/attachments", attachmentRoutes(config));
  app.route("/companies/:companyId/approvals", approvalRoutes());
  app.route("/companies/:companyId/routines", routineRoutes(telemetry));
  app.route("/companies/:companyId/costs", costRoutes());
  app.route("/companies/:companyId/budgets", budgetRoutes());
  app.route("/companies/:companyId/activity", activityRoutes());
  app.route("/companies/:companyId/dashboard", dashboardRoutes());
  app.route("/companies/:companyId/inbox", inboxRoutes());
  app.route("/companies/:companyId/labels", labelRoutes());

  // Routes with full internal paths — mount at root
  app.route("/", runRoutes());
  app.route("/", assetRoutes(config));
  app.route("/", secretRoutes());
  app.route("/", workProductRoutes());
  app.route("/", webhookRoutes());
  app.route("/", feedbackRoutes());
  app.route("/", skillRoutes());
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
