import { createSmithers } from "smithers-orchestrator";
import type { CreateSmithersApi } from "smithers-orchestrator";
import { z } from "zod";
import { productSchemas } from "./index.js";

const SMITHERS_RESERVED_COLUMN_ALIASES = {
  runId: "productRunId",
  nodeId: "productNodeId",
  iteration: "productIteration",
} as const satisfies Record<string, string>;

export const smithersProductSchemas = remapReservedSchemaColumns(productSchemas);

export type ProductSchemaRegistry = CreateSmithersApi<typeof smithersProductSchemas>;

export type ProductSchemaName = keyof typeof productSchemas;

export function createProductSchemaRegistry(dbPath: string): ProductSchemaRegistry {
  return createSmithers(smithersProductSchemas, { dbPath });
}

export function productSchemaTableNames(): string[] {
  return Object.keys(productSchemas).map(camelToSnake).sort();
}

function camelToSnake(value: string): string {
  return value.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
}

function remapReservedSchemaColumns<T extends Record<string, z.ZodObject<any>>>(schemas: T) {
  const entries = Object.entries(schemas).map(([name, schema]) => [name, remapSchemaColumns(schema)]);
  return Object.fromEntries(entries) as { [K in keyof T]: z.ZodObject<any> };
}

function remapSchemaColumns(schema: z.ZodObject<any>): z.ZodObject<any> {
  const remappedShape: Record<string, z.ZodTypeAny> = {};
  for (const [key, fieldSchema] of Object.entries(schema.shape)) {
    const remappedKey = SMITHERS_RESERVED_COLUMN_ALIASES[key as keyof typeof SMITHERS_RESERVED_COLUMN_ALIASES] ?? key;
    if (remappedKey in remappedShape) {
      throw new Error(`Reserved Smithers column alias collision for schema field '${key}'`);
    }
    remappedShape[remappedKey] = fieldSchema as z.ZodTypeAny;
  }
  return z.object(remappedShape);
}
