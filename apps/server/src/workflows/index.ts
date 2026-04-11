import { Gateway } from "smithers-orchestrator";
import paperclipUnified from "./paperclip-unified.workflow.js";
import agentHeartbeat from "./agent-heartbeat.workflow.js";
import agentWakeupDrain from "./agent-wakeup-drain.workflow.js";
import routineDispatch, { routineSchedulerTick } from "./routine-dispatch.workflow.js";
import pluginJob from "./plugin-job.workflow.js";
import pluginWebhook from "./plugin-webhook.workflow.js";
import pluginSchedulerTick from "./plugin-scheduler-tick.workflow.js";
import workspaceRealize from "./workspace-realize.workflow.js";
import issueExecutionPolicy from "./issue-execution-policy.workflow.js";

export function registerWorkflows(gateway: Gateway) {
  const disablePluginScheduler = process.env.DISABLE_PLUGIN_SCHEDULER === "1"
    || process.env.DISABLE_PLUGIN_SCHEDULER === "true";

  gateway.register("paperclip.unified", paperclipUnified);
  gateway.register("agent.heartbeat", agentHeartbeat);
  gateway.register("agent.wakeup-drain", agentWakeupDrain, { schedule: "* * * * *" });
  gateway.register("workspace.realize", workspaceRealize);
  gateway.register("issue.create", paperclipUnified);
  gateway.register("issue.update", paperclipUnified);
  gateway.register("issue.checkout", paperclipUnified);
  gateway.register("issue.execution-policy", issueExecutionPolicy);
  gateway.register("agent.create", paperclipUnified);
  gateway.register("company.create", paperclipUnified);
  gateway.register("routine.dispatch", routineDispatch);
  gateway.register("routine.scheduler-tick", routineSchedulerTick, { schedule: "* * * * *" });
  // Backward compatibility for older callers that still use camelCase.
  gateway.register("routine.schedulerTick", routineSchedulerTick);
  gateway.register("plugin.job", pluginJob);
  gateway.register("plugin.webhook", pluginWebhook);
  if (!disablePluginScheduler) {
    gateway.register("plugin.schedulerTick", pluginSchedulerTick, { schedule: "* * * * *" });
  }
  gateway.register("approval.bridge", paperclipUnified);
  gateway.register("approval.decide", paperclipUnified);
  gateway.register("budget.evaluate", paperclipUnified);
  gateway.register("company.export", paperclipUnified);
  gateway.register("company.import-preview", paperclipUnified);
  gateway.register("company.import-apply", paperclipUnified);
}

export { paperclipUnified };
