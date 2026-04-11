/**
 * Asset domain service.
 *
 * Manages file uploads, attachments, and content-addressable storage.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, nowEpoch } from "./helpers.js";

function db() {
  return getSqlite();
}

export const assetService = {
  /** Create an asset for a company. */
  create(
    companyId: string,
    data: {
      provider?: string;
      objectKey: string;
      contentType: string;
      byteSize: number;
      hash?: string;
      originalFilename?: string;
      creatorType?: string;
      creatorId?: string;
      contentPath?: string;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();

    db()
      .prepare(
        `INSERT INTO assets (id, company_id, provider, object_key, content_type, byte_size, hash,
         original_filename, creator_type, creator_id, content_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        data.provider ?? "local",
        data.objectKey,
        data.contentType,
        data.byteSize,
        data.hash ?? null,
        data.originalFilename ?? null,
        data.creatorType ?? null,
        data.creatorId ?? null,
        data.contentPath ?? null,
        now,
      );

    return this.getById(id);
  },

  /** Fetch an asset by id. */
  getById(id: string, companyId?: string) {
    const row = companyId
      ? (db()
          .prepare("SELECT * FROM assets WHERE id = ? AND company_id = ?")
          .get(id, companyId) as Record<string, any> | undefined)
      : (db()
          .prepare("SELECT * FROM assets WHERE id = ?")
          .get(id) as Record<string, any> | undefined);
    return row ? toCamel(row) : null;
  },

  /** Delete an asset. */
  delete(id: string) {
    db().prepare("DELETE FROM assets WHERE id = ?").run(id);
  },
};
