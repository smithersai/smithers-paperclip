import type { UIAdapterModule } from "../types";
import { parseGenericStdoutLine, buildGenericAdapterConfig } from "../adapter-utils";
import { PiLocalConfigFields } from "./config-fields";

export const piLocalUIAdapter: UIAdapterModule = {
  type: "pi_local",
  label: "Pi (local)",
  parseStdoutLine: parseGenericStdoutLine,
  ConfigFields: PiLocalConfigFields,
  buildAdapterConfig: buildGenericAdapterConfig,
};
