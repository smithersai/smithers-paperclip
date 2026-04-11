import type { ServerConfig } from "../config.js";
import { gatewayPortForConfig, INTERNAL_GATEWAY_TOKEN } from "./gateway-config.js";

export class WorkflowRunServiceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "WorkflowRunServiceError";
    this.code = code;
  }
}

type GatewayResponse = {
  ok?: boolean;
  payload?: unknown;
  error?: {
    code?: string;
    message?: string;
  };
};

async function gatewayRpc(
  config: Pick<ServerConfig, "port">,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${gatewayPortForConfig(config)}/rpc`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${INTERNAL_GATEWAY_TOKEN}`,
      "Connection": "close",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      id: typeof params.runId === "string" ? params.runId : `${method}:${Date.now()}`,
      method,
      params,
    }),
  });

  const body = await response.json().catch(() => null) as GatewayResponse | null;
  if (!response.ok || !body?.ok) {
    const code = body?.error?.code ?? `HTTP_${response.status}`;
    const message = body?.error?.message ?? `Gateway RPC ${method} failed with HTTP ${response.status}`;
    throw new WorkflowRunServiceError(code, message);
  }

  return body.payload;
}

export async function startWorkflowRun(
  config: Pick<ServerConfig, "port">,
  params: {
    workflow: string;
    runId: string;
    input: Record<string, unknown>;
    auth?: Record<string, unknown>;
  },
): Promise<unknown> {
  return gatewayRpc(config, "runs.create", {
    workflow: params.workflow,
    runId: params.runId,
    input: params.input,
    auth: params.auth,
  });
}

export async function cancelWorkflowRun(
  config: Pick<ServerConfig, "port">,
  runId: string,
): Promise<{ runId: string; status: string }> {
  const payload = await gatewayRpc(config, "runs.cancel", { runId }) as Record<string, unknown>;
  return {
    runId: typeof payload.runId === "string" ? payload.runId : runId,
    status: typeof payload.status === "string" ? payload.status : "unknown",
  };
}
