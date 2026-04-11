import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectRuntimeModel,
  fromAgentRecord,
  listRuntimeModels,
  normalizeRuntimeType,
  runtimeCatalog,
  runtimeConfigSchema,
  runtimeDiagnostics,
  testRuntimeEnvironment,
} from "./factory.js";

describe("runtime factory compatibility mapping", () => {
  it("normalizes runtime aliases", () => {
    expect(normalizeRuntimeType("codex")).toBe("codex_local");
    expect(normalizeRuntimeType("openclaw")).toBe("openclaw_gateway");
    expect(normalizeRuntimeType("cursor")).toBe("cursor");
  });

  it("lists runtime catalog and models for built-ins", () => {
    const catalog = runtimeCatalog();
    expect(catalog.some((entry) => entry.type === "claude_local")).toBe(true);
    expect(catalog.some((entry) => entry.type === "codex_local")).toBe(true);
    expect(listRuntimeModels("codex_local").length).toBeGreaterThan(0);
  });

  it("detects explicit model and runtime defaults", () => {
    const explicit = detectRuntimeModel("codex_local", [{ model: "gpt-5" }]);
    expect(explicit).toMatchObject({
      model: "gpt-5",
      source: "agent_config",
    });

    const fallback = detectRuntimeModel("codex_local", []);
    expect(fallback).toMatchObject({
      model: "gpt-5.3-codex",
      source: "runtime_default",
    });
  });

  it("builds runtime config schemas with model options", () => {
    const processSchema = runtimeConfigSchema("process");
    expect(processSchema.fields.some((field) => field.key === "command")).toBe(true);

    const codexSchema = runtimeConfigSchema("codex_local");
    const modelField = codexSchema.fields.find((field) => field.key === "model");
    expect(modelField?.options?.length ?? 0).toBeGreaterThan(0);
  });

  it("reports compatibility diagnostics for mapped runtimes", () => {
    const diagnostics = runtimeDiagnostics("cursor", {});
    expect(diagnostics.runtimeType).toBe("cursor");
    expect(diagnostics.canonicalType).toBe("codex_local");
    expect(diagnostics.warnings.length).toBeGreaterThan(0);
  });

  it("validates process runtime environment with an executable command", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "smithers-runtime-env-"));
    const scriptPath = join(workspace, "agent-script.sh");
    await writeFile(scriptPath, "#!/bin/sh\necho runtime-ok\n", "utf8");
    await chmod(scriptPath, 0o755);

    try {
      const result = await testRuntimeEnvironment("process", {
        command: scriptPath,
        cwd: workspace,
      });

      expect(result.status).toBe("pass");
      expect(result.checks.some((check) => check.code === "process_command_resolvable")).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("returns failure diagnostics for unknown runtimes", async () => {
    const result = await testRuntimeEnvironment("unknown_runtime", {});
    expect(result.status).toBe("fail");
    expect(result.checks.some((check) => check.code === "runtime_unknown")).toBe(true);
  });

  it("executes process wrapper runtime", async () => {
    const agent = fromAgentRecord({
      runtimeType: "process",
      runtimeConfig: {
        command: process.execPath,
        args: ["-e", "process.stdout.write('process-agent-ok')"],
      },
      name: "process-agent",
    }) as any;

    const result = await agent.generate({ prompt: "ping" });
    expect(result.output.output).toContain("process-agent-ok");
    expect(result.output.error).toBeNull();
  });

  it("executes HTTP compatibility wrapper for openclaw runtime", async () => {
    const server = createServer((req, res) => {
      if (req.method === "HEAD") {
        res.statusCode = 200;
        res.end();
        return;
      }

      let body = "";
      req.on("data", (chunk) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const payload = JSON.parse(body || "{}");
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            output: `http-agent-ok:${String(payload.prompt ?? "")}`,
            inputTokens: 3,
            outputTokens: 2,
            costCents: 0,
            sessionId: "http-session-1",
          }),
        );
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });

    try {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Server did not bind to a TCP port");
      }

      const agent = fromAgentRecord({
        runtimeType: "openclaw_gateway",
        runtimeConfig: {
          url: `http://127.0.0.1:${address.port}/run`,
        },
        name: "http-agent",
      }) as any;

      const result = await agent.generate({ prompt: "hello" });
      expect(result.output.output).toContain("http-agent-ok:hello");
      expect(result.output.sessionId).toBe("http-session-1");
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });
});
