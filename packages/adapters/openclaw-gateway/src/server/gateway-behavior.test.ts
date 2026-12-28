import type { AdapterExecutionContext } from "@paperclipai/adapter-utils";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { parseOpenClawGatewayStdoutLine } from "../ui/parse-stdout.js";
import { execute } from "./execute.js";
import { testEnvironment } from "./test.js";

const RUN_ID = "run-123";
const EVENT_PREFIX = "[openclaw-gateway:event]";
const DEFAULT_KEY_PATH = "~/.openclaw/workspace/paperclip-claimed-api-key.json";

type JsonRecord = Record<string, unknown>;
type GatewayRequest = { id: string; method: string; params: JsonRecord };
type GatewayScript = {
  events?: { stream: string; data: JsonRecord }[];
  accepted?: JsonRecord;
  wait?: JsonRecord;
};

const servers: WebSocketServer[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function startGateway(script: GatewayScript = {}) {
  const requests: GatewayRequest[] = [];
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));

  server.on("connection", (socket) => {
    const send = (frame: JsonRecord) => socket.send(JSON.stringify(frame));
    socket.on("message", (raw) => {
      const request = JSON.parse(raw.toString()) as GatewayRequest;
      requests.push(request);
      const reply = (payload: JsonRecord) => send({ type: "res", id: request.id, ok: true, payload });

      if (request.method === "connect") {
        reply({ protocol: 3 });
      } else if (request.method === "agent") {
        reply({ runId: RUN_ID, status: "accepted", ...script.accepted });
      } else if (request.method === "agent.wait") {
        for (const event of script.events ?? []) {
          send({ type: "event", event: "agent", payload: { runId: RUN_ID, ...event } });
        }
        reply({ runId: RUN_ID, status: "ok", ...script.wait });
      }
    });
    send({ type: "event", event: "connect.challenge", payload: { nonce: "nonce-1" } });
  });

  const { port } = server.address() as AddressInfo;
  return { url: `ws://127.0.0.1:${port}`, requests };
}

async function runAdapter(config: JsonRecord) {
  const logs: string[] = [];
  const ctx = {
    runId: RUN_ID,
    agent: { id: "agent-1", companyId: "company-1", name: "Agent" },
    config: { timeoutSec: 2, disableDeviceAuth: true, ...config },
    context: {},
    onLog: async (_stream: string, chunk: string) => {
      logs.push(chunk);
    },
  } as unknown as AdapterExecutionContext;
  const result = await execute(ctx);
  return { result, logs };
}

function runEnvironmentTest(config: JsonRecord) {
  return testEnvironment({
    adapterType: "openclaw_gateway",
    companyId: "company-1",
    config,
  } as unknown as Parameters<typeof testEnvironment>[0]);
}

describe("execute wake text", () => {
  it.each([
    ["the configured path", "/data/agent-b/key.json", "/data/agent-b/key.json"],
    ["the default path", undefined, DEFAULT_KEY_PATH],
  ])("names %s for the claimed API key", async (_label, claimedApiKeyPath, expected) => {
    const gateway = await startGateway();
    await runAdapter({ url: gateway.url, claimedApiKeyPath });

    const message = String(gateway.requests.find((entry) => entry.method === "agent")?.params.message);
    expect(message).toContain(`PAPERCLIP_API_KEY=<token from ${expected}>`);
    expect(message).toContain(`Load PAPERCLIP_API_KEY from ${expected} `);
    expect(message.includes(DEFAULT_KEY_PATH)).toBe(expected === DEFAULT_KEY_PATH);
  });
});

describe("execute summary", () => {
  it("preserves whitespace in streamed deltas", async () => {
    const gateway = await startGateway({
      events: ["Hello", " world", "\n", "- item"].map((delta) => ({ stream: "assistant", data: { delta } })),
    });
    const { result } = await runAdapter({ url: gateway.url });
    expect(result.summary).toBe("Hello world\n- item");
  });

  it("does not replace a whitespace delta with the accompanying text", async () => {
    const gateway = await startGateway({
      events: [
        { stream: "assistant", data: { delta: "Hello", text: "Hello" } },
        { stream: "assistant", data: { delta: " ", text: "Hello " } },
        { stream: "assistant", data: { delta: "world", text: "Hello world" } },
      ],
    });
    const { result } = await runAdapter({ url: gateway.url });
    expect(result.summary).toBe("Hello world");
  });

  it("prefers nested agent.wait result text over acceptance text", async () => {
    const gateway = await startGateway({
      accepted: { summary: "Queued" },
      wait: { result: { payloads: [{ text: "Done" }] } },
    });
    const { result } = await runAdapter({ url: gateway.url });
    expect(result.summary).toBe("Done");
  });

  it("falls back to acceptance text when agent.wait has none", async () => {
    const gateway = await startGateway({ accepted: { summary: "Queued" } });
    const { result } = await runAdapter({ url: gateway.url });
    expect(result.summary).toBe("Queued");
  });
});

describe("execute event logging", () => {
  it("keeps oversized events readable by the transcript parser", async () => {
    const long = "x".repeat(9_000);
    const gateway = await startGateway({
      events: [
        { stream: "assistant", data: { text: long } },
        { stream: "assistant", data: { text: long, delta: "tail" } },
        { stream: "assistant", data: { delta: "\"\n".repeat(5_000) } },
        { stream: "error", data: { error: long } },
        { stream: "tool", data: { output: { body: long } } },
      ],
    });
    const { logs } = await runAdapter({ url: gateway.url });
    const lines = logs.filter((line) => line.startsWith(EVENT_PREFIX));
    expect(lines).toHaveLength(5);

    for (const line of lines) {
      const json = line.slice(line.indexOf("data=") + "data=".length).trim();
      expect(json.length).toBeLessThanOrEqual(8_000);
      expect(JSON.parse(json)).toMatchObject({ truncated: true });
    }

    const ts = "2026-12-26T00:00:00.000Z";
    const entries = lines.map((line) => parseOpenClawGatewayStdoutLine(line, ts));
    const truncatedText = expect.stringMatching(/^x+\.\.\. \[truncated from 9000 chars\]$/);
    expect(entries[0]).toEqual([{ kind: "assistant", ts, text: truncatedText }]);
    expect(entries[1]).toEqual([{ kind: "assistant", ts, text: "tail", delta: true }]);
    expect(entries[2]).toEqual([
      { kind: "assistant", ts, text: expect.stringContaining("[truncated from 10000 chars]"), delta: true },
    ]);
    expect(entries[3]).toEqual([{ kind: "stderr", ts, text: truncatedText }]);
    expect(entries[4]).toEqual([]);
  });
});

describe("execute runtime services", () => {
  it("reports a documented preview URL when agentMeta is also present", async () => {
    const gateway = await startGateway({
      wait: { result: { meta: { agentMeta: { model: "x" }, previewUrl: "https://preview.example" } } },
    });
    const { result } = await runAdapter({ url: gateway.url });
    expect(result.model).toBe("x");
    expect(result.runtimeServices).toMatchObject([
      { serviceName: "preview", url: "https://preview.example" },
    ]);
  });

  it("prefers agentMeta per field and keeps the other documented fields", async () => {
    const gateway = await startGateway({
      wait: {
        meta: {
          agentMeta: { previewUrl: "https://agent.example" },
          previewUrl: "https://meta.example",
          previewId: "meta-preview",
          runtimeServices: [{ serviceName: "api" }],
        },
      },
    });
    const { result } = await runAdapter({ url: gateway.url });
    expect(result.runtimeServices).toHaveLength(2);
    expect(result.runtimeServices).toMatchObject([
      { serviceName: "api" },
      { serviceName: "preview", url: "https://agent.example", providerRef: "https://agent.example" },
    ]);
  });
});

describe("testEnvironment", () => {
  it("sends the configured password in the connect probe", async () => {
    const gateway = await startGateway();
    const result = await runEnvironmentTest({ url: gateway.url, password: "example-password" });
    const connect = gateway.requests.find((entry) => entry.method === "connect");
    expect(connect?.params.auth).toEqual({ password: "example-password" });
    expect(result.status).toBe("pass");
  });
});

describe("IPv6 loopback", () => {
  // Nothing needs to listen here: the plaintext check does not depend on the connection.
  const url = "ws://[::1]:1";

  it("is not flagged as remote by testEnvironment", async () => {
    const result = await runEnvironmentTest({ url });
    expect(result.checks.map((check) => check.code)).not.toContain(
      "openclaw_gateway_plaintext_remote_ws",
    );
  });

  it("is not flagged as remote by execute", async () => {
    const { logs } = await runAdapter({ url });
    expect(logs.some((line) => line.includes("connecting to"))).toBe(true);
    expect(logs.some((line) => line.includes("plaintext ws://"))).toBe(false);
  });
});
