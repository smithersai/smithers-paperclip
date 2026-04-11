import { createMiddleware } from "hono/factory";
import type { ServerConfig } from "../../config.js";
import { getRuntimeEnvValue } from "../../runtime-env.js";
import type { AppEnv } from "../types.js";

type Bucket = {
  name: string;
  pattern: RegExp;
  methods?: Set<string>;
  defaultLimit: number;
  defaultWindowMs: number;
  envLimitKey: string;
  envWindowKey: string;
};

type Entry = {
  count: number;
  resetAt: number;
};

const buckets: Bucket[] = [
  {
    name: "auth",
    pattern: /^\/(?:api\/)?auth\/(?:sign-in\/email|sign-up\/email|sign-out)(?:\/|$)/,
    methods: new Set(["POST"]),
    defaultLimit: 20,
    defaultWindowMs: 60_000,
    envLimitKey: "AUTH_RATE_LIMIT_MAX",
    envWindowKey: "AUTH_RATE_LIMIT_WINDOW_MS",
  },
  {
    name: "key-management",
    pattern: /^\/(?:api\/)?(?:auth\/board-api-keys|companies\/[^/]+\/agents\/[^/]+\/keys)(?:\/|$)/,
    methods: new Set(["POST", "DELETE"]),
    defaultLimit: 30,
    defaultWindowMs: 60_000,
    envLimitKey: "KEY_RATE_LIMIT_MAX",
    envWindowKey: "KEY_RATE_LIMIT_WINDOW_MS",
  },
  {
    name: "cli-auth",
    pattern: /^\/(?:api\/)?cli-auth\/challenges(?:\/|$)/,
    methods: new Set(["POST"]),
    defaultLimit: 30,
    defaultWindowMs: 60_000,
    envLimitKey: "CLI_AUTH_RATE_LIMIT_MAX",
    envWindowKey: "CLI_AUTH_RATE_LIMIT_WINDOW_MS",
  },
];

const rateLimitState = new Map<string, Entry>();
const MAX_TRACKED_KEYS = 20_000;

export function rateLimitSensitiveRoutes(config: Pick<ServerConfig, "instanceDir">) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const bucket = matchBucket(c.req.path, c.req.method);
    if (!bucket) {
      return next();
    }

    const limit = readPositiveInt(
      getRuntimeEnvValue(bucket.envLimitKey, { instanceDir: config.instanceDir }),
      bucket.defaultLimit,
    );
    const windowMs = readPositiveInt(
      getRuntimeEnvValue(bucket.envWindowKey, { instanceDir: config.instanceDir }),
      bucket.defaultWindowMs,
    );

    if (limit <= 0 || windowMs <= 0) {
      return next();
    }

    const now = Date.now();
    const identity = requestIdentity(c.req.raw);
    const key = `${bucket.name}:${identity}`;

    if (rateLimitState.size > MAX_TRACKED_KEYS) {
      pruneExpiredEntries(now);
    }

    const current = rateLimitState.get(key);
    const entry =
      !current || current.resetAt <= now
        ? { count: 0, resetAt: now + windowMs }
        : current;

    entry.count += 1;
    rateLimitState.set(key, entry);

    const remaining = Math.max(0, limit - entry.count);
    c.header("X-RateLimit-Limit", String(limit));
    c.header("X-RateLimit-Remaining", String(remaining));
    c.header("X-RateLimit-Reset", String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count <= limit) {
      return next();
    }

    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    c.header("Retry-After", String(retryAfterSeconds));
    return c.json(
      {
        error: {
          code: "RATE_LIMITED",
          message: `Too many requests to ${bucket.name} routes. Try again later.`,
          retryAfterSeconds,
        },
      },
      429,
    );
  });
}

function requestIdentity(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip");
  if (realIp?.trim()) return realIp.trim();
  return "local";
}

function matchBucket(path: string, method: string): Bucket | null {
  const upperMethod = method.toUpperCase();
  for (const bucket of buckets) {
    if (!bucket.pattern.test(path)) continue;
    if (bucket.methods && !bucket.methods.has(upperMethod)) continue;
    return bucket;
  }
  return null;
}

function readPositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function pruneExpiredEntries(now = Date.now()) {
  for (const [key, entry] of rateLimitState.entries()) {
    if (entry.resetAt <= now) {
      rateLimitState.delete(key);
    }
  }
}

export function resetRateLimitStateForTest() {
  rateLimitState.clear();
}
