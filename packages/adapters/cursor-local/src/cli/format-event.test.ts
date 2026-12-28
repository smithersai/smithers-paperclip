import { afterEach, expect, it, vi } from "vitest";
import { printCursorStreamEvent } from "./format-event.js";

afterEach(() => {
  vi.restoreAllMocks();
});

it("prints a JSON null line instead of throwing", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  expect(() => printCursorStreamEvent("null", false)).not.toThrow();
  expect(log).toHaveBeenCalledWith("null");
});
