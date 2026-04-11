import type { UIAdapterModule } from "../types";
import { parseGenericStdoutLine, buildGenericAdapterConfig } from "../adapter-utils";
import { CodexLocalConfigFields } from "./config-fields";

export const codexLocalUIAdapter: UIAdapterModule = {
  type: "codex_local",
  label: "Codex (local)",
  parseStdoutLine: parseGenericStdoutLine,
  ConfigFields: CodexLocalConfigFields,
  buildAdapterConfig: buildGenericAdapterConfig,
};
