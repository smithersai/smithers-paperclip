import { createMiddleware } from "hono/factory";
import { log, redactSensitiveFields } from "../../observability/logger.js";
import {
  incrementApiErrors,
  incrementApiRequests,
  recordApiRequestDuration,
} from "../../observability/metrics.js";
import type { AppEnv } from "../types.js";

const maxLoggedBodyBytes = 16 * 1024;

export function requestLogger() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const startedAt = Date.now();
    const method = c.req.method;
    const path = c.req.path;
    const query = redactedQuery(c.req.url);
    const body = await redactedJsonBody(c.req.raw, method);
    let thrown: unknown;

    try {
      await next();
    } catch (error) {
      thrown = error;
      throw error;
    } finally {
      const durationMs = Date.now() - startedAt;
      const status = thrown ? 500 : c.res.status;
      const labels = {
        method,
        path,
        status: String(status),
      };

      incrementApiRequests(labels);
      recordApiRequestDuration(labels, durationMs / 1000);
      if (status >= 400 || thrown) {
        incrementApiErrors(labels);
      }

      const context: Record<string, unknown> = {
        method,
        path,
        status,
        duration_ms: durationMs,
      };
      if (query && Object.keys(query).length > 0) {
        context.query = query;
      }
      if (body !== undefined) {
        context.body = body;
      }

      if (thrown) {
        log.error("request failed", { ...context, err: thrown });
      } else if (status >= 500) {
        log.error("request completed", context);
      } else if (status >= 400) {
        log.warn("request completed", context);
      } else {
        log.info("request completed", context);
      }
    }
  });
}

function redactedQuery(url: string): Record<string, unknown> | undefined {
  const params = new URL(url).searchParams;
  if ([...params.keys()].length === 0) {
    return undefined;
  }

  const query: Record<string, string | string[]> = {};
  for (const [key, value] of params.entries()) {
    const existing = query[key];
    if (existing === undefined) {
      query[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      query[key] = [existing, value];
    }
  }

  return redactSensitiveFields(query) as Record<string, unknown>;
}

async function redactedJsonBody(request: Request, method: string): Promise<unknown> {
  if (method === "GET" || method === "HEAD") {
    return undefined;
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return undefined;
  }

  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > maxLoggedBodyBytes) {
    return "[omitted: body too large]";
  }

  try {
    return redactSensitiveFields(await request.clone().json());
  } catch {
    return "[unparseable json body]";
  }
}
