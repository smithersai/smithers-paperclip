import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fromAgentRecord, testRuntimeEnvironment } from "./factory.js";

function buildAgent(runtimeType: string, runtimeConfig: Record<string, unknown>) {
  return fromAgentRecord({ runtimeType, runtimeConfig, name: "regression-agent" }) as any;
}

async function withServer(listener: RequestListener, run: (url: string) => Promise<void>) {
  const server = createServer(listener);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Server did not bind to a TCP port");
    }
    await run(`http://127.0.0.1:${address.port}/run`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

describe("runtime factory regressions", () => {
  it("reports invalid config instead of substituting another runtime", () => {
    expect(() => buildAgent("process", {})).toThrow(
      "process runtime requires runtimeConfig.command",
    );
    expect(() => buildAgent("http", {})).toThrow("http runtime requires runtimeConfig.url");
  });

  it.each([
    { format: "JSON string", headers: '{"X-Test":"1"}' },
    { format: "object", headers: { "X-Test": "1" } },
  ])("sends HTTP headers configured as a $format", async ({ headers }) => {
    let received: unknown;
    await withServer(
      (req, res) => {
        received = req.headers["x-test"];
        res.end("{}");
      },
      async (url) => {
        await buildAgent("http", { url, headers }).generate({ prompt: "hello" });
      },
    );
    expect(received).toBe("1");
  });

  it("does not send an HTTP request when already aborted", async () => {
    let requests = 0;
    await withServer(
      (_req, res) => {
        requests += 1;
        res.end("{}");
      },
      async (url) => {
        const controller = new AbortController();
        controller.abort();
        const result = await buildAgent("http", { url }).generate({
          prompt: "hello",
          abortSignal: controller.signal,
        });
        expect(result.output.error).toBe("HTTP runtime aborted");
      },
    );
    expect(requests).toBe(0);
  });

  it("reports a mid-request abort as cancellation", async () => {
    const controller = new AbortController();
    await withServer(
      () => controller.abort(),
      async (url) => {
        const result = await buildAgent("http", { url }).generate({
          prompt: "hello",
          abortSignal: controller.signal,
        });
        expect(result.output.error).toBe("HTTP runtime aborted");
      },
    );
  });

  it("settles after the deadline when a process ignores SIGTERM", async () => {
    // The child exits by itself after 8s so a regression cannot leave it running.
    const script = [
      "process.on('SIGTERM', () => {});",
      "process.stdout.write('ready');",
      "setTimeout(() => process.exit(0), 8000);",
    ].join("");
    const agent = buildAgent("process", {
      command: process.execPath,
      args: ["-e", script],
      timeoutMs: 1000,
    });

    const startedAt = Date.now();
    const result = await agent.generate({ prompt: "ping" });

    expect(result.output.output).toBe("ready");
    expect(result.output.error).toBe("Process timed out after 1000ms");
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  it("honors timeoutSec for process agents", async () => {
    const result = await buildAgent("process", {
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 3000)"],
      timeoutSec: 1,
    }).generate({ prompt: "ping" });
    expect(result.output.error).toBe("Process timed out after 1000ms");
  });

  it("honors timeoutSec for HTTP agents", async () => {
    await withServer(
      (_req, res) => {
        setTimeout(() => res.end("{}"), 3000);
      },
      async (url) => {
        const result = await buildAgent("http", { url, timeoutSec: 1 }).generate({ prompt: "hello" });
        expect(result.output.error).toBe("HTTP runtime timed out after 1000ms");
      },
    );
  });

  it("checks relative commands against the configured cwd", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "smithers-relative-command-"));
    try {
      const scriptPath = join(cwd, "run.sh");
      await writeFile(scriptPath, "#!/bin/sh\nexit 0\n", "utf8");
      await chmod(scriptPath, 0o755);
      const result = await testRuntimeEnvironment("process", { command: "./run.sh", cwd });
      expect(result.status).toBe("pass");
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
