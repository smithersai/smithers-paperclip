/**
 * Secrets provider.
 *
 * Local encrypted storage using AES-256-CBC.
 * Key derived from instance path for local deployments.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export interface SecretProvider {
  get(companyId: string, key: string, version?: number): Promise<string | null>;
  put(companyId: string, key: string, value: string): Promise<{ version: number }>;
  delete(companyId: string, key: string): Promise<void>;
}

let _encryptionKey: Buffer | null = null;

export function initSecrets(instancePath: string) {
  _encryptionKey = createHash("sha256").update(`paperclip-secrets:${instancePath}`).digest();
}

function getKey(): Buffer {
  if (!_encryptionKey) throw new Error("Secrets not initialized. Call initSecrets() first.");
  return _encryptionKey;
}

export function encrypt(plaintext: string): string {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", getKey(), iv);
  let encrypted = cipher.update(plaintext, "utf8", "hex");
  encrypted += cipher.final("hex");
  return iv.toString("hex") + ":" + encrypted;
}

export function decrypt(ciphertext: string): string {
  const [ivHex, encrypted] = ciphertext.split(":");
  if (!ivHex || !encrypted) throw new Error("Invalid ciphertext format");
  const iv = Buffer.from(ivHex, "hex");
  const decipher = createDecipheriv("aes-256-cbc", getKey(), iv);
  let decrypted = decipher.update(encrypted, "hex", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

export function secretFingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}
