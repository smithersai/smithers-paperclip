import type { AppDatabase as Database } from "../domain/db/client.js";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const AGENT_JWT_SIGNING_SECRET_KEY = "auth.agentJwtSigningSecret";
const AGENT_JWT_ISSUER = "paperclip-smithers.local";
const AGENT_JWT_AUDIENCE = "paperclip-api";

export type LocalAgentJwtClaims = {
  iss: string;
  aud: string;
  typ: "agent_local";
  sub: string;
  agentId: string;
  companyId: string;
  scopes: string[];
  iat: number;
  nbf: number;
  exp: number;
};

function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

function encodeBase64Url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

function decodeBase64Url(value: string): string | null {
  try {
    return Buffer.from(value, "base64url").toString("utf8");
  } catch {
    return null;
  }
}

function ensureAgentJwtSigningSecret(db: Database): string {
  const existing = db
    .prepare("SELECT value FROM instance_settings WHERE key = ?")
    .get(AGENT_JWT_SIGNING_SECRET_KEY) as { value: string } | undefined;
  if (existing?.value) return String(existing.value);

  const secret = randomBytes(48).toString("base64url");
  const now = nowEpoch();
  db.prepare(
    `INSERT INTO instance_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(AGENT_JWT_SIGNING_SECRET_KEY, secret, now);

  return secret;
}

function signJwt(payloadSegment: string, signingSecret: string, headerSegment: string): string {
  return createHmac("sha256", signingSecret)
    .update(`${headerSegment}.${payloadSegment}`)
    .digest("base64url");
}

export function createLocalAgentJwt(
  db: Database,
  input: {
    agentId: string;
    companyId: string;
    scopes?: string[];
    expiresInSec?: number;
  },
): { token: string; expiresAt: number; claims: LocalAgentJwtClaims } {
  const issuedAt = nowEpoch();
  const ttl = Math.max(60, Math.min(input.expiresInSec ?? 60 * 60, 24 * 60 * 60));
  const expiresAt = issuedAt + ttl;
  const claims: LocalAgentJwtClaims = {
    iss: AGENT_JWT_ISSUER,
    aud: AGENT_JWT_AUDIENCE,
    typ: "agent_local",
    sub: input.agentId,
    agentId: input.agentId,
    companyId: input.companyId,
    scopes: input.scopes && input.scopes.length > 0 ? [...new Set(input.scopes)] : ["company:read"],
    iat: issuedAt,
    nbf: issuedAt - 5,
    exp: expiresAt,
  };

  const headerSegment = encodeBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadSegment = encodeBase64Url(JSON.stringify(claims));
  const signingSecret = ensureAgentJwtSigningSecret(db);
  const signature = signJwt(payloadSegment, signingSecret, headerSegment);

  return {
    token: `${headerSegment}.${payloadSegment}.${signature}`,
    expiresAt,
    claims,
  };
}

function safeEqual(a: string, b: string): boolean {
  const aBuffer = Buffer.from(a);
  const bBuffer = Buffer.from(b);
  if (aBuffer.length !== bBuffer.length) return false;
  return timingSafeEqual(aBuffer, bBuffer);
}

export function verifyLocalAgentJwt(
  db: Database,
  token: string,
): LocalAgentJwtClaims | null {
  const segments = token.split(".");
  if (segments.length !== 3) return null;

  const [headerSegment, payloadSegment, signature] = segments;
  if (!headerSegment || !payloadSegment || !signature) return null;

  const headerText = decodeBase64Url(headerSegment);
  const payloadText = decodeBase64Url(payloadSegment);
  if (!headerText || !payloadText) return null;

  let header: Record<string, unknown>;
  let claims: LocalAgentJwtClaims;
  try {
    header = JSON.parse(headerText);
    claims = JSON.parse(payloadText) as LocalAgentJwtClaims;
  } catch {
    return null;
  }

  if (header.alg !== "HS256" || header.typ !== "JWT") return null;
  if (claims.typ !== "agent_local") return null;
  if (claims.iss !== AGENT_JWT_ISSUER || claims.aud !== AGENT_JWT_AUDIENCE) return null;
  if (typeof claims.agentId !== "string" || typeof claims.companyId !== "string") return null;
  if (!Array.isArray(claims.scopes) || !claims.scopes.every((scope) => typeof scope === "string")) {
    return null;
  }
  if (typeof claims.nbf !== "number" || typeof claims.exp !== "number" || typeof claims.iat !== "number") {
    return null;
  }

  const signingSecret = ensureAgentJwtSigningSecret(db);
  const expected = signJwt(payloadSegment, signingSecret, headerSegment);
  if (!safeEqual(expected, signature)) return null;

  const now = nowEpoch();
  if (claims.nbf > now + 5) return null;
  if (claims.exp <= now) return null;

  return claims;
}
