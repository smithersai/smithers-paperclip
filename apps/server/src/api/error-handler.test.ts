import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleApiError } from "./error-handler.js";

function createTestApp() {
  const app = new Hono();
  app.onError(handleApiError);
  app.get("/database", () => {
    throw new Error("no such column: body");
  });
  app.get("/stored-json", (c) => c.json(JSON.parse("{corrupt")));
  app.post("/stored-json", async (c) => {
    await c.req.json();
    return c.json(JSON.parse("{corrupt"));
  });
  app.post("/echo", async (c) => c.json(await c.req.json()));
  return app;
}

describe("handleApiError", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { method: "GET", path: "/database", body: undefined },
    { method: "GET", path: "/stored-json", body: undefined },
    { method: "POST", path: "/stored-json", body: "{}" },
  ])("logs and returns 500 for server faults: $method $path", async ({ method, path, body }) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await createTestApp().request(path, { method, body });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "INTERNAL_ERROR", message: "Internal server error" },
    });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it.each(["{bad", ""])("returns 400 for malformed request body %j", async (body) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await createTestApp().request("/echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "BAD_REQUEST", message: "Invalid request body" },
    });
    expect(log).not.toHaveBeenCalled();
  });
});
