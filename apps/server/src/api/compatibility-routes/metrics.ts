/**
 * Prometheus metrics route.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { renderAllMetrics } from "../../observability/metrics.js";
import type { Actor } from "../middleware/auth.js";
import type { AppEnv } from "../types.js";

const PROMETHEUS_CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";

export function metricsRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/", (c) => {
    c.header("Cache-Control", "no-store");
    const actor = c.get("actor") as Actor | undefined;
    const access = canReadMetrics(actor);
    if (access !== true) {
      return c.json(
        {
          error: {
            code: access === "unauthenticated" ? "UNAUTHORIZED" : "FORBIDDEN",
            message:
              access === "unauthenticated"
                ? "Authentication required"
                : "Instance admin access required",
          },
        },
        access === "unauthenticated" ? 401 : 403,
      );
    }

    return c.body(renderAllMetrics(), 200, {
      "Content-Type": PROMETHEUS_CONTENT_TYPE,
    });
  });

  return app;
}

function canReadMetrics(actor: Actor | undefined): true | "unauthenticated" | "forbidden" {
  if (!actor || actor.type === "none") {
    return "unauthenticated";
  }
  if (actor.type !== "board" || !actor.id) {
    return "forbidden";
  }
  if (actor.id === "__local_board__") {
    return true;
  }

  const user = getSqlite()
    .prepare("SELECT is_instance_admin FROM users WHERE id = ?")
    .get(actor.id) as { is_instance_admin: number } | undefined;

  return user?.is_instance_admin ? true : "forbidden";
}
