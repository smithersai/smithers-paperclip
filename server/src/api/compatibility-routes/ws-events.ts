/**
 * Live events endpoint.
 *
 * Will use Smithers Gateway WebSocket/SSE for real-time updates.
 * See design spec §24.
 *
 * TODO: wire to Gateway event stream once smithers-orchestrator is installed
 */

import { Hono } from "hono";

const app = new Hono();

// Placeholder — Gateway owns the live event stream
app.get("/companies/:companyId/events/sse", (c) => {
  return c.text("data: {\"type\":\"ping\"}\n\n", 200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
  });
});

export { app as wsEventsRoutes };
