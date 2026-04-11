import type { AppDatabase as Database } from "../domain/db/client.js";
import type { Context } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../domain/db/client.js";

export type PermissionKey =
  | "agents:create"
  | "users:invite"
  | "users:manage_permissions"
  | "tasks:assign"
  | "tasks:assign_scope"
  | "joins:approve";

type PrincipalType = "user" | "agent";

export type ActorLike = {
  type: "none" | "board" | "agent" | "plugin" | "system";
  id: string | null;
  agentId?: string | null;
  companyIds: string[];
  scopes?: string[];
};

const tableColumnCache = new Map<string, Set<string>>();

const COMPANY_PERMISSION_SCOPES: Record<PermissionKey, string[]> = {
  "agents:create": ["agents:create"],
  "users:invite": ["users:invite"],
  "users:manage_permissions": ["users:manage_permissions"],
  "tasks:assign": ["tasks:assign"],
  "tasks:assign_scope": ["tasks:assign_scope"],
  "joins:approve": ["joins:approve"],
};

function tableColumns(db: Database, table: string): Set<string> {
  const cached = tableColumnCache.get(table);
  if (cached) return cached;

  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  const columns = new Set(rows.map((row) => row.name));
  tableColumnCache.set(table, columns);
  return columns;
}

function rowValues(rows: Array<{ company_id?: string; permission_key?: string }>, key: "company_id" | "permission_key"): string[] {
  const unique = new Set<string>();
  for (const row of rows) {
    const value = row[key];
    if (typeof value === "string" && value.length > 0) unique.add(value);
  }
  return [...unique];
}

export function allCompanyIds(db: Database = getSqlite()): string[] {
  const rows = db.prepare("SELECT id FROM companies").all() as { id: string }[];
  return rows.map((row) => row.id);
}

export function isInstanceAdminUser(userId: string, db: Database = getSqlite()): boolean {
  const userColumns = tableColumns(db, "users");
  if (!userColumns.has("is_instance_admin")) return false;
  const row = db
    .prepare("SELECT is_instance_admin FROM users WHERE id = ?")
    .get(userId) as { is_instance_admin: number } | undefined;
  return !!row?.is_instance_admin;
}

export function companyIdsForUser(userId: string, db: Database = getSqlite()): string[] {
  const membershipColumns = tableColumns(db, "company_memberships");
  const whereParts: string[] = [];
  const params: string[] = [];

  if (membershipColumns.has("user_id")) {
    whereParts.push("user_id = ?");
    params.push(userId);
  }
  if (membershipColumns.has("principal_type") && membershipColumns.has("principal_id")) {
    whereParts.push("(principal_type = 'user' AND principal_id = ?)");
    params.push(userId);
  }
  if (whereParts.length === 0) return [];

  let sql = `SELECT DISTINCT company_id FROM company_memberships WHERE (${whereParts.join(" OR ")})`;
  if (membershipColumns.has("status")) {
    sql += " AND (status IS NULL OR status IN ('active', 'pending'))";
  }

  const rows = db.prepare(sql).all(...params) as { company_id: string }[];
  return rowValues(rows, "company_id");
}

export function companyIdsForPrincipal(
  principalType: PrincipalType,
  principalId: string,
  db: Database = getSqlite(),
): string[] {
  const membershipColumns = tableColumns(db, "company_memberships");
  const whereParts: string[] = [];
  const params: string[] = [];

  if (principalType === "user" && membershipColumns.has("user_id")) {
    whereParts.push("user_id = ?");
    params.push(principalId);
  }
  if (membershipColumns.has("principal_type") && membershipColumns.has("principal_id")) {
    whereParts.push("(principal_type = ? AND principal_id = ?)");
    params.push(principalType, principalId);
  }
  if (whereParts.length === 0) return [];

  let sql = `SELECT DISTINCT company_id FROM company_memberships WHERE (${whereParts.join(" OR ")})`;
  if (membershipColumns.has("status")) {
    sql += " AND (status IS NULL OR status IN ('active', 'pending'))";
  }

  const rows = db.prepare(sql).all(...params) as { company_id: string }[];
  return rowValues(rows, "company_id");
}

export function upsertUserCompanyMembership(
  companyId: string,
  userId: string,
  role = "member",
  db: Database = getSqlite(),
) {
  const membershipColumns = tableColumns(db, "company_memberships");
  const now = Math.floor(Date.now() / 1000);

  let existing: { id: string } | undefined;
  if (membershipColumns.has("user_id")) {
    existing = db
      .prepare("SELECT id FROM company_memberships WHERE company_id = ? AND user_id = ? LIMIT 1")
      .get(companyId, userId) as { id: string } | undefined;
  }
  if (!existing && membershipColumns.has("principal_type") && membershipColumns.has("principal_id")) {
    existing = db
      .prepare(
        "SELECT id FROM company_memberships WHERE company_id = ? AND principal_type = 'user' AND principal_id = ? LIMIT 1",
      )
      .get(companyId, userId) as { id: string } | undefined;
  }

  if (existing) {
    const sets: string[] = [];
    const values: any[] = [];
    if (membershipColumns.has("role")) {
      sets.push("role = ?");
      values.push(role);
    }
    if (membershipColumns.has("membership_role")) {
      sets.push("membership_role = ?");
      values.push(role);
    }
    if (membershipColumns.has("status")) {
      sets.push("status = 'active'");
    }
    if (membershipColumns.has("updated_at")) {
      sets.push("updated_at = ?");
      values.push(now);
    }
    if (sets.length > 0) {
      values.push(existing.id);
      db.prepare(`UPDATE company_memberships SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    }
    return existing.id;
  }

  const columns: string[] = ["id", "company_id"];
  const placeholders: string[] = ["?", "?"];
  const values: any[] = [randomUUID(), companyId];

  if (membershipColumns.has("user_id")) {
    columns.push("user_id");
    placeholders.push("?");
    values.push(userId);
  }
  if (membershipColumns.has("role")) {
    columns.push("role");
    placeholders.push("?");
    values.push(role);
  }
  if (membershipColumns.has("principal_type")) {
    columns.push("principal_type");
    placeholders.push("?");
    values.push("user");
  }
  if (membershipColumns.has("principal_id")) {
    columns.push("principal_id");
    placeholders.push("?");
    values.push(userId);
  }
  if (membershipColumns.has("status")) {
    columns.push("status");
    placeholders.push("?");
    values.push("active");
  }
  if (membershipColumns.has("membership_role")) {
    columns.push("membership_role");
    placeholders.push("?");
    values.push(role);
  }
  if (membershipColumns.has("created_at")) {
    columns.push("created_at");
    placeholders.push("?");
    values.push(now);
  }
  if (membershipColumns.has("updated_at")) {
    columns.push("updated_at");
    placeholders.push("?");
    values.push(now);
  }

  db.prepare(
    `INSERT INTO company_memberships (${columns.join(", ")}) VALUES (${placeholders.join(", ")})`,
  ).run(...values);

  return values[0] as string;
}

function actorPrincipal(actor: ActorLike | undefined): { type: PrincipalType; id: string } | null {
  if (!actor || !actor.id || actor.type === "none") return null;
  if (actor.type === "agent") return { type: "agent", id: actor.id };
  if (actor.type === "board") return { type: "user", id: actor.id };
  return null;
}

function actorHasScope(actor: ActorLike | undefined, scope: string): boolean {
  if (!actor?.scopes || actor.scopes.length === 0) return false;
  return actor.scopes.includes("*") || actor.scopes.includes(scope);
}

function grantedPermissionKeys(
  companyId: string,
  principalType: PrincipalType,
  principalId: string,
  db: Database = getSqlite(),
): Set<string> {
  const columns = tableColumns(db, "permission_grants");
  if (!columns.has("company_id") || !columns.has("permission_key")) return new Set();

  let rows: { permission_key: string }[] = [];
  if (columns.has("principal_type") && columns.has("principal_id")) {
    rows = db
      .prepare(
        "SELECT permission_key FROM permission_grants WHERE company_id = ? AND principal_type = ? AND principal_id = ?",
      )
      .all(companyId, principalType, principalId) as { permission_key: string }[];
  } else if (principalType === "user" && columns.has("user_id")) {
    rows = db
      .prepare("SELECT permission_key FROM permission_grants WHERE company_id = ? AND user_id = ?")
      .all(companyId, principalId) as { permission_key: string }[];
  }

  return new Set(rowValues(rows, "permission_key"));
}

export function actorHasCompanyPermission(
  actor: ActorLike | undefined,
  companyId: string,
  permissionKey: PermissionKey,
  db: Database = getSqlite(),
): boolean {
  if (!actor || actor.type === "none") return false;
  if (actor.type === "system") return true;
  if (actor.type === "board" && actor.id === "__local_board__") return true;
  if (!actor.companyIds.includes(companyId)) return false;

  if (actor.type === "board") {
    if (actor.id && actor.id !== "__api_key__" && isInstanceAdminUser(actor.id, db)) return true;
    return true;
  }

  if (actor.type === "plugin") {
    const scopes = COMPANY_PERMISSION_SCOPES[permissionKey];
    return scopes.some((scope) => actorHasScope(actor, scope));
  }

  if (actor.type === "agent") {
    const requiredScopes = COMPANY_PERMISSION_SCOPES[permissionKey];
    if (requiredScopes.some((scope) => actorHasScope(actor, scope))) return true;
  }

  const principal = actorPrincipal(actor);
  if (!principal) return false;
  const grants = grantedPermissionKeys(companyId, principal.type, principal.id, db);
  return grants.has(permissionKey);
}

export function requireCompanyPermission(
  c: Context,
  actor: ActorLike | undefined,
  companyId: string,
  permissionKey: PermissionKey,
  db: Database = getSqlite(),
) {
  if (!actor || actor.type === "none") {
    return c.json(
      { error: { code: "UNAUTHORIZED", message: "Authentication required" } },
      401 as any,
    );
  }
  if (!actor.companyIds.includes(companyId) && !(actor.type === "board" && actor.id === "__local_board__")) {
    return c.json(
      { error: { code: "FORBIDDEN", message: "Access to this company is denied" } },
      403 as any,
    );
  }
  if (actorHasCompanyPermission(actor, companyId, permissionKey, db)) return null;
  return c.json(
    {
      error: {
        code: "FORBIDDEN",
        message: `Missing required company permission: ${permissionKey}`,
      },
    },
    403 as any,
  );
}
