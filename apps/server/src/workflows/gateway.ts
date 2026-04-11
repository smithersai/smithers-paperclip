import { Gateway } from "smithers-orchestrator";
import type { ServerConfig } from "../config.js";
import { routineService } from "../domain/services/routine-service.js";
import { registerWorkflows } from "./index.js";
import { routineSchedulerTick } from "./routine-dispatch.workflow.js";
import { gatewayPortForConfig, INTERNAL_GATEWAY_TOKEN } from "./gateway-config.js";

export { gatewayPortForConfig, INTERNAL_GATEWAY_TOKEN };

export function createWorkflowGateway(): Gateway {
  const gateway = new Gateway({
    auth: {
      mode: "token",
      tokens: {
        [INTERNAL_GATEWAY_TOKEN]: {
          role: "operator",
          scopes: ["*"],
          userId: "paperclip-server",
        },
      },
    },
  });
  registerWorkflows(gateway);
  seedRoutineSchedules(gateway);
  return gateway;
}

function seedRoutineSchedules(gateway: Gateway) {
  try {
    routineService.registerActiveScheduleTriggers(gateway, routineSchedulerTick);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[paperclip-smithers] routine startup cron registration skipped: ${message}`);
  }
}

export async function invokeWorkflowRun(
  config: Pick<ServerConfig, "port">,
  params: {
    workflow: string;
    runId: string;
    input: Record<string, unknown>;
    auth?: Record<string, unknown>;
  },
): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${gatewayPortForConfig(config)}/rpc`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${INTERNAL_GATEWAY_TOKEN}`,
      "Connection": "close",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      id: params.runId,
      method: "runs.create",
      params: {
        workflow: params.workflow,
        runId: params.runId,
        input: params.input,
        auth: params.auth,
      },
    }),
  });

  const body = await response.json().catch(() => null) as
    | { ok?: boolean; payload?: unknown; error?: { code?: string; message?: string } }
    | null;

  if (!response.ok || !body?.ok) {
    const message = body?.error?.message ?? `Gateway RPC failed with HTTP ${response.status}`;
    throw new Error(message);
  }

  return body.payload;
}
