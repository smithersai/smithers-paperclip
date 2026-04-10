/**
 * Storage provider abstraction.
 *
 * Default: local disk.
 * Optional: S3-compatible for cloud deployments.
 */

export interface StorageProvider {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<{ data: Buffer; contentType: string } | null>;
  delete(key: string): Promise<void>;
}

export { LocalStorageProvider } from "./local.js";

let _storage: StorageProvider | null = null;

export function initStorage(provider: StorageProvider) {
  _storage = provider;
}

export function getStorage(): StorageProvider {
  if (!_storage) throw new Error("Storage not initialized");
  return _storage;
}
