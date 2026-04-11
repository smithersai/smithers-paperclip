import { Hono, type Context } from "hono";
import { subscribeLiveEvents } from "../../events/live-events.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

const app = new Hono<AppEnv>();

app.get("/companies/:companyId/events/ws", companyScopeMiddleware(), (c) => {
  const accessError = requireLiveEventsAccess(c);
  if (accessError) return accessError;

  return c.text("WebSocket upgrade required", 426, {
    "Content-Type": "text/plain; charset=utf-8",
    "Upgrade": "websocket",
  });
});

app.get("/companies/:companyId/events/sse", companyScopeMiddleware(), (c) => {
  const accessError = requireLiveEventsAccess(c);
  if (accessError) return accessError;

  const companyId = c.req.param("companyId") as string;
  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup?.();
        }
      };

      const unsubscribe = subscribeLiveEvents(companyId, (event) => {
        send(`id: ${event.id}\n`);
        send(`event: ${event.type}\n`);
        send(`data: ${JSON.stringify(event)}\n\n`);
      });
      const heartbeat = setInterval(() => {
        send(`: ping ${Date.now()}\n\n`);
      }, 25_000);

      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Already closed by the runtime.
        }
      };

      c.req.raw.signal.addEventListener("abort", () => cleanup?.(), { once: true });
      send(": connected\n\n");
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});

function requireLiveEventsAccess(c: Context<AppEnv>): Response | null {
  const actor = c.get("actor") as Actor | undefined;
  if (!actor || actor.type === "none") {
    return c.json(
      { error: { code: "UNAUTHORIZED", message: "Authentication required" } },
      401,
    );
  }

  const companyId = c.req.param("companyId") as string;
  if (!companyId) {
    return c.json(
      { error: { code: "BAD_REQUEST", message: "Missing companyId parameter" } },
      400,
    );
  }

  if (!actor.companyIds.includes(companyId)) {
    return c.json(
      { error: { code: "FORBIDDEN", message: "Access to this company is denied" } },
      403,
    );
  }

  return null;
}

export { app as wsEventsRoutes };
