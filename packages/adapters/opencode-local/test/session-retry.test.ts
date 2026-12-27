import { runChildProcess } from "@paperclipai/adapter-utils/server-utils";
import { vi } from "vitest";
import { sessionRetryContract } from "../../session-retry.contract.js";

vi.mock("@paperclipai/adapter-utils/server-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@paperclipai/adapter-utils/server-utils")>()),
  readPaperclipRuntimeSkillEntries: async () => [],
  runChildProcess: vi.fn(),
}));
vi.mock("../src/server/models.js", () => ({ ensureOpenCodeModelConfiguredAndAvailable: async () => {} }));

sessionRetryContract(() => import("../src/server/execute.js"), runChildProcess);
