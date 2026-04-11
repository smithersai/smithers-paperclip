import { createMiddleware } from "hono/factory";
import type { ServerConfig } from "../../config.js";
import { getRuntimeEnvValue } from "../../runtime-env.js";
import type { Actor } from "./auth.js";
import type { AppEnv } from "../types.js";

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const TRUTHY_ENV_VALUES = new Set(["1", "true", "yes", "on"]);

function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const host = raw.split(",")[0]?.trim().toLowerCase();
  if (!host) return null;

  if (host.startsWith("http://") || host.startsWith("https://")) {
    try {
      return new URL(host).hostname.toLowerCase();
    } catch {
      return null;
    }
  }

  if (host.startsWith("[")) {
    const closing = host.indexOf("]");
    if (closing === -1) return host;
    return host.slice(0, closing + 1);
  }

  return host.replace(/:\d+$/, "").replace(/\.$/, "");
}

function isPrivateIpv4(host: string): boolean {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const [a, b, c, d] = match.slice(1).map((part) => Number.parseInt(part, 10));
  if ([a, b, c, d].some((part) => Number.isNaN(part) || part < 0 || part > 255)) return false;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/g, "");
  if (normalized === "::1") return true;
  return (
    normalized.startsWith("fc")
    || normalized.startsWith("fd")
    || normalized.startsWith("fe80:")
  );
}

function isPrivateHostname(host: string): boolean {
  if (LOCAL_HOSTS.has(host)) return true;
  if (host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (isPrivateIpv4(host)) return true;
  if (isPrivateIpv6(host)) return true;
  return false;
}

function configuredPrivateHosts(config: ServerConfig): string[] {
  const hosts = new Set<string>(["localhost", "127.0.0.1", "[::1]", "::1"]);
  if (config.host && config.host !== "0.0.0.0" && config.host !== "::") {
    const normalized = normalizeHost(config.host);
    if (normalized) hosts.add(normalized);
  }

  const allowlist = getRuntimeEnvValue("PRIVATE_HOST_ALLOWLIST", {
    instanceDir: config.instanceDir,
  });
  if (allowlist) {
    for (const part of allowlist.split(",")) {
      const normalized = normalizeHost(part.trim());
      if (normalized) hosts.add(normalized);
    }
  }

  return [...hosts];
}

function requestedHost(request: Request): string | null {
  const fromHeaders = normalizeHost(request.headers.get("x-forwarded-host"))
    ?? normalizeHost(request.headers.get("host"));
  if (fromHeaders) return fromHeaders;
  try {
    return normalizeHost(new URL(request.url).hostname);
  } catch {
    return null;
  }
}

function parseHeaderHost(headerValue: string | null): string | null {
  if (!headerValue) return null;
  try {
    return new URL(headerValue).hostname.toLowerCase();
  } catch {
    return normalizeHost(headerValue);
  }
}

export function privateHostnameGuard(config: ServerConfig) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (config.deploymentMode !== "authenticated" || config.exposure !== "private") {
      return next();
    }

    const host = requestedHost(c.req.raw);
    if (!host) {
      return c.json(
        { error: { code: "PRIVATE_HOST_REQUIRED", message: "Host header is required in private mode" } },
        400,
      );
    }

    const allowlist = configuredPrivateHosts(config);
    if (allowlist.includes(host) || isPrivateHostname(host)) {
      return next();
    }

    return c.json(
      {
        error: {
          code: "PRIVATE_HOST_REQUIRED",
          message: "This deployment only accepts private hostnames",
          remediation: {
            allowlist,
            host,
          },
        },
      },
      403,
    );
  });
}

function trustedOriginHosts(config: ServerConfig): Set<string> {
  const out = new Set<string>();
  const raw = getRuntimeEnvValue("TRUSTED_ORIGIN_ALLOWLIST", {
    instanceDir: config.instanceDir,
  });
  if (!raw) return out;
  for (const part of raw.split(",")) {
    const normalized = parseHeaderHost(part.trim());
    if (normalized) out.add(normalized);
  }
  return out;
}

function boardReadOnlyMode(config: ServerConfig): boolean {
  const raw = getRuntimeEnvValue("BOARD_READ_ONLY_MODE", {
    instanceDir: config.instanceDir,
  });
  if (!raw) return false;
  return TRUTHY_ENV_VALUES.has(raw.trim().toLowerCase());
}

export function trustedOriginBoardMutationGuard(config: ServerConfig) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!MUTATION_METHODS.has(c.req.method.toUpperCase())) return next();
    if (config.deploymentMode !== "authenticated") return next();

    const actor = c.get("actor") as Actor | undefined;
    if (!actor || actor.type !== "board") return next();
    if (boardReadOnlyMode(config)) {
      return c.json(
        {
          error: {
            code: "BOARD_READ_ONLY",
            message: "Board mutations are disabled while read-only mode is enabled",
          },
        },
        403,
      );
    }
    if (actor.id === "__local_board__") return next();
    if (actor.authSource !== "session_cookie") return next();

    const requestHost = requestedHost(c.req.raw);
    if (!requestHost) {
      return c.json(
        { error: { code: "UNTRUSTED_ORIGIN", message: "Missing request host" } },
        403,
      );
    }

    const originHost = parseHeaderHost(c.req.header("Origin") ?? null);
    const refererHost = parseHeaderHost(c.req.header("Referer") ?? null);
    const extraTrusted = trustedOriginHosts(config);

    const trusted = (
      originHost === requestHost
      || refererHost === requestHost
      || (originHost ? extraTrusted.has(originHost) : false)
      || (refererHost ? extraTrusted.has(refererHost) : false)
    );
    if (trusted) return next();

    return c.json(
      {
        error: {
          code: "UNTRUSTED_ORIGIN",
          message: "Board session mutations require a trusted Origin or Referer",
        },
      },
      403,
    );
  });
}

export function agentMutationScopeGuard() {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!MUTATION_METHODS.has(c.req.method.toUpperCase())) return next();

    const actor = c.get("actor") as Actor | undefined;
    if (!actor || actor.type !== "agent") return next();

    const scopes = actor.scopes ?? [];
    if (scopes.includes("*") || scopes.includes("company:write")) {
      return next();
    }

    return c.json(
      {
        error: {
          code: "INSUFFICIENT_SCOPE",
          message: "Agent key does not allow mutations",
        },
      },
      403,
    );
  });
}
