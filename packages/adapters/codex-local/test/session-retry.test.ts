import { runChildProcess } from "@paperclipai/adapter-utils/server-utils";
import { vi } from "vitest";
import { sessionRetryContract } from "../../session-retry.contract.js";

vi.mock("@paperclipai/adapter-utils/server-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@paperclipai/adapter-utils/server-utils")>()),
  readPaperclipRuntimeSkillEntries: async () => [],
  runChildProcess: vi.fn(),
}));

sessionRetryContract(() => import("../src/server/execute.js"), runChildProcess, {
  id: "thread-2",
  event: { type: "thread.started", thread_id: "thread-2" },
});
