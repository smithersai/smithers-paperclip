import { Gateway } from "smithers-orchestrator";
import { randomBytes } from "node:crypto";
import type { ServerConfig } from "../config.js";
import { registerWorkflows } from "./index.js";

export const INTERNAL_GATEWAY_TOKEN =
  process.env.SMITHERS_GATEWAY_TOKEN ?? randomBytes(32).toString("base64url");

export function gatewayPortForConfig(config: Pick<ServerConfig, "port">): number {
  const explicitPort = process.env.SMITHERS_GATEWAY_PORT;
  return explicitPort ? parseInt(explicitPort, 10) : config.port + 1;
}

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
  return gateway;
}

export async function invokeWorkflowRun(
  config: Pick<ServerConfig, "port">,
  params: {
    workflow: string;
    runId: string;
    input: Record<string, unknown>;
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
      params,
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
