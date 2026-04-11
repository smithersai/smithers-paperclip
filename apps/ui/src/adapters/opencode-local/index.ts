import type { UIAdapterModule } from "../types";
import { parseGenericStdoutLine, buildGenericAdapterConfig } from "../adapter-utils";
import { OpenCodeLocalConfigFields } from "./config-fields";

export const openCodeLocalUIAdapter: UIAdapterModule = {
  type: "opencode_local",
  label: "OpenCode (local)",
  parseStdoutLine: parseGenericStdoutLine,
  ConfigFields: OpenCodeLocalConfigFields,
  buildAdapterConfig: buildGenericAdapterConfig,
};
