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
let _secretsHealth: SecretProviderHealth = {
  configuredProvider: "local",
  effectiveProvider: "local",
  status: "error",
  message: "Secrets not initialized",
};

export type SecretProviderMode = "local" | "external";
export type SecretProviderHealth = {
  configuredProvider: SecretProviderMode;
  effectiveProvider: SecretProviderMode;
  status: "ok" | "degraded" | "error";
  message?: string;
  details?: Record<string, unknown>;
};

export function initSecrets(
  instancePath: string,
  options: {
    provider?: SecretProviderMode;
    externalKeyMaterial?: string | undefined;
  } = {},
) {
  const configuredProvider = options.provider ?? "local";
  const localKey = createHash("sha256").update(`paperclip-secrets:${instancePath}`).digest();

  if (configuredProvider === "local") {
    _encryptionKey = localKey;
    _secretsHealth = {
      configuredProvider: "local",
      effectiveProvider: "local",
      status: "ok",
    };
    return;
  }

  const externalMaterial = options.externalKeyMaterial?.trim();
  if (!externalMaterial) {
    _encryptionKey = localKey;
    _secretsHealth = {
      configuredProvider: "external",
      effectiveProvider: "local",
      status: "degraded",
      message: "SECRET_PROVIDER=external requires EXTERNAL_SECRET_KEY. Falling back to local encrypted secrets.",
    };
    return;
  }

  _encryptionKey = createHash("sha256")
    .update(`paperclip-secrets:external:${externalMaterial}`)
    .digest();
  _secretsHealth = {
    configuredProvider: "external",
    effectiveProvider: "external",
    status: "ok",
  };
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

export function getSecretsHealth(): SecretProviderHealth {
  return _secretsHealth;
}

export function resetSecretsForTest() {
  _encryptionKey = null;
  _secretsHealth = {
    configuredProvider: "local",
    effectiveProvider: "local",
    status: "error",
    message: "Secrets not initialized",
  };
}
