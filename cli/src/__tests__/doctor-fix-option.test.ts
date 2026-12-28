import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { doctorMock } = vi.hoisted(() => ({ doctorMock: vi.fn() }));

vi.mock("../commands/doctor.js", () => ({ doctor: doctorMock }));

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_ARGV = process.argv;

describe("doctor repair flags", () => {
  let root = "";

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "paperclip-doctor-fix-"));
    process.env = { ...ORIGINAL_ENV, PAPERCLIP_HOME: root };
    doctorMock.mockReset();
    vi.resetModules();
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    process.argv = ORIGINAL_ARGV;
    process.env = { ...ORIGINAL_ENV };
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.each(["--fix", "--repair"])("enables repair for doctor %s", async (flag) => {
    process.argv = ["node", "paperclipai", "doctor", flag, "--config", path.join(root, "config.json")];

    await import("../index.js");

    await vi.waitFor(() => expect(doctorMock).toHaveBeenCalledOnce());
    expect(doctorMock).toHaveBeenCalledWith(expect.objectContaining({ repair: true }));
  }, 30_000);
});
