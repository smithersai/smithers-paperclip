import type { UIAdapterModule } from "../types";
import { parseGenericStdoutLine, buildGenericAdapterConfig } from "../adapter-utils";
import { ClaudeLocalConfigFields } from "./config-fields";

export const claudeLocalUIAdapter: UIAdapterModule = {
  type: "claude_local",
  label: "Claude Code (local)",
  parseStdoutLine: parseGenericStdoutLine,
  ConfigFields: ClaudeLocalConfigFields,
  buildAdapterConfig: buildGenericAdapterConfig,
};
