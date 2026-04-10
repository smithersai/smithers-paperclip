import { Gateway } from "smithers-orchestrator";
import agentHeartbeat from "./agent-heartbeat.workflow.js";
import routineDispatch from "./routine-dispatch.workflow.js";
import approvalBridge from "./approval-bridge.workflow.js";
import budgetEvaluate from "./budget-evaluate.workflow.js";

export function registerWorkflows(gateway: Gateway) {
  gateway.register("agent.heartbeat", agentHeartbeat);
  gateway.register("routine.dispatch", routineDispatch);
  gateway.register("approval.bridge", approvalBridge);
  gateway.register("budget.evaluate", budgetEvaluate);

  // TODO: additional workflows
  // gateway.register("routine.scheduler-tick", schedulerTick, { schedule: "* * * * *" });
  // gateway.register("workspace.realize", workspaceRealize);
  // gateway.register("company.export", companyExport);
  // gateway.register("company.import-preview", companyImportPreview);
  // gateway.register("company.import-apply", companyImportApply);
  // gateway.register("feedback.export", feedbackExport);
  // gateway.register("maintenance.supervise", maintenanceSupervise);
}

export { agentHeartbeat, routineDispatch, approvalBridge, budgetEvaluate };
