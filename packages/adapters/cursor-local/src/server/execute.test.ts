import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { models } from "../index.js";
import { execute } from "./execute.js";

type Attempt = { stdout?: string; stderr?: string; exitCode?: number };

const FAKE_AGENT = `#!/usr/bin/env node
const fs = require("node:fs");
fs.readFileSync(0);
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_CALLS, JSON.stringify(args) + "\\n");
const attempt = JSON.parse(args.includes("--resume") ? process.env.FAKE_RESUME : process.env.FAKE_FRESH);
process.stdout.write(attempt.stdout || "");
process.stderr.write(attempt.stderr || "");
process.exitCode = attempt.exitCode || 0;
`;

let root: string;
let serverHome: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "cursor-execute-"));
  serverHome = path.join(root, "server-home");
  await fs.mkdir(serverHome);
  await fs.writeFile(path.join(root, "agent"), FAKE_AGENT, { mode: 0o755 });
  vi.stubEnv("HOME", serverHome);
  for (const key of ["CURSOR_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENROUTER_API_KEY"]) {
    vi.stubEnv(key, "");
  }
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

async function run(options: {
  fresh?: Attempt;
  resume?: Attempt;
  sessionCwd?: string;
  env?: Record<string, string>;
  config?: Record<string, unknown>;
} = {}) {
  const cwd = path.join(root, "work");
  const callsPath = path.join(root, "calls.jsonl");
  const result = await execute({
    runId: "run-1",
    agent: { id: "agent-1", companyId: "company-1", name: "Agent", adapterType: "cursor", adapterConfig: {} },
    runtime: {
      sessionId: options.sessionCwd ? "old" : null,
      sessionParams: options.sessionCwd ? { sessionId: "old", cwd: options.sessionCwd } : null,
      sessionDisplayId: null,
      taskKey: null,
    },
    config: {
      command: path.join(root, "agent"),
      cwd,
      ...options.config,
      env: {
        PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
        FAKE_CALLS: callsPath,
        FAKE_FRESH: JSON.stringify(options.fresh ?? {}),
        FAKE_RESUME: JSON.stringify(options.resume ?? {}),
        ...options.env,
      },
    },
    context: {},
    onLog: async () => {},
  });
  const calls = (await fs.readFile(callsPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as string[]);
  return { result, calls };
}

describe("cursor execute sessions", () => {
  it("does not rebind a session saved for another cwd", async () => {
    const { result, calls } = await run({ sessionCwd: path.join(root, "other") });
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("--resume");
    expect(result.sessionId).toBeNull();
    expect(result.sessionParams).toBeNull();
  });

  it("clears an unknown session when the fresh retry emits no session ID", async () => {
    const { result, calls } = await run({
      sessionCwd: path.join(root, "work"),
      resume: { stderr: "Error: unknown session old\n", exitCode: 1 },
    });
    expect(calls).toHaveLength(2);
    expect(result.sessionId).toBeNull();
    expect(result.clearSession).toBe(true);
  });

  it("keeps a resumed session when the run emits no session ID", async () => {
    const { result } = await run({ sessionCwd: path.join(root, "work") });
    expect(result.sessionId).toBe("old");
  });

  it("does not rerun when tool output mentions a missing session", async () => {
    const event = { type: "tool_call", subtype: "completed", tool_call: { shell: { result: "session abc not found" } } };
    const { result, calls } = await run({
      sessionCwd: path.join(root, "work"),
      resume: { stdout: `${JSON.stringify(event)}\n`, stderr: "disk full\n", exitCode: 1 },
    });
    expect(calls).toHaveLength(1);
    expect(result.errorMessage).toBe("disk full");
  });
});

describe("cursor execute skills", () => {
  it("links skills under the configured HOME", async () => {
    const customHome = path.join(root, "custom-home");
    const source = path.join(root, "skill-source");
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, "SKILL.md"), "# Demo\n");
    await run({
      env: { HOME: customHome },
      config: { paperclipRuntimeSkills: [{ key: "demo", runtimeName: "demo", source, required: true }] },
    });
    expect(await fs.readlink(path.join(customHome, ".cursor", "skills", "demo"))).toBe(source);
    await expect(fs.lstat(path.join(serverHome, ".cursor", "skills", "demo"))).rejects.toThrow();
  });
});

describe("cursor execute provider", () => {
  const opusModels = models.map(({ id }) => id).filter((id) => id.startsWith("opus"));

  it.each(opusModels)("attributes %s to Anthropic", async (model) => {
    const subscription = await run({ config: { model } });
    expect(subscription.result).toMatchObject({ provider: "anthropic", biller: "cursor" });
    const api = await run({ config: { model }, env: { CURSOR_API_KEY: "test-key" } });
    expect(api.result).toMatchObject({ provider: "anthropic", biller: "anthropic" });
  });
});

describe("cursor execute structured failures", () => {
  it.each([
    ["is_error with exit 0", { type: "result", is_error: true, result: "quota exceeded" }, 0],
    ["a failed subtype with exit 1", { type: "result", subtype: "failed", result: "quota exceeded" }, 1],
  ])("returns the cause for %s", async (_name, event, exitCode) => {
    const { result } = await run({
      fresh: { stdout: `${JSON.stringify(event)}\n`, stderr: "unrelated warning\n", exitCode },
    });
    expect(result.errorMessage).toBe("quota exceeded");
  });

  it("ignores an earlier error event when the final result succeeds", async () => {
    const events = [{ type: "error", message: "transient" }, { type: "result", subtype: "success", result: "done" }];
    const { result } = await run({
      fresh: { stdout: `${events.map((event) => JSON.stringify(event)).join("\n")}\n` },
    });
    expect(result.errorMessage).toBeNull();
  });
});
