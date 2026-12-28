import type { Gateway, SmithersWorkflow } from "smthrs";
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
  // The gateway stores heterogeneous workflows as SmithersWorkflow<unknown>.
  // Keep each schema paired with its builder until this registration boundary.
  function register<Schema>(
    key: string,
    workflow: SmithersWorkflow<Schema>,
    options?: Parameters<Gateway["register"]>[2],
  ) {
    gateway.register(key, workflow as SmithersWorkflow<unknown>, options);
  }

  const disablePluginScheduler = process.env.DISABLE_PLUGIN_SCHEDULER === "1"
    || process.env.DISABLE_PLUGIN_SCHEDULER === "true";

  register("paperclip.unified", paperclipUnified);
  register("agent.heartbeat", agentHeartbeat);
  register("agent.wakeup-drain", agentWakeupDrain, { schedule: "* * * * *" });
  register("workspace.realize", workspaceRealize);
  register("issue.create", paperclipUnified);
  register("issue.update", paperclipUnified);
  register("issue.checkout", paperclipUnified);
  register("issue.execution-policy", issueExecutionPolicy);
  register("agent.create", paperclipUnified);
  register("company.create", paperclipUnified);
  register("routine.dispatch", routineDispatch);
  register("routine.scheduler-tick", routineSchedulerTick, { schedule: "* * * * *" });
  // Backward compatibility for older callers that still use camelCase.
  register("routine.schedulerTick", routineSchedulerTick);
  register("plugin.job", pluginJob);
  register("plugin.webhook", pluginWebhook);
  if (!disablePluginScheduler) {
    register("plugin.schedulerTick", pluginSchedulerTick, { schedule: "* * * * *" });
  }
  register("approval.bridge", paperclipUnified);
  register("approval.decide", paperclipUnified);
  register("budget.evaluate", paperclipUnified);
  register("company.export", paperclipUnified);
  register("company.import-preview", paperclipUnified);
  register("company.import-apply", paperclipUnified);
}

export { paperclipUnified };
