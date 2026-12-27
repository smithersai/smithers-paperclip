import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runChildProcess, runningProcesses } from "../src/server-utils.js";

const options = {
  cwd: process.cwd(),
  env: {},
  timeoutSec: 5,
  graceSec: 1,
  onLog: async () => {},
};

describe("runChildProcess", () => {
  it.runIf(process.platform !== "win32")("escalates when a child ignores SIGTERM", async () => {
    const id = randomUUID();
    const script = [
      "process.on('SIGTERM', () => process.stdout.write('term'));",
      "setTimeout(() => process.exit(99), 4000);",
    ].join("\n");
    const result = await runChildProcess(id, process.execPath, ["-e", script], {
      ...options,
      timeoutSec: 1,
    });
    expect(result).toMatchObject({ timedOut: true, stdout: "term", signal: "SIGKILL", exitCode: null });
    expect(runningProcesses.has(id)).toBe(false);
  }, 8000);

  it("returns the child's own failure when it exits without reading stdin", async () => {
    const result = await runChildProcess(
      randomUUID(),
      process.execPath,
      ["-e", "process.stderr.write('no input accepted'); process.exitCode = 2;"],
      { ...options, stdin: "x".repeat(4 * 1024 * 1024) },
    );
    expect(result).toMatchObject({ timedOut: false, exitCode: 2, stderr: "no input accepted" });
  });

  it("decodes split UTF-8 on both output streams for capture and logging", async () => {
    const logs = { stdout: "", stderr: "" };
    const result = await runChildProcess(
      randomUUID(),
      process.execPath,
      ["-e", [
        "for (const stream of [process.stdout, process.stderr]) {",
        "  stream.write(Buffer.from([0xe2, 0x82]));",
        "  setTimeout(() => stream.write(Buffer.from([0xac])), 100);",
        "}",
      ].join("\n")],
      {
        ...options,
        onLog: async (stream, text) => { logs[stream] += text; },
      },
    );
    expect(result).toMatchObject({ exitCode: 0, stdout: "€", stderr: "€" });
    expect(logs).toEqual({ stdout: "€", stderr: "€" });
  });

  it.runIf(process.platform === "win32")("runs a command wrapper in a path with spaces", async () => {
    const dir = await mkdtemp(join(tmpdir(), "adapter path "));
    try {
      const wrapper = join(dir, "echo args.cmd");
      await writeFile(wrapper, "@echo off\r\necho [%~1][%~2]\r\n");
      const result = await runChildProcess(randomUUID(), wrapper, ["two words", "next"], options);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toBe("[two words][next]");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
