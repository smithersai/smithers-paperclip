import type { ServerConfig } from "../config.js";

export const INTERNAL_GATEWAY_TOKEN =
  process.env.SMITHERS_GATEWAY_TOKEN ?? "internal";

export function gatewayPortForConfig(config: Pick<ServerConfig, "port">): number {
  const explicitPort = process.env.SMITHERS_GATEWAY_PORT;
  return explicitPort ? parseInt(explicitPort, 10) : config.port + 1;
}
