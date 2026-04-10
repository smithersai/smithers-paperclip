/**
 * API helper utilities.
 *
 * Provides common functions used across all route handlers:
 * snake_case → camelCase conversion, JSON field parsing,
 * standardized error responses, and pagination.
 */

import type { Context } from "hono";

/** Convert a snake_case DB row object to camelCase for JSON output. */
export function toJson(row: any): any {
  if (row === null || row === undefined) return row;
  if (Array.isArray(row)) return row.map(toJson);
  if (typeof row !== "object") return row;

  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(row)) {
    const camelKey = key.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase());
    out[camelKey] = value;
  }
  return out;
}

/** Parse a JSON text column, returning null on failure. */
export function parseJsonField(val: string | null | undefined): any {
  if (val === null || val === undefined) return null;
  try {
    return JSON.parse(val);
  } catch {
    return null;
  }
}

/** Return a standardized HTTP error response. */
export function httpError(c: Context, status: number, code: string, message: string) {
  return c.json({ error: { code, message } }, status as any);
}

/** Extract pagination params from query string. */
export function paginate(c: Context): { limit: number; offset: number } {
  const limit = Math.min(Math.max(parseInt(c.req.query("limit") ?? "50", 10) || 50, 1), 200);
  const offset = Math.max(parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);
  return { limit, offset };
}

/** Convert a camelCase or mixed object to snake_case for DB inserts. */
export function toSnake(obj: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    const snakeKey = key.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
    out[snakeKey] = value;
  }
  return out;
}

/** Get current Unix epoch seconds. */
export function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

/** Generate a URL-safe slug from a name. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

/** Enrich a DB row by parsing known JSON text columns into objects. */
export function enrichRow(row: any): any {
  if (!row) return row;
  const jsonFields = [
    "capabilities", "runtime_config", "permissions", "metadata",
    "env_bindings", "payload", "variables", "details", "config",
    "schema", "categories", "mentioned_agents", "mentioned_projects",
    "ancestors", "refs", "runtime_config", "session_params",
    "default_grants", "assignee_runtime_overrides",
  ];
  const out = { ...row };
  for (const field of jsonFields) {
    if (field in out && typeof out[field] === "string") {
      out[field] = parseJsonField(out[field]);
    }
  }
  return out;
}
