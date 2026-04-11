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

export type StorageProviderHealth = {
  configuredProvider: string;
  effectiveProvider: string;
  status: "ok" | "degraded" | "error";
  message?: string;
  details?: Record<string, unknown>;
};

let _storage: StorageProvider | null = null;
let _storageHealth: StorageProviderHealth = {
  configuredProvider: "local",
  effectiveProvider: "local",
  status: "error",
  message: "Storage not initialized",
};

export function initStorage(provider: StorageProvider, health?: StorageProviderHealth) {
  _storage = provider;
  _storageHealth = health ?? {
    configuredProvider: "local",
    effectiveProvider: "local",
    status: "ok",
  };
}

export function getStorage(): StorageProvider {
  if (!_storage) throw new Error("Storage not initialized");
  return _storage;
}

export function getStorageHealth(): StorageProviderHealth {
  return _storageHealth;
}

export function resetStorageForTest() {
  _storage = null;
  _storageHealth = {
    configuredProvider: "local",
    effectiveProvider: "local",
    status: "error",
    message: "Storage not initialized",
  };
}
