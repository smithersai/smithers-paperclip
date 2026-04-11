import { Gateway } from "smithers-orchestrator";
import paperclipUnified from "./paperclip-unified.workflow.js";

export function registerWorkflows(gateway: Gateway) {
  gateway.register("paperclip.unified", paperclipUnified);
  gateway.register("agent.heartbeat", paperclipUnified);
  gateway.register("issue.create", paperclipUnified);
  gateway.register("issue.update", paperclipUnified);
  gateway.register("issue.checkout", paperclipUnified);
  gateway.register("issue.execution-policy", paperclipUnified);
  gateway.register("agent.create", paperclipUnified);
  gateway.register("company.create", paperclipUnified);
  gateway.register("routine.dispatch", paperclipUnified);
  gateway.register("routine.schedulerTick", paperclipUnified, { schedule: "* * * * *" });
  gateway.register("approval.bridge", paperclipUnified);
  gateway.register("approval.decide", paperclipUnified);
  gateway.register("budget.evaluate", paperclipUnified);
  gateway.register("company.export", paperclipUnified);
  gateway.register("company.import-preview", paperclipUnified);
  gateway.register("company.import-apply", paperclipUnified);
}

export { paperclipUnified };
