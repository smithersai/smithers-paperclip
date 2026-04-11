/**
 * Company skills routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import {
  toJson,
  enrichRow,
  httpError,
  paginate,
  nowEpoch,
  slugify,
  requireCompanyAccess,
} from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

type Db = ReturnType<typeof getSqlite>;
type SkillRow = Record<string, unknown>;
type StoredSkill = SkillRow & { id: string; company_id: string };

const allowedEndpointMethods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

const builtInSkills = [
  {
    key: "paperclip.summarize-thread",
    name: "Summarize Thread",
    description: "Summarize issue comments into an operator-ready update.",
    version: "1.0.0",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        issueId: { type: "string" },
        audience: { type: "string", enum: ["board", "engineering", "customer"] },
      },
      required: ["issueId"],
    },
  },
  {
    key: "paperclip.release-checklist",
    name: "Release Checklist",
    description: "Generate a release readiness checklist from issue context.",
    version: "1.0.0",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        projectId: { type: "string" },
        includeRollback: { type: "boolean" },
      },
      required: ["projectId"],
    },
  },
  {
    key: "paperclip.risk-review",
    name: "Risk Review",
    description: "Produce risk and mitigation notes for a change set.",
    version: "1.0.0",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        changeSummary: { type: "string" },
        severity: { type: "string", enum: ["low", "medium", "high", "critical"] },
      },
      required: ["changeSummary"],
    },
  },
];

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== "string") return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function tableColumns(db: Db, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function normalizeSkillRow(row: unknown) {
  const json = toJson(enrichRow(row as Record<string, unknown>, "skill"));
  return {
    ...json,
    schema: isObject(json.schema) ? json.schema : {},
    endpointUrl: typeof json.endpointUrl === "string" ? json.endpointUrl : null,
    endpointMethod: typeof json.endpointMethod === "string" ? json.endpointMethod : "POST",
    version: typeof json.version === "string" ? json.version : null,
    active: json.active === undefined ? true : Boolean(json.active),
    invocationCount: Number(json.invocationCount ?? 0),
    lastInvokedAt: json.lastInvokedAt ?? null,
  };
}

function findSkill(db: Db, companyId: string, idOrKey: string): StoredSkill | null {
  const row = db
    .prepare(
      "SELECT * FROM company_skills WHERE company_id = ? AND (id = ? OR key = ? OR slug = ?)"
    )
    .get(companyId, idOrKey, idOrKey, idOrKey) as StoredSkill | undefined;
  return row ?? null;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function endpointMethod(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "POST";
  return allowedEndpointMethods.has(normalized) ? normalized : "POST";
}

function bumpPatchVersion(current: unknown): string {
  if (typeof current !== "string") return "1.0.0";
  const match = current.trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return "1.0.0";
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  return `${major}.${minor}.${patch + 1}`;
}

function validateAgainstSchema(schema: unknown, value: unknown, path = "input"): string[] {
  if (!isObject(schema)) return [];
  const errors: string[] = [];

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${path} must be one of: ${schema.enum.join(", ")}`);
    return errors;
  }

  if (Array.isArray(schema.type)) {
    const optionErrors = schema.type.map((entry) =>
      validateAgainstSchema({ ...schema, type: entry }, value, path),
    );
    if (optionErrors.some((entry) => entry.length === 0)) {
      return [];
    }
    return optionErrors[0] ?? [];
  }

  switch (schema.type) {
    case "object": {
      if (!isObject(value)) {
        return [`${path} must be an object`];
      }
      const properties = isObject(schema.properties) ? schema.properties : {};
      const required = Array.isArray(schema.required)
        ? schema.required.filter((entry) => typeof entry === "string")
        : [];
      for (const key of required) {
        if (!(key in value)) {
          errors.push(`${path}.${key} is required`);
        }
      }
      for (const [key, propertySchema] of Object.entries(properties)) {
        if (!(key in value)) continue;
        errors.push(
          ...validateAgainstSchema(
            propertySchema,
            (value as Record<string, unknown>)[key],
            `${path}.${key}`,
          ),
        );
      }
      return errors;
    }
    case "array": {
      if (!Array.isArray(value)) {
        return [`${path} must be an array`];
      }
      if (schema.items) {
        value.forEach((entry, index) => {
          errors.push(...validateAgainstSchema(schema.items, entry, `${path}[${index}]`));
        });
      }
      return errors;
    }
    case "string":
      return typeof value === "string" ? [] : [`${path} must be a string`];
    case "number":
      return typeof value === "number" ? [] : [`${path} must be a number`];
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
        ? []
        : [`${path} must be an integer`];
    case "boolean":
      return typeof value === "boolean" ? [] : [`${path} must be a boolean`];
    case "null":
      return value === null ? [] : [`${path} must be null`];
    default:
      return [];
  }
}

function persistedSchema(body: Record<string, unknown>): Record<string, unknown> {
  if (isObject(body.schema)) return body.schema;
  if (isObject(body.inputSchema)) return body.inputSchema;
  if (isObject(body.parametersSchema)) return body.parametersSchema;
  return {};
}

function ensureSkillExists(c: any, db: Db, companyId: string, skillId: string): StoredSkill | Response {
  const row = findSkill(db, companyId, skillId);
  if (!row) {
    return httpError(c, 404, "NOT_FOUND", "Skill not found");
  }
  return row;
}

export function skillRoutes() {
  const app = new Hono<AppEnv>();

  // GET /companies/:companyId/skills — list company skills
  app.get(
    "/companies/:companyId/skills",
    companyScopeMiddleware(),
    (c) => {
      const companyId = c.req.param("companyId") as string;
      const db = getSqlite();
      const { limit, offset } = paginate(c);

      const rows = db
        .prepare(
          "SELECT * FROM company_skills WHERE company_id = ? ORDER BY name ASC LIMIT ? OFFSET ?"
        )
        .all(companyId, limit, offset);

      return c.json(rows.map((row) => normalizeSkillRow(row)));
    }
  );

  // POST /companies/:companyId/skills — create skill
  app.post(
    "/companies/:companyId/skills",
    companyScopeMiddleware(),
    async (c) => {
      const companyId = c.req.param("companyId") as string;
      const raw = await c.req.json().catch(() => ({}));
      const body = isObject(raw.data) ? raw.data : raw;
      const db = getSqlite();

      if (!body.name || typeof body.name !== "string" || body.name.trim() === "") {
        return httpError(c, 400, "VALIDATION", "name is required");
      }

      const key = optionalString(body.key) ?? slugify(body.name);
      const slug = optionalString(body.slug) ?? slugify(body.name);

      const existingKey = db
        .prepare("SELECT id FROM company_skills WHERE company_id = ? AND key = ?")
        .get(companyId, key);
      if (existingKey) {
        return httpError(c, 409, "DUPLICATE", "A skill with this key already exists");
      }

      const existingSlug = db
        .prepare("SELECT id FROM company_skills WHERE company_id = ? AND slug = ?")
        .get(companyId, slug);
      if (existingSlug) {
        return httpError(c, 409, "DUPLICATE", "A skill with this slug already exists");
      }

      const columns = tableColumns(db, "company_skills");
      const now = nowEpoch();
      const id = randomUUID();
      const values: Record<string, unknown> = {
        id,
        company_id: companyId,
        key,
        slug,
        name: body.name,
        description: optionalString(body.description),
        markdown: optionalString(body.markdown) ?? "",
        source_type: optionalString(body.sourceType) ?? "catalog",
        source_locator: optionalString(body.sourceLocator),
        source_ref: optionalString(body.sourceRef),
        trust_level: optionalString(body.trustLevel) ?? "markdown_only",
        compatibility: optionalString(body.compatibility) ?? "unknown",
        file_inventory: JSON.stringify(Array.isArray(body.fileInventory) ? body.fileInventory : []),
        metadata: isObject(body.metadata) ? JSON.stringify(body.metadata) : null,
        created_at: now,
        updated_at: now,
      };

      if (columns.has("schema")) values.schema = JSON.stringify(persistedSchema(body));
      if (columns.has("endpoint_url")) values.endpoint_url = optionalString(body.endpointUrl);
      if (columns.has("endpoint_method")) values.endpoint_method = endpointMethod(body.endpointMethod);
      if (columns.has("version")) values.version = optionalString(body.version) ?? "1.0.0";
      if (columns.has("active")) values.active = body.active === false ? 0 : 1;
      if (columns.has("invocation_count")) values.invocation_count = 0;
      if (columns.has("last_invoked_at")) values.last_invoked_at = null;

      const fields = Object.keys(values).filter((field) => columns.has(field));
      const statement = db.prepare(
        `INSERT INTO company_skills (${fields.map((field) => `"${field}"`).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`,
      );
      (statement.run as (...args: any[]) => unknown)(...fields.map((field) => values[field]));

      const row = db.prepare("SELECT * FROM company_skills WHERE id = ?").get(id);
      return c.json(normalizeSkillRow(row), 201);
    }
  );

  // PATCH /companies/:companyId/skills/:skillId — update skill metadata/config
  app.patch(
    "/companies/:companyId/skills/:skillId",
    companyScopeMiddleware(),
    async (c) => {
      const companyId = c.req.param("companyId") as string;
      const skillId = c.req.param("skillId") as string;
      const raw = await c.req.json().catch(() => ({}));
      const body = isObject(raw.data) ? raw.data : raw;
      const db = getSqlite();
      const existing = ensureSkillExists(c, db, companyId, skillId);
      if (existing instanceof Response) return existing;

      const columns = tableColumns(db, "company_skills");
      const patch: Record<string, unknown> = {};

      if ("name" in body) patch.name = optionalString(body.name) ?? existing.name;
      if ("description" in body) patch.description = optionalString(body.description);
      if ("markdown" in body) patch.markdown = optionalString(body.markdown) ?? "";
      if ("sourceType" in body) patch.source_type = optionalString(body.sourceType);
      if ("sourceLocator" in body) patch.source_locator = optionalString(body.sourceLocator);
      if ("sourceRef" in body) patch.source_ref = optionalString(body.sourceRef);
      if ("trustLevel" in body) patch.trust_level = optionalString(body.trustLevel);
      if ("compatibility" in body) patch.compatibility = optionalString(body.compatibility);
      if ("fileInventory" in body) {
        patch.file_inventory = JSON.stringify(Array.isArray(body.fileInventory) ? body.fileInventory : []);
      }
      if ("metadata" in body) {
        patch.metadata = isObject(body.metadata) ? JSON.stringify(body.metadata) : null;
      }
      if ("schema" in body || "inputSchema" in body || "parametersSchema" in body) {
        patch.schema = JSON.stringify(persistedSchema(body));
      }
      if ("endpointUrl" in body) patch.endpoint_url = optionalString(body.endpointUrl);
      if ("endpointMethod" in body) patch.endpoint_method = endpointMethod(body.endpointMethod);
      if ("version" in body) patch.version = optionalString(body.version) ?? bumpPatchVersion(existing.version);
      if ("active" in body) patch.active = body.active === false ? 0 : 1;

      patch.updated_at = nowEpoch();
      const fields = Object.keys(patch).filter((field) => columns.has(field));
      if (fields.length === 0) {
        return httpError(c, 400, "VALIDATION", "No valid fields to update");
      }

      const statement = db.prepare(
        `UPDATE company_skills SET ${fields.map((field) => `"${field}" = ?`).join(", ")} WHERE id = ? AND company_id = ?`,
      );
      (statement.run as (...args: any[]) => unknown)(
        ...fields.map((field) => patch[field]),
        existing.id,
        companyId,
      );

      const row = db.prepare("SELECT * FROM company_skills WHERE id = ?").get(existing.id);
      return c.json(normalizeSkillRow(row));
    },
  );

  // POST /companies/:companyId/skills/:skillId/invoke — validate input and run skill
  app.post(
    "/companies/:companyId/skills/:skillId/invoke",
    companyScopeMiddleware(),
    async (c) => {
      const companyId = c.req.param("companyId") as string;
      const skillId = c.req.param("skillId") as string;
      const raw = await c.req.json().catch(() => ({}));
      const body = isObject(raw) ? raw : {};
      const db = getSqlite();
      const skill = ensureSkillExists(c, db, companyId, skillId);
      if (skill instanceof Response) return skill;

      const isActive = skill.active === undefined ? true : Number(skill.active) === 1;
      if (!isActive) {
        return httpError(c, 409, "INACTIVE", "Skill is deactivated");
      }

      const input = isObject(body.input)
        ? body.input
        : isObject(body.params)
          ? body.params
          : {};
      const schema = parseJson<Record<string, unknown>>(skill.schema, {});
      const validationErrors = validateAgainstSchema(schema, input);
      if (validationErrors.length > 0) {
        return httpError(c, 400, "VALIDATION", validationErrors[0] ?? "Invalid skill input");
      }

      const endpointUrl = optionalString(skill.endpoint_url);
      const method = endpointMethod(skill.endpoint_method);
      let result: unknown;

      if (endpointUrl) {
        const actor = c.get("actor") as { type?: string; id?: string } | undefined;
        const response = await fetch(endpointUrl, {
          method,
          headers: {
            "Content-Type": "application/json",
          },
          body: method === "GET"
            ? undefined
            : JSON.stringify({
                skillId: skill.id,
                key: skill.key,
                companyId,
                input,
                context: {
                  actorType: actor?.type ?? "none",
                  actorId: actor?.id ?? null,
                },
              }),
        }).catch((error) => ({ ok: false, status: 0, text: async () => String(error) } as Response));

        const text = await response.text().catch(() => "");
        result = parseJson(text, text);
        if (!response.ok) {
          return httpError(
            c,
            502,
            "SKILL_ENDPOINT_ERROR",
            `Skill endpoint request failed (HTTP ${response.status || 0})`,
          );
        }
      } else {
        result = {
          ok: true,
          summary: `Invoked ${String(skill.key)} locally`,
          input,
          markdown: typeof skill.markdown === "string" ? skill.markdown : "",
        };
      }

      const columns = tableColumns(db, "company_skills");
      const now = nowEpoch();
      const updates: string[] = ["updated_at = ?"];
      const values: unknown[] = [now];
      if (columns.has("invocation_count")) {
        updates.push("invocation_count = COALESCE(invocation_count, 0) + 1");
      }
      if (columns.has("last_invoked_at")) {
        updates.push("last_invoked_at = ?");
        values.push(now);
      }
      values.push(skill.id, companyId);

      db.prepare(`UPDATE company_skills SET ${updates.join(", ")} WHERE id = ? AND company_id = ?`)
        .run(...(values as any[]));

      const row = db.prepare("SELECT * FROM company_skills WHERE id = ?").get(skill.id);
      return c.json({
        skill: normalizeSkillRow(row),
        result,
      });
    },
  );

  // POST /companies/:companyId/skills/:skillId/version — bump or set version
  app.post(
    "/companies/:companyId/skills/:skillId/version",
    companyScopeMiddleware(),
    async (c) => {
      const companyId = c.req.param("companyId") as string;
      const skillId = c.req.param("skillId") as string;
      const raw = await c.req.json().catch(() => ({}));
      const body = isObject(raw) ? raw : {};
      const db = getSqlite();
      const skill = ensureSkillExists(c, db, companyId, skillId);
      if (skill instanceof Response) return skill;

      const version = optionalString(body.version) ?? bumpPatchVersion(skill.version);
      db.prepare(
        "UPDATE company_skills SET version = ?, updated_at = ? WHERE id = ? AND company_id = ?",
      ).run(version, nowEpoch(), skill.id, companyId);

      const row = db.prepare("SELECT * FROM company_skills WHERE id = ?").get(skill.id);
      return c.json(normalizeSkillRow(row));
    },
  );

  // POST /companies/:companyId/skills/:skillId/deactivate — soft disable
  app.post(
    "/companies/:companyId/skills/:skillId/deactivate",
    companyScopeMiddleware(),
    (c) => {
      const companyId = c.req.param("companyId") as string;
      const skillId = c.req.param("skillId") as string;
      const db = getSqlite();
      const skill = ensureSkillExists(c, db, companyId, skillId);
      if (skill instanceof Response) return skill;

      db.prepare("UPDATE company_skills SET active = 0, updated_at = ? WHERE id = ? AND company_id = ?")
        .run(nowEpoch(), skill.id, companyId);
      const row = db.prepare("SELECT * FROM company_skills WHERE id = ?").get(skill.id);
      return c.json(normalizeSkillRow(row));
    },
  );

  // POST /companies/:companyId/skills/:skillId/activate — re-enable skill
  app.post(
    "/companies/:companyId/skills/:skillId/activate",
    companyScopeMiddleware(),
    (c) => {
      const companyId = c.req.param("companyId") as string;
      const skillId = c.req.param("skillId") as string;
      const db = getSqlite();
      const skill = ensureSkillExists(c, db, companyId, skillId);
      if (skill instanceof Response) return skill;

      db.prepare("UPDATE company_skills SET active = 1, updated_at = ? WHERE id = ? AND company_id = ?")
        .run(nowEpoch(), skill.id, companyId);
      const row = db.prepare("SELECT * FROM company_skills WHERE id = ?").get(skill.id);
      return c.json(normalizeSkillRow(row));
    },
  );

  // GET /skills/built-ins — built-in skill registry
  app.get("/skills/built-ins", (c) => {
    return c.json({ skills: builtInSkills });
  });

  // GET /skills/built-ins/:key — built-in skill detail
  app.get("/skills/built-ins/:key", (c) => {
    const key = c.req.param("key") as string;
    const skill = builtInSkills.find((entry) => entry.key === key);
    if (!skill) {
      return httpError(c, 404, "NOT_FOUND", "Built-in skill not found");
    }
    return c.json(skill);
  });

  // PATCH /skills/:id — legacy top-level update route
  app.patch("/skills/:id", async (c) => {
    const id = c.req.param("id") as string;
    const raw = await c.req.json().catch(() => ({}));
    const body = isObject(raw.data) ? raw.data : raw;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM company_skills WHERE id = ?")
      .get(id) as StoredSkill | undefined;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Skill not found");
    }
    const accessError = requireCompanyAccess(c, String(existing.company_id));
    if (accessError) return accessError;

    const columns = tableColumns(db, "company_skills");
    const patch: Record<string, unknown> = {};
    if ("name" in body) patch.name = optionalString(body.name) ?? existing.name;
    if ("description" in body) patch.description = optionalString(body.description);
    if ("markdown" in body) patch.markdown = optionalString(body.markdown) ?? "";
    if ("sourceType" in body) patch.source_type = optionalString(body.sourceType);
    if ("sourceLocator" in body) patch.source_locator = optionalString(body.sourceLocator);
    if ("sourceRef" in body) patch.source_ref = optionalString(body.sourceRef);
    if ("trustLevel" in body) patch.trust_level = optionalString(body.trustLevel);
    if ("compatibility" in body) patch.compatibility = optionalString(body.compatibility);
    if ("fileInventory" in body) patch.file_inventory = JSON.stringify(Array.isArray(body.fileInventory) ? body.fileInventory : []);
    if ("metadata" in body) patch.metadata = isObject(body.metadata) ? JSON.stringify(body.metadata) : null;
    if ("schema" in body || "inputSchema" in body || "parametersSchema" in body) {
      patch.schema = JSON.stringify(persistedSchema(body));
    }
    if ("endpointUrl" in body) patch.endpoint_url = optionalString(body.endpointUrl);
    if ("endpointMethod" in body) patch.endpoint_method = endpointMethod(body.endpointMethod);
    if ("version" in body) patch.version = optionalString(body.version) ?? bumpPatchVersion(existing.version);
    if ("active" in body) patch.active = body.active === false ? 0 : 1;
    patch.updated_at = nowEpoch();

    const fields = Object.keys(patch).filter((field) => columns.has(field));
    if (fields.length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    const statement = db.prepare(
      `UPDATE company_skills SET ${fields.map((field) => `"${field}" = ?`).join(", ")} WHERE id = ?`,
    );
    (statement.run as (...args: any[]) => unknown)(...fields.map((field) => patch[field]), id);

    const row = db.prepare("SELECT * FROM company_skills WHERE id = ?").get(id);
    return c.json(normalizeSkillRow(row));
  });

  // DELETE /skills/:id — legacy top-level delete route
  app.delete("/skills/:id", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id, company_id FROM company_skills WHERE id = ?")
      .get(id) as { id: string; company_id: string } | undefined;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Skill not found");
    }
    const accessError = requireCompanyAccess(c, existing.company_id);
    if (accessError) return accessError;

    db.prepare("DELETE FROM company_skills WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  return app;
}
