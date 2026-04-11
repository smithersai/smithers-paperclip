/**
 * Runtime adapter discovery and compatibility mutation routes.
 *
 * Discovery endpoints mirror Paperclip contracts. Mutation endpoints that
 * previously returned fabricated success responses now fail explicitly until
 * adapter parity ticket 036 is completed.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { httpError } from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";
import {
  detectRuntimeModel,
  listRuntimeModels,
  normalizeRuntimeType,
  runtimeCatalog,
  runtimeConfigSchema,
  testRuntimeEnvironment,
} from "../../agents/factory.js";

const ADAPTER_PARITY_TICKET = "036-runtime-adapter-parity";

type Db = ReturnType<typeof getSqlite>;
type Row = Record<string, unknown>;

export function runtimeAdapterRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/skills/available", (c) => {
    const db = getSqlite();
    const columns = tableColumns(db, "company_skills");
    const sourceType = columns.has("source_type") ? "source_type" : "'manual' AS source_type";
    const trustLevel = columns.has("trust_level") ? "trust_level" : "'markdown_only' AS trust_level";
    const compatibility = columns.has("compatibility") ? "compatibility" : "'unknown' AS compatibility";
    const rows = safeAll(
      db,
      `SELECT DISTINCT key, name, description, ${sourceType}, ${trustLevel}, ${compatibility}
       FROM company_skills
       ORDER BY name ASC`,
    );
    return c.json({ skills: rows });
  });

  app.get("/companies/:companyId/adapters/:type/models", companyScopeMiddleware(), (c) =>
    c.json(listRuntimeModels(c.req.param("type") as string)),
  );

  app.get("/companies/:companyId/adapters/:type/detect-model", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const type = c.req.param("type") as string;
    const normalizedType = normalizeRuntimeType(type);
    const rows = safeAll(
      getSqlite(),
      "SELECT runtime_type, runtime_config FROM agents WHERE company_id = ? AND status != 'terminated' ORDER BY updated_at DESC",
      [companyId],
    );
    const runtimeConfigs = rows
      .filter((row) => normalizeRuntimeType(String(row.runtime_type ?? "")) === normalizedType)
      .map((row) => parseJson(row.runtime_config, {}))
      .filter(isPlainRecord);
    return c.json(detectRuntimeModel(type, runtimeConfigs));
  });

  app.post("/companies/:companyId/adapters/:type/test-environment", companyScopeMiddleware(), async (c) => {
    const type = c.req.param("type") as string;
    const body = await c.req.json().catch(() => ({} as Row));
    const adapterConfig = isPlainRecord(body.adapterConfig)
      ? body.adapterConfig
      : isPlainRecord(body.runtimeConfig)
        ? body.runtimeConfig
        : {};
    return c.json(await testRuntimeEnvironment(type, adapterConfig, {
      workingDirectory: typeof body.cwd === "string" ? body.cwd : undefined,
      env: stringRecord(body.env),
    }));
  });

  app.get("/adapters", (c) => c.json(runtimeCatalog()));
  app.get("/adapters/:type/config-schema", (c) =>
    c.json(runtimeConfigSchema(c.req.param("type") as string)),
  );

  app.post("/adapters/install", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return deferredAdapterMutation(
      c,
      `Adapter installation is not implemented yet for ${String(body?.type ?? body?.packageName ?? "requested adapter")}.`,
    );
  });

  app.delete("/adapters/:type", (c) => {
    const type = c.req.param("type") as string;
    if (!isKnownAdapterType(type)) {
      return httpError(c, 404, "NOT_FOUND", "Adapter type not found");
    }
    return deferredAdapterMutation(c, `Adapter uninstall is not implemented for ${type}.`);
  });

  app.patch("/adapters/:type", (c) => {
    const type = c.req.param("type") as string;
    if (!isKnownAdapterType(type)) {
      return httpError(c, 404, "NOT_FOUND", "Adapter type not found");
    }
    return deferredAdapterMutation(c, `Adapter enable/disable is not implemented for ${type}.`);
  });

  app.patch("/adapters/:type/override", (c) => {
    const type = c.req.param("type") as string;
    if (!isKnownAdapterType(type)) {
      return httpError(c, 404, "NOT_FOUND", "Adapter type not found");
    }
    return deferredAdapterMutation(c, `Adapter override controls are not implemented for ${type}.`);
  });

  app.post("/adapters/:type/reload", (c) => {
    const type = c.req.param("type") as string;
    if (!isKnownAdapterType(type)) {
      return httpError(c, 404, "NOT_FOUND", "Adapter type not found");
    }
    return deferredAdapterMutation(c, `Adapter reload is not implemented for ${type}.`);
  });

  app.post("/adapters/:type/reinstall", (c) => {
    const type = c.req.param("type") as string;
    if (!isKnownAdapterType(type)) {
      return httpError(c, 404, "NOT_FOUND", "Adapter type not found");
    }
    return deferredAdapterMutation(c, `Adapter reinstall is not implemented for ${type}.`);
  });

  return app;
}

function deferredAdapterMutation(c: any, message: string) {
  return c.json(
    {
      error: {
        code: "NOT_IMPLEMENTED",
        message,
      },
      details: {
        ticket: ADAPTER_PARITY_TICKET,
        blockedFromRelease: true,
      },
    },
    501,
  );
}

function tableColumns(db: Db, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function safeAll(db: Db, sql: string, params: any[] = []): Row[] {
  try {
    return db.prepare(sql).all(...params) as Row[];
  } catch {
    return [];
  }
}

function parseJson(value: unknown, fallback: Record<string, unknown>): Record<string, unknown> {
  if (value == null) return fallback;
  if (isPlainRecord(value)) return value;
  if (typeof value !== "string") return fallback;
  try {
    const parsed = JSON.parse(value);
    return isPlainRecord(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function isKnownAdapterType(type: string): boolean {
  const normalized = normalizeRuntimeType(type);
  return runtimeCatalog().some((entry) => normalizeRuntimeType(entry.type) === normalized);
}
