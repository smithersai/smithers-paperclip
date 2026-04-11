import type { UIAdapterModule } from "../types";
import { parseGenericStdoutLine } from "../adapter-utils";
import { SchemaConfigFields, buildSchemaAdapterConfig } from "../schema-config-fields";

export const hermesLocalUIAdapter: UIAdapterModule = {
  type: "hermes_local",
  label: "Hermes Agent",
  parseStdoutLine: parseGenericStdoutLine,
  ConfigFields: SchemaConfigFields,
  buildAdapterConfig: buildSchemaAdapterConfig,
};
