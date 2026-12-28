import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

// Request parsing failures that are not raised as SyntaxError.
const REQUEST_PARSE_MESSAGE = /invalid request|malformed json|form ?data/i;

async function isBadRequest(error: unknown, c: Context): Promise<boolean> {
  if (error instanceof HTTPException) return error.status === 400;
  if (error instanceof SyntaxError) {
    if (c.req.method === "GET" || c.req.method === "HEAD") return false;
    // Hono caches the body, so re-parsing separates malformed input from corrupt stored JSON.
    try {
      await c.req.json();
      return false;
    } catch {
      return true;
    }
  }
  return REQUEST_PARSE_MESSAGE.test(error instanceof Error ? error.message : String(error));
}

export async function handleApiError(error: unknown, c: Context): Promise<Response> {
  if (await isBadRequest(error, c)) {
    return c.json(
      { error: { code: "BAD_REQUEST", message: "Invalid request body" } },
      400,
    );
  }

  console.error(
    `[paperclip-smithers] unhandled API error: ${c.req.method} ${c.req.path}`,
    error,
  );
  return c.json(
    { error: { code: "INTERNAL_ERROR", message: "Internal server error" } },
    500,
  );
}
