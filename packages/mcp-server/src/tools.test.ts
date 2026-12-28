import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPaperclipMcpServer } from "./index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaperclipApiClient } from "./client.js";
import { readConfigFromEnv } from "./config.js";
import { createToolDefinitions } from "./tools.js";

function makeClient(companyId: string | null = "11111111-1111-4111-8111-111111111111") {
  return new PaperclipApiClient({
    apiUrl: "http://localhost:3100/api",
    apiKey: "token-123",
    companyId,
    agentId: "22222222-2222-4222-8222-222222222222",
    runId: "33333333-3333-4333-8333-333333333333",
  });
}

function getTool(name: string, client = makeClient()) {
  const tool = createToolDefinitions(client).find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Missing tool ${name}`);
  return tool;
}

function mockJsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("paperclip MCP tools", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports malformed success responses as tool errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>bad gateway</html>")));
    const result = await getTool("paperclipMe").execute({});
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({ error: "Invalid JSON response from Paperclip" });
  });

  it("accepts JSON strings and empty successful responses", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(mockJsonResponse("ready"))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = makeClient();
    await expect(client.requestJson("GET", "/status")).resolves.toBe("ready");
    await expect(client.requestJson("DELETE", "/issues/PAP-1")).resolves.toBeNull();
  });

  it("preserves plain text from HTTP errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("upstream failed", { status: 500 })));
    await expect(makeClient().requestJson("GET", "/agents/me")).rejects.toMatchObject({
      name: "PaperclipApiError", status: 500, body: "upstream failed",
    });
  });

  it("delivers the tool error flag to an MCP client", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mockJsonResponse({ error: "busy" }, 409)));
    const { server } = createPaperclipMcpServer({
      apiUrl: "http://localhost:3100/api",
      apiKey: "test",
      ...makeClient().defaults,
    });
    const client = new Client({ name: "test", version: "1" });
    const [left, right] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(left);
      await client.connect(right);
      const result = await client.callTool({
        name: "paperclipCheckoutIssue",
        arguments: { issueId: "PAP-1" },
      });
      expect(result.isError).toBe(true);
      expect(result.content).toMatchObject([{ type: "text", text: expect.stringContaining("busy") }]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("marks failed checkouts as tool errors while retaining the API details", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mockJsonResponse({ error: "busy" }, 409)));
    const result = await getTool("paperclipCheckoutIssue").execute({ issueId: "PAP-1" });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      status: 409, method: "POST", path: "/issues/PAP-1/checkout", body: { error: "busy" },
    });
  });

  it("marks transport and validation failures as tool errors", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    const tool = getTool("paperclipGetProject");
    expect((await tool.execute({})).isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    const result = await tool.execute({ projectId: "demo" });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({ error: "offline" });
  });

  it.each([
    [undefined, {}],
    ["  ", {}],
    ["{}", { payload: {} }],
    ['{"title":"revised"}', { payload: { title: "revised" } }],
  ] as const)("preserves the resubmission payload choice for %j", async (payloadJson, expected) => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ status: "pending" }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await getTool("paperclipApprovalDecision").execute({
      approvalId: "33333333-3333-4333-8333-333333333333", action: "resubmit", payloadJson,
    });
    expect(result.isError).not.toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual(expected);
  });

  it("rejects non-object resubmissions before sending a replacement", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await getTool("paperclipApprovalDecision").execute({
      approvalId: "33333333-3333-4333-8333-333333333333", action: "resubmit", payloadJson: "null",
    });
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("scopes short project references without overriding explicit companies or UUIDs", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => mockJsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    const tool = getTool("paperclipGetProject");
    const id = "44444444-4444-4444-8444-444444444444";
    await tool.execute({ projectId: "demo" });
    await tool.execute({ projectId: "demo", companyId: id });
    await tool.execute({ projectId: id });
    await getTool("paperclipGetProject", makeClient(null)).execute({ projectId: "demo" });
    expect(fetchMock.mock.calls.map(([url]) => url.search)).toEqual([
      "?companyId=11111111-1111-4111-8111-111111111111", `?companyId=${id}`, "", "",
    ]);
  });

  it("adds auth headers and run id to mutating requests", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ ok: true }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("paperclipUpdateIssue");
    await tool.execute({
      issueId: "PAP-1135",
      status: "done",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe("http://localhost:3100/api/issues/PAP-1135");
    expect(init.method).toBe("PATCH");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer token-123");
    expect((init.headers as Record<string, string>)["X-Paperclip-Run-Id"]).toBe(
      "33333333-3333-4333-8333-333333333333",
    );
  });

  it("uses default company id for company-scoped list tools", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse([{ id: "issue-1" }]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("paperclipListIssues");
    const response = await tool.execute({});

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(String(url)).toBe(
      "http://localhost:3100/api/companies/11111111-1111-4111-8111-111111111111/issues",
    );
    expect(response.content[0]?.text).toContain("issue-1");
  });

  it("prefers an explicit company id over the default when listing agents", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([{ id: "agent-1" }]));
    vi.stubGlobal("fetch", fetchMock);

    const result = await getTool("paperclipListAgents").execute({
      companyId: "55555555-5555-4555-8555-555555555555",
    });

    expect(result.isError).not.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(init.method).toBe("GET");
    expect(new URL(String(url)).pathname).toBe(
      "/api/companies/55555555-5555-4555-8555-555555555555/agents",
    );
  });

  it("preserves includeRoutineExecutions=false when listing issues", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    const result = await getTool("paperclipListIssues").execute({ includeRoutineExecutions: false });

    expect(result.isError).not.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as [URL];
    expect(new URL(String(url)).search).toBe("?includeRoutineExecutions=false");
  });

  it("encodes reserved characters in the issue search query", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const q = "a&status=done#frag + 100%?";

    const result = await getTool("paperclipListIssues").execute({ q });

    expect(result.isError).not.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as [URL];
    const parsed = new URL(String(url));
    expect([...parsed.searchParams.entries()]).toEqual([["q", q]]);
    expect(parsed.hash).toBe("");
  });

  it("uses default agent id for checkout requests", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ id: "PAP-1135", status: "in_progress" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("paperclipCheckoutIssue");
    await tool.execute({
      issueId: "PAP-1135",
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      agentId: "22222222-2222-4222-8222-222222222222",
      expectedStatuses: ["todo", "backlog", "blocked"],
    });
  });

  it("defaults issue document format to markdown", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ key: "plan", latestRevisionNumber: 2 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("paperclipUpsertIssueDocument");
    await tool.execute({
      issueId: "PAP-1135",
      key: "plan",
      body: "# Updated",
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      format: "markdown",
      body: "# Updated",
    });
  });

  it("rejects invalid UUID variants before sending an approval request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await getTool("paperclipCreateApproval").execute({
      type: "hire_agent",
      payload: { branch: "test" },
      issueIds: ["44444444-4444-4444-4444-444444444444"],
    });
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates approvals with the expected company-scoped payload", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({ id: "approval-1" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = getTool("paperclipCreateApproval");
    await tool.execute({
      type: "hire_agent",
      payload: { branch: "pap-1167" },
      issueIds: ["44444444-4444-4444-8444-444444444444"],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe(
      "http://localhost:3100/api/companies/11111111-1111-4111-8111-111111111111/approvals",
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      type: "hire_agent",
      payload: { branch: "pap-1167" },
      issueIds: ["44444444-4444-4444-8444-444444444444"],
    });
  });

  it.each(["null", "false", "0", '""', "   ", undefined])(
    "distinguishes a JSON scalar from an omitted body for %j",
    async (jsonBody) => {
      const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ ok: true }));
      vi.stubGlobal("fetch", fetchMock);
      const config = readConfigFromEnv({
        PAPERCLIP_API_URL: " http://localhost:3100/api/// ",
        PAPERCLIP_API_KEY: " test ",
      });
      const tool = getTool("paperclipApiRequest", new PaperclipApiClient(config));
      await tool.execute({ method: "POST", path: "/example", jsonBody });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
      expect(String(url)).toBe("http://localhost:3100/api/example");
      expect(init.body).toBe(jsonBody?.trim() || undefined);
      expect(new Headers(init.headers).get("content-type")).toBe(jsonBody?.trim() ? "application/json" : null);
    },
  );

  it("rejects invalid generic request paths", async () => {
    vi.stubGlobal("fetch", vi.fn());

    const tool = getTool("paperclipApiRequest");
    const response = await tool.execute({
      method: "GET",
      path: "issues",
    });

    expect(response.content[0]?.text).toContain("path must start with /");
  });

  it("rejects generic request paths that escape /api", async () => {
    vi.stubGlobal("fetch", vi.fn());

    const tool = getTool("paperclipApiRequest");
    const response = await tool.execute({
      method: "GET",
      path: "/../../secret",
    });

    expect(response.content[0]?.text).toContain("must not contain '..'");
  });
});
