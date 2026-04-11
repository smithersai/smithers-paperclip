/**
 * Compatibility API routes barrel export.
 *
 * These routes preserve Paperclip's HTTP API surface so the copied UI
 * works without frontend changes. Routes delegate to direct DB queries
 * and run inside Smithers Gateway.
 */

export { healthRoutes } from "./health.js";
export { companyRoutes } from "./companies.js";
export { agentRoutes } from "./agents.js";
export { goalRoutes } from "./goals.js";
export { projectRoutes } from "./projects.js";
export { issueRoutes } from "./issues.js";
export { commentRoutes } from "./comments.js";
export { documentRoutes } from "./documents.js";
export { attachmentRoutes } from "./attachments.js";
export { approvalRoutes } from "./approvals.js";
export { routineRoutes } from "./routines.js";
export { costRoutes } from "./costs.js";
export { budgetRoutes } from "./budgets.js";
export { activityRoutes } from "./activity.js";
export { dashboardRoutes } from "./dashboard.js";
export { inboxRoutes } from "./inbox.js";
export { labelRoutes } from "./labels.js";
export { settingsRoutes } from "./settings.js";
export { runRoutes } from "./runs.js";
export { assetRoutes } from "./assets.js";
export { secretRoutes } from "./secrets.js";
export { workProductRoutes } from "./work-products.js";
export { webhookRoutes } from "./webhooks.js";
export { runtimeAdapterRoutes } from "./runtime-adapters.js";
