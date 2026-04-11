import type { UIAdapterModule } from "../types";
import { parseGenericStdoutLine, buildGenericAdapterConfig } from "../adapter-utils";
import { GeminiLocalConfigFields } from "./config-fields";

export const geminiLocalUIAdapter: UIAdapterModule = {
  type: "gemini_local",
  label: "Gemini CLI (local)",
  parseStdoutLine: parseGenericStdoutLine,
  ConfigFields: GeminiLocalConfigFields,
  buildAdapterConfig: buildGenericAdapterConfig,
};
