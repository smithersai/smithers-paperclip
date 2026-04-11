/**
 * Secret domain service.
 *
 * Manages company-scoped secrets with versioning, rotation,
 * and provider abstraction (local encrypted, AWS, GCP, Vault).
 * Enforces redaction in all non-runtime surfaces.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, nowEpoch } from "./helpers.js";
import { assertCompanyOwnership } from "./invariants.js";
import { decrypt, encrypt, secretFingerprint } from "../../secrets/index.js";

function db() {
  return getSqlite();
}

function fingerprint(value: string): string {
  return secretFingerprint(value);
}

function getMetadata(companyId: string, id: string) {
  const row = db()
    .prepare(
      `SELECT cs.id, cs.company_id, cs.name, cs.description, cs.provider, cs.created_at, cs.updated_at,
              (SELECT MAX(sv.version) FROM secret_versions sv WHERE sv.secret_id = cs.id) as latest_version,
              (SELECT sv.fingerprint FROM secret_versions sv WHERE sv.secret_id = cs.id ORDER BY sv.version DESC LIMIT 1) as fingerprint
       FROM company_secrets cs
       WHERE cs.company_id = ? AND cs.id = ?`,
    )
    .get(companyId, id) as Record<string, any> | undefined;
  return row ? toCamel(row) : null;
}

export const secretService = {
  /** List secrets for a company. */
  list(companyId: string) {
    // Return metadata only, never encrypted values
    const rows = db()
      .prepare(
        `SELECT cs.id, cs.company_id, cs.name, cs.description, cs.provider, cs.created_at, cs.updated_at,
                (SELECT MAX(sv.version) FROM secret_versions sv WHERE sv.secret_id = cs.id) as latest_version,
                (SELECT sv.fingerprint FROM secret_versions sv WHERE sv.secret_id = cs.id ORDER BY sv.version DESC LIMIT 1) as fingerprint
         FROM company_secrets cs
         WHERE cs.company_id = ?
         ORDER BY cs.created_at DESC`,
      )
      .all(companyId) as Record<string, any>[];
    return toCamelArray(rows);
  },

  /** Get secret metadata for a company. */
  get(companyId: string, id: string) {
    return getMetadata(companyId, id);
  },

  /** Create a secret for a company. */
  create(
    companyId: string,
    data: {
      name: string;
      description?: string;
      value: string;
      provider?: string;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();

    // Check uniqueness
    const existing = db()
      .prepare("SELECT id FROM company_secrets WHERE company_id = ? AND name = ?")
      .get(companyId, data.name);
    if (existing) {
      throw new Error(`Secret with name "${data.name}" already exists in this company`);
    }

    db()
      .prepare(
        `INSERT INTO company_secrets (id, company_id, name, description, provider, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, companyId, data.name, data.description ?? null, data.provider ?? "local_encrypted", now, now);

    // Create initial version
    const versionId = randomUUID();
    const encryptedValue = encrypt(data.value);
    const fp = fingerprint(data.value);

    db()
      .prepare(
        `INSERT INTO secret_versions (id, secret_id, company_id, encrypted_value, fingerprint, version, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(versionId, id, companyId, encryptedValue, fp, now);

    return getMetadata(companyId, id);
  },

  /** Update a secret for a company. */
  update(companyId: string, id: string, data: { name?: string; description?: string }) {
    const sets: string[] = [];
    const params: any[] = [];

    if (data.name !== undefined) {
      // Check uniqueness if name is changing
      const existing = db()
        .prepare("SELECT id FROM company_secrets WHERE company_id = ? AND name = ? AND id != ?")
        .get(companyId, data.name, id);
      if (existing) {
        throw new Error(`Secret with name "${data.name}" already exists in this company`);
      }
      sets.push("name = ?");
      params.push(data.name);
    }
    if (data.description !== undefined) {
      sets.push("description = ?");
      params.push(data.description);
    }

    if (sets.length === 0) {
      return getMetadata(companyId, id);
    }

    const now = nowEpoch();
    sets.push("updated_at = ?");
    params.push(now);
    params.push(id, companyId);

    db()
      .prepare(`UPDATE company_secrets SET ${sets.join(", ")} WHERE id = ? AND company_id = ?`)
      .run(...params);

    return getMetadata(companyId, id);
  },

  /** Delete a secret for a company. */
  delete(companyId: string, id: string) {
    // Cascade will delete secret_versions
    db().prepare("DELETE FROM company_secrets WHERE id = ? AND company_id = ?").run(id, companyId);
  },

  /** Rotate a secret value. */
  rotate(companyId: string, id: string, newValue: string) {
    const now = nowEpoch();

    const encryptedValue = encrypt(newValue);
    const fp = fingerprint(newValue);
    let newVersion = 0;

    const rotate = db().transaction(() => {
      const secret = db()
        .prepare("SELECT company_id FROM company_secrets WHERE id = ?")
        .get(id) as { company_id: string } | undefined;
      assertCompanyOwnership(companyId, secret?.company_id, "Secret");

      // Version allocation used to happen outside the transaction and could race.
      const maxRow = db()
        .prepare("SELECT COALESCE(MAX(version), 0) as max_version FROM secret_versions WHERE secret_id = ?")
        .get(id) as { max_version: number };

      newVersion = Number(maxRow.max_version ?? 0) + 1;
      const versionId = randomUUID();
      db()
        .prepare(
          `INSERT INTO secret_versions (id, secret_id, company_id, encrypted_value, fingerprint, version, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(versionId, id, companyId, encryptedValue, fp, newVersion, now);

      db()
        .prepare("UPDATE company_secrets SET updated_at = ? WHERE id = ? AND company_id = ?")
        .run(now, id, companyId);
    });
    rotate();

    return { version: newVersion, fingerprint: fp };
  },

  /** Resolve a secret value by name. */
  resolve(companyId: string, name: string): string | null {
    // Decrypt and return value (runtime only)
    const secret = db()
      .prepare("SELECT id FROM company_secrets WHERE company_id = ? AND name = ?")
      .get(companyId, name) as { id: string } | undefined;
    if (!secret) return null;

    const version = db()
      .prepare(
        "SELECT encrypted_value FROM secret_versions WHERE secret_id = ? AND company_id = ? ORDER BY version DESC LIMIT 1",
      )
      .get(secret.id, companyId) as { encrypted_value: string } | undefined;
    if (!version) return null;

    return decrypt(version.encrypted_value);
  },
};
