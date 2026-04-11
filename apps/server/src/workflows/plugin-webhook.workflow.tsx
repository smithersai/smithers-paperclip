/** @jsxImportSource smithers-orchestrator */
import { Workflow, Task, smithers, outputs } from "./schemas.js";
import { runPluginWebhook } from "../plugins/runtime.js";

type PluginWebhookWorkflowInput = {
  deliveryId?: string;
  pluginId?: string;
  pluginKey?: string;
  endpointKey?: string;
  payload?: Record<string, unknown>;
  headers?: Record<string, string>;
  requestedAt?: number;
  metadata?: Record<string, unknown>;
};

export default smithers((ctx: any) => {
  const input = (ctx.input ?? {}) as PluginWebhookWorkflowInput;

  return (
    <Workflow name="plugin.webhook">
      <Task id="plugin.webhook.execute" output={outputs.runResult}>
        {async () => runPluginWebhookWorkflow(input)}
      </Task>
    </Workflow>
  );
});

async function runPluginWebhookWorkflow(input: PluginWebhookWorkflowInput) {
  if (!input.pluginId || !input.endpointKey) {
    return {
      status: "failed" as const,
      summary: "pluginId and endpointKey are required",
      costCents: 0,
      error: "pluginId and endpointKey are required",
    };
  }

  const result = await runPluginWebhook({
    deliveryId: input.deliveryId,
    pluginId: input.pluginId,
    endpointKey: input.endpointKey,
    payload: input.payload ?? {},
    headers: input.headers ?? {},
    metadata: input.metadata,
  });

  return {
    status: result.status === "succeeded" ? "succeeded" as const : "failed" as const,
    summary:
      result.status === "succeeded"
        ? `Plugin webhook ${input.endpointKey} processed`
        : `Plugin webhook ${input.endpointKey} failed`,
    costCents: 0,
    error: result.error,
  };
}
