import { createMiddleware } from "hono/factory";
import { matchedRoutes } from "hono/route";
import { log } from "../../observability/logger.js";
import {
  incrementApiErrors,
  incrementApiRequests,
  recordApiRequestDuration,
} from "../../observability/metrics.js";

const knownMethods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

/** Share the same event contract with the Bun upgrade handler outside Hono. */
export function startRequestObservation(rawMethod: string) {
  const startedAt = performance.now();
  const requestId = crypto.randomUUID();
  const method = knownMethods.has(rawMethod) ? rawMethod : "OTHER";
  return {
    requestId,
    complete(path: string, status: number, recordApiMetrics: boolean) {
      const durationMs = performance.now() - startedAt;
      if (recordApiMetrics) {
        const labels = { method, path, status: String(status) };
        incrementApiRequests(labels);
        recordApiRequestDuration(labels, durationMs / 1000);
        if (status >= 400) incrementApiErrors(labels);
      }
      const level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
      log[level]("request completed", {
        request_id: requestId,
        method,
        path,
        status,
        duration_ms: durationMs,
      });
    },
  };
}

export function requestLogger({ recordApiMetrics = true } = {}) {
  return createMiddleware(async (c, next) => {
    const observation = startRequestObservation(c.req.method);
    let status = 500;
    try {
      await next();
      status = c.res.status;
    } finally {
      c.header("X-Request-Id", observation.requestId);
      // Wildcard guards and catch-alls can respond before a more specific route runs.
      const route = matchedRoutes(c)[c.req.routeIndex];
      const path = route && route.method !== "ALL" ? route.path : "unmatched";
      observation.complete(path, status, recordApiMetrics);
    }
  });
}
