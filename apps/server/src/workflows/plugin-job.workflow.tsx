/** @jsxImportSource smithers-orchestrator */
import { Workflow, Task, smithers, outputs } from "./schemas.js";
import { runPluginJob } from "../plugins/runtime.js";

type PluginJobWorkflowInput = {
  pluginId?: string;
  pluginKey?: string;
  jobKey?: string;
  trigger?: "schedule" | "manual" | "retry";
  requestedAt?: number;
  metadata?: Record<string, unknown>;
  runId?: string;
};

export default smithers((ctx: any) => {
  const input = (ctx.input ?? {}) as PluginJobWorkflowInput;

  return (
    <Workflow name="plugin.job">
      <Task id="plugin.job.execute" output={outputs.runResult}>
        {async () => runPluginJobWorkflow(ctx.runId, input)}
      </Task>
    </Workflow>
  );
});

async function runPluginJobWorkflow(workflowRunId: string, input: PluginJobWorkflowInput) {
  if (!input.pluginId || !input.jobKey) {
    return {
      status: "failed" as const,
      summary: "pluginId and jobKey are required",
      costCents: 0,
      error: "pluginId and jobKey are required",
    };
  }

  const result = await runPluginJob({
    pluginId: input.pluginId,
    jobKey: input.jobKey,
    trigger: input.trigger ?? "manual",
    metadata: input.metadata,
    runId: input.runId ?? workflowRunId,
  });

  return {
    status: result.status === "succeeded" ? "succeeded" as const : "failed" as const,
    summary:
      result.status === "succeeded"
        ? `Plugin job ${input.jobKey} completed`
        : `Plugin job ${input.jobKey} failed`,
    costCents: 0,
    error: result.error,
  };
}
