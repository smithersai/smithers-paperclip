/**
 * Domain services barrel export.
 *
 * Every product business mutation goes through a domain service.
 * See design spec §7 for the full service inventory.
 */

export { toCamel, toCamelArray, parseJson, nowEpoch, buildSetClause } from "./helpers.js";
export { companyService } from "./company-service.js";
export { agentService } from "./agent-service.js";
export { issueService } from "./issue-service.js";
export { goalService } from "./goal-service.js";
export { projectService } from "./project-service.js";
export { executionWorkspaceService } from "./execution-workspace-service.js";
export { documentService } from "./document-service.js";
export { workProductService } from "./work-product-service.js";
export { approvalService } from "./approval-service.js";
export { costService } from "./cost-service.js";
export { budgetService } from "./budget-service.js";
export { routineService } from "./routine-service.js";
export { activityService } from "./activity-service.js";
export { assetService } from "./asset-service.js";
export { secretService } from "./secret-service.js";
export { instanceSettingsService } from "./instance-settings-service.js";
export { pluginMetadataService } from "./plugin-metadata-service.js";
export { runProjectionService } from "./run-projection-service.js";
export { redactSensitiveFields, stripSensitiveFields, redactSecretText } from "./redaction.js";
export { normalizeIdempotencyKey, runIdempotent, applyProjectionUpdate } from "./idempotency.js";
export {
  assertCompanyOwnership,
  assertSingleAssignee,
  assertInProgressHasAssignee,
  assertAgentMayPause,
  assertAgentMayResume,
  isAgentShortnameAvailable,
  detectReportingCycle,
  detectBlockingCycle,
  resolveGoalFallback,
  budgetIncidentDedupeKey,
} from "./invariants.js";
