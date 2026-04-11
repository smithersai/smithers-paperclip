import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { AGENT_ICON_NAMES } from "../../../packages/shared/src/constants.js";
import { llmReflectionRoutes } from "../src/api/compatibility-routes/llms.js";
import { ghFetch, gitHubApiBase } from "../src/domain/services/github-fetch-service.js";

describe("LLM text reflection and GitHub integration", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns an agent configuration text index", async () => {
    const app = createLlmTestApp();
    const response = await app.request("/api/llms/agent-configuration.txt");
    expect(response.status).toBe(200);
    const payload = await response.text();

    expect(payload).toContain("# Paperclip Agent Configuration Index");
    expect(payload).toContain("Installed adapters:");
    expect(payload).toContain("/api/llms/agent-configuration/claude_local");
    expect(payload).toContain("GET /api/agents/:id/configuration");
  });

  it("returns adapter-specific configuration documentation", async () => {
    const app = createLlmTestApp();
    const response = await app.request("/api/llms/agent-configuration/claude_local");
    expect(response.status).toBe(200);
    const payload = await response.text();

    expect(payload).toContain("# claude_local agent configuration");
    expect(payload).toContain("Source schema endpoint: /api/adapters/claude_local/config-schema");
    expect(payload).toContain("Fields:");
    expect(payload).toContain("- model");
  });

  it("returns all available agent icons in text form", async () => {
    const app = createLlmTestApp();
    const response = await app.request("/api/llms/agent-icons.txt");
    expect(response.status).toBe(200);
    const payload = await response.text();
    const iconsFromText = payload
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2).trim())
      .filter(Boolean);

    expect(AGENT_ICON_NAMES.length).toBeGreaterThanOrEqual(40);
    expect(iconsFromText.length).toBeGreaterThanOrEqual(40);
    expect(new Set(iconsFromText).size).toBeGreaterThanOrEqual(40);
    for (const icon of AGENT_ICON_NAMES) {
      expect(iconsFromText).toContain(icon);
    }
  });

  it("invokes the GitHub fetch service with mocked external calls", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const url = `${gitHubApiBase("github.com")}/repos/paperclipai/paperclip`;

    const response = await ghFetch(url, {
      headers: {
        accept: "application/vnd.github+json",
      },
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(url, {
      headers: {
        accept: "application/vnd.github+json",
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });
});

function createLlmTestApp(): Hono {
  const app = new Hono();
  app.use("/api/*", async (c, next) => {
    c.set("actor", {
      type: "board",
      id: "__local_board__",
      scopes: ["*"],
    });
    await next();
  });
  app.route("/api", llmReflectionRoutes());
  return app;
}
