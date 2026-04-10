import { Gateway } from "smithers-orchestrator";
import agentHeartbeat from "./agent-heartbeat.workflow.js";
import routineDispatch, { routineSchedulerTick } from "./routine-dispatch.workflow.js";
import approvalBridge from "./approval-bridge.workflow.js";
import budgetEvaluate from "./budget-evaluate.workflow.js";
import issueExecutionPolicy from "./issue-execution-policy.workflow.js";
import { routineService } from "../domain/services/routine-service.js";

export function registerWorkflows(gateway: Gateway) {
  gateway.register("agent.heartbeat", agentHeartbeat);
  gateway.register("routine.dispatch", routineDispatch);
  gateway.register("routine.scheduler-tick", routineSchedulerTick, { schedule: "* * * * *" });
  gateway.register("approval.bridge", approvalBridge);
  gateway.register("budget.evaluate", budgetEvaluate);
  gateway.register("issue.execution-policy", issueExecutionPolicy);
  routineService.registerActiveScheduleTriggers(gateway, routineSchedulerTick);

  // TODO: additional workflows
  // gateway.register("workspace.realize", workspaceRealize);
  // gateway.register("company.export", companyExport);
  // gateway.register("company.import-preview", companyImportPreview);
  // gateway.register("company.import-apply", companyImportApply);
  // gateway.register("feedback.export", feedbackExport);
  // gateway.register("maintenance.supervise", maintenanceSupervise);
}

export { agentHeartbeat, routineDispatch, routineSchedulerTick, approvalBridge, budgetEvaluate, issueExecutionPolicy };
