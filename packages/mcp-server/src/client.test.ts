import { afterEach, describe, expect, it, vi } from "vitest";
import { PaperclipApiClient } from "./client.js";
import { readConfigFromEnv } from "./config.js";
import { formatErrorResponse, formatTextResponse } from "./format.js";

function makeClient(runId?: string) {
  return new PaperclipApiClient(
    readConfigFromEnv({
      PAPERCLIP_API_URL: " https://paperclip.example/team/// ",
      PAPERCLIP_API_KEY: " test-key ",
      PAPERCLIP_RUN_ID: runId,
    }),
  );
}

function captureRequests() {
  const requests: [URL, RequestInit][] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    requests.push([url, init]);
    return new Response(null, { status: 204 });
  });
  return requests;
}

function caseVariants(verb: string) {
  let variants = [""];
  for (const letter of verb) {
    variants = variants.flatMap((prefix) => [prefix + letter, prefix + letter.toLowerCase()]);
  }
  return variants;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Paperclip request metadata", () => {
  // All 144 case spellings × three run contexts × three per-request policies.
  it.each([
    { verb: "GET", automatic: null },
    { verb: "HEAD", automatic: null },
    { verb: "POST", automatic: "run-7" },
    { verb: "PUT", automatic: "run-7" },
    { verb: "PATCH", automatic: "run-7" },
    { verb: "DELETE", automatic: "run-7" },
  ])("applies the run ID policy independently on each $verb call", async ({ verb, automatic }) => {
    const requests = captureRequests();
    for (const [runId, forced, byDefault] of [
      [undefined, null, null],
      [" \t ", null, null],
      [" run-7 ", "run-7", automatic],
    ] as const) {
      const client = makeClient(runId);
      expect(client.defaults.runId).toBe(forced);
      for (const method of caseVariants(verb)) {
        const start = requests.length;
        await client.requestJson(method, "/issues/PAP-1", { includeRunId: true });
        await client.requestJson(method, "/issues/PAP-1");
        await client.requestJson(method, "/issues/PAP-1", { includeRunId: false });

        const ids = requests.slice(start).map(([, init]) => new Headers(init.headers).get("X-Paperclip-Run-Id"));
        expect(ids, `${method} with runId=${JSON.stringify(runId)}`).toEqual([forced, byDefault, null]);
      }
    }
  });

  it("preserves the API prefix and query while keeping JSON headers local to the body", async () => {
    const requests = captureRequests();
    const client = makeClient("run-7");
    const path = "/issues/PAP-1?label=a%2Bb&label=c%20d";
    const body = { title: "résumé", labels: ["a+b", "c d"], parentId: null };
    await client.requestJson("PATCH", path, { body, includeRunId: false });
    await client.requestJson("DELETE", path);

    expect(requests).toHaveLength(2);
    const [patch, remove] = requests.map(([url, init]) => new Request(url, init));
    for (const request of [patch, remove]) {
      expect(request.url).toBe(`https://paperclip.example/team/api${path}`);
      expect(request.headers.get("Authorization")).toBe("Bearer test-key");
      expect(request.headers.get("Accept")).toBe("application/json");
    }
    expect(patch.method).toBe("PATCH");
    expect(patch.headers.get("Content-Type")).toBe("application/json");
    expect(patch.headers.has("X-Paperclip-Run-Id")).toBe(false);
    await expect(patch.json()).resolves.toEqual(body);
    expect(remove.method).toBe("DELETE");
    expect(remove.headers.has("Content-Type")).toBe(false);
    expect(remove.headers.get("X-Paperclip-Run-Id")).toBe("run-7");
    expect(remove.body).toBeNull();
  });
});

describe("Paperclip responses", () => {
  const path = "/issues/PAP-1?revision=3";
  // The same bytes can be a protocol error on success and useful detail on failure.
  const bodies = [
    { label: "empty body", wire: "", value: null },
    { label: "JSON null", wire: "null", value: null },
    { label: "false", wire: "false", value: false },
    { label: "zero", wire: "0", value: 0 },
    { label: "empty string", wire: '""', value: "" },
    { label: "string containing null", wire: '"null"', value: "null" },
    { label: "array", wire: '[1, null, "two"]', value: [1, null, "two"] },
    { label: "numeric error field", wire: '{"error":42}', value: { error: 42 } },
    {
      label: "string error field",
      wire: '{"error":"stale","revision":4}',
      value: { error: "stale", revision: 4 },
      suffix: ": stale",
    },
    { label: "whitespace only", wire: " \n\t", malformed: true },
    { label: "truncated JSON", wire: '{"error":', malformed: true },
  ];

  it.each(bodies)("handles HTTP 299 ($label)", async ({ wire, value, malformed }) => {
    vi.stubGlobal("fetch", async () => new Response(wire, { status: 299 }));
    const request = makeClient().requestJson("GET", path);
    if (malformed) {
      await expect(request).rejects.toMatchObject({
        message: "Invalid JSON response from Paperclip",
        cause: expect.any(SyntaxError),
      });
      return;
    }
    const decoded = await request;
    expect(decoded).toStrictEqual(value);
    const result = formatTextResponse(decoded);
    expect(result.isError).not.toBe(true);
    expect(result.content).toEqual([{ type: "text", text: expect.any(String) }]);
    const text = result.content[0].text;
    expect(typeof value === "string" ? text : JSON.parse(text)).toStrictEqual(value);
  });

  it.each(bodies)("retains HTTP failure details ($label)", async ({ wire, value, malformed, suffix }) => {
    for (const status of [300, 422, 503]) {
      vi.stubGlobal("fetch", async () => new Response(wire, { status }));
      const result = await makeClient().requestJson("patch", path).then(formatTextResponse, formatErrorResponse);
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: "text", text: expect.any(String) }]);
      expect(JSON.parse(result.content[0].text)).toStrictEqual({
        error: `PATCH ${path} failed with ${status}${suffix ?? ""}`,
        status,
        method: "PATCH",
        path,
        body: malformed ? wire : value,
      });
    }
  });
});
