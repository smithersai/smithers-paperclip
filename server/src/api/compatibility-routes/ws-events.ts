/**
 * WebSocket live events endpoint.
 *
 * Provides /companies/:companyId/events/ws for real-time updates.
 * Falls back to SSE at /companies/:companyId/events/sse.
 */

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { liveEventBus } from "../../events/live-events.js";
import { translateToUiEvent } from "../../events/compatibility-translator.js";

const app = new Hono();

/** SSE endpoint for live events */
app.get("/companies/:companyId/events/sse", (c) => {
  const companyId = c.req.param("companyId");

  return streamSSE(c, async (stream) => {
    let eventId = 0;

    const unsubscribe = liveEventBus.subscribe(companyId, (event) => {
      const uiEvent = translateToUiEvent(event);
      stream.writeSSE({
        id: String(++eventId),
        event: uiEvent.type,
        data: JSON.stringify(uiEvent.data),
      });
    });

    // Keep connection alive with heartbeat
    const heartbeat = setInterval(() => {
      stream.writeSSE({
        id: String(++eventId),
        event: "ping",
        data: JSON.stringify({ time: Date.now() }),
      });
    }, 30000);

    // Clean up on close
    stream.onAbort(() => {
      unsubscribe();
      clearInterval(heartbeat);
    });

    // Keep the stream open
    await new Promise(() => {});
  });
});

export { app as wsEventsRoutes };
