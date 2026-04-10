/**
 * Local filesystem storage provider.
 *
 * Stores assets on disk under the instance directory.
 */

import { mkdirSync, readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import type { StorageProvider } from "./index.js";

export class LocalStorageProvider implements StorageProvider {
  private basePath: string;

  constructor(instanceDir: string) {
    this.basePath = join(instanceDir, "storage");
    mkdirSync(this.basePath, { recursive: true });
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    const filePath = join(this.basePath, key);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, data);
    // Store content type in a sidecar file
    writeFileSync(filePath + ".meta", JSON.stringify({ contentType, size: data.length }));
  }

  async get(key: string): Promise<{ data: Buffer; contentType: string } | null> {
    const filePath = join(this.basePath, key);
    if (!existsSync(filePath)) return null;
    const data = readFileSync(filePath);
    let contentType = "application/octet-stream";
    try {
      const meta = JSON.parse(readFileSync(filePath + ".meta", "utf8"));
      contentType = meta.contentType || contentType;
    } catch {
      // default content type
    }
    return { data, contentType };
  }

  async delete(key: string): Promise<void> {
    const filePath = join(this.basePath, key);
    try { unlinkSync(filePath); } catch { /* ignore */ }
    try { unlinkSync(filePath + ".meta"); } catch { /* ignore */ }
  }

  async exists(key: string): Promise<boolean> {
    return existsSync(join(this.basePath, key));
  }
}
