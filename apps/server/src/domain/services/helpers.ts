/**
 * Shared helpers for domain services.
 */

export function toCamel(row: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const key of Object.keys(row)) {
    const camel = key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    out[camel] = row[key];
  }
  return out;
}

export function toCamelArray(rows: Record<string, any>[]): Record<string, any>[] {
  return rows.map(toCamel);
}

export function parseJson(val: string | null | undefined): any {
  if (!val) return null;
  try {
    return JSON.parse(val);
  } catch {
    return null;
  }
}

export function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Build a SET clause and params array from a partial update object.
 * Converts camelCase keys to snake_case for the SQL column names.
 */
export function buildSetClause(
  data: Record<string, any>,
  allowedKeys: string[],
): { clause: string; params: any[] } {
  const sets: string[] = [];
  const params: any[] = [];
  for (const key of allowedKeys) {
    if (key in data) {
      const snake = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      sets.push(`${snake} = ?`);
      params.push(data[key] ?? null);
    }
  }
  return { clause: sets.join(", "), params };
}
