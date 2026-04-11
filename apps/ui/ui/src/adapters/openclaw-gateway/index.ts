import type { UIAdapterModule } from "../types";
import { parseGenericStdoutLine, buildGenericAdapterConfig } from "../adapter-utils";
import { OpenClawGatewayConfigFields } from "./config-fields";

export const openClawGatewayUIAdapter: UIAdapterModule = {
  type: "openclaw_gateway",
  label: "OpenClaw Gateway",
  parseStdoutLine: parseGenericStdoutLine,
  ConfigFields: OpenClawGatewayConfigFields,
  buildAdapterConfig: buildGenericAdapterConfig,
};
