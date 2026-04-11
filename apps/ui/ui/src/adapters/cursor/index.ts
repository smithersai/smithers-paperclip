import type { UIAdapterModule } from "../types";
import { parseGenericStdoutLine, buildGenericAdapterConfig } from "../adapter-utils";
import { CursorLocalConfigFields } from "./config-fields";

export const cursorLocalUIAdapter: UIAdapterModule = {
  type: "cursor",
  label: "Cursor CLI (local)",
  parseStdoutLine: parseGenericStdoutLine,
  ConfigFields: CursorLocalConfigFields,
  buildAdapterConfig: buildGenericAdapterConfig,
};
