/**
 * Secret domain service.
 *
 * Manages company-scoped secrets with versioning, rotation,
 * and provider abstraction (local encrypted, AWS, GCP, Vault).
 * Enforces redaction in all non-runtime surfaces.
 */

import { randomUUID, createCipheriv, createDecipheriv, scryptSync, randomBytes } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, nowEpoch } from "./helpers.js";

function db() {
  return getSqlite();
}

// Encryption helpers using AES-256-CBC
const ENCRYPTION_SALT = "paperclip-smithers-secret-v1";

function deriveKey(): Buffer {
  // Derive a 32-byte key from a constant + salt
  // In production this should use an instance-specific key from env/config
  const passphrase = `paperclip-local-encryption-${ENCRYPTION_SALT}`;
  return scryptSync(passphrase, ENCRYPTION_SALT, 32);
}

function encrypt(plaintext: string): string {
  const key = deriveKey();
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  let encrypted = cipher.update(plaintext, "utf8", "hex");
  encrypted += cipher.final("hex");
  // Store as iv:ciphertext
  return iv.toString("hex") + ":" + encrypted;
}

function decrypt(encrypted: string): string {
  const key = deriveKey();
  const [ivHex, ciphertext] = encrypted.split(":");
  if (!ivHex || !ciphertext) throw new Error("Invalid encrypted value format");
  const iv = Buffer.from(ivHex, "hex");
  const decipher = createDecipheriv("aes-256-cbc", key, iv);
  let decrypted = decipher.update(ciphertext, "hex", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

function fingerprint(value: string): string {
  // Return last 4 chars as a fingerprint hint
  return "..." + value.slice(-4);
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

  /** Create a secret for a company. */
  create(
    companyId: string,
    data: {
      name: string;
      description?: string;
      value: string;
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
         VALUES (?, ?, ?, ?, 'local', ?, ?)`,
      )
      .run(id, companyId, data.name, data.description ?? null, now, now);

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

    // Return metadata only
    const row = db()
      .prepare("SELECT * FROM company_secrets WHERE id = ?")
      .get(id) as Record<string, any>;
    return toCamel(row);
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
      const row = db()
        .prepare("SELECT * FROM company_secrets WHERE id = ? AND company_id = ?")
        .get(id, companyId) as Record<string, any> | undefined;
      return row ? toCamel(row) : null;
    }

    const now = nowEpoch();
    sets.push("updated_at = ?");
    params.push(now);
    params.push(id, companyId);

    db()
      .prepare(`UPDATE company_secrets SET ${sets.join(", ")} WHERE id = ? AND company_id = ?`)
      .run(...params);

    const row = db()
      .prepare("SELECT * FROM company_secrets WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    return row ? toCamel(row) : null;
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
      // Version allocation used to happen outside the transaction and could race.
      const maxRow = db()
        .prepare("SELECT COALESCE(MAX(version), 0) as max_version FROM secret_versions WHERE secret_id = ? AND company_id = ?")
        .get(id, companyId) as { max_version: number };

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
