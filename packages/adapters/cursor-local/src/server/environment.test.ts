import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testEnvironment } from "./test.js";

let root: string;

async function writeLogin(cursorHome: string, email: string) {
  await fs.mkdir(cursorHome, { recursive: true });
  await fs.writeFile(path.join(cursorHome, "cli-config.json"), JSON.stringify({ authInfo: { email } }));
}

async function checkAuth(env: Record<string, string>) {
  const result = await testEnvironment({
    companyId: "company-1",
    adapterType: "cursor",
    config: { command: process.execPath, cwd: root, env },
  });
  return result.checks.find((check) => check.code === "cursor_native_auth_present" || check.code === "cursor_api_key_missing");
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "cursor-environment-"));
  vi.stubEnv("HOME", path.join(root, "server"));
  vi.stubEnv("CURSOR_API_KEY", "");
  await writeLogin(path.join(root, "server", ".cursor"), "server@example.com");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

describe("cursor native auth check", () => {
  it("does not use the server login when HOME is configured", async () => {
    const check = await checkAuth({ HOME: path.join(root, "custom") });
    expect(check?.code).toBe("cursor_api_key_missing");
  });

  it("reads the login under the configured HOME", async () => {
    await writeLogin(path.join(root, "custom", ".cursor"), "custom@example.com");
    const check = await checkAuth({ HOME: path.join(root, "custom") });
    expect(check?.detail).toContain("custom@example.com");
  });

  it("prefers CURSOR_HOME over HOME", async () => {
    await writeLogin(path.join(root, "cursor-home"), "cursor-home@example.com");
    const check = await checkAuth({ HOME: path.join(root, "custom"), CURSOR_HOME: path.join(root, "cursor-home") });
    expect(check?.detail).toContain("cursor-home@example.com");
  });
});
