import { describe, expect, it } from "vitest";
import { buildTranscript, type RunLogChunk } from "./transcript";
import type { UIAdapterModule } from "./types";

describe("buildTranscript", () => {
  const ts = "2026-03-20T13:00:00.000Z";
  const chunks: RunLogChunk[] = [
    { ts, stream: "stdout", chunk: "opened /Users/dotta/project\n" },
    { ts, stream: "stderr", chunk: "stderr /Users/dotta/project" },
  ];

  it("defaults username censoring to off when options are omitted", () => {
    const entries = buildTranscript(chunks, (line, entryTs) => [{ kind: "stdout", ts: entryTs, text: line }]);

    expect(entries).toEqual([
      { kind: "stdout", ts, text: "opened /Users/dotta/project" },
      { kind: "stderr", ts, text: "stderr /Users/dotta/project" },
    ]);
  });

  it("still redacts usernames when explicitly enabled", () => {
    const entries = buildTranscript(chunks, (line, entryTs) => [{ kind: "stdout", ts: entryTs, text: line }], {
      censorUsernameInLogs: true,
    });

    expect(entries).toEqual([
      { kind: "stdout", ts, text: "opened ~/project" },
      { kind: "stderr", ts, text: "stderr ~/project" },
    ]);
  });

  it("creates a fresh stateful parser for each transcript build", () => {
    const statefulAdapter: UIAdapterModule = {
      type: "stateful_test",
      label: "Stateful Test",
      parseStdoutLine: (line, entryTs) => [{ kind: "stdout", ts: entryTs, text: line }],
      createStdoutParser: () => {
        let pending: string | null = null;
        return {
          parseLine: (line, entryTs) => {
            if (line.startsWith("begin:")) {
              pending = line.slice("begin:".length);
              return [];
            }
            if (line === "finish" && pending) {
              const text = `completed:${pending}`;
              pending = null;
              return [{ kind: "stdout", ts: entryTs, text }];
            }
            return [{ kind: "stdout", ts: entryTs, text: `literal:${line}` }];
          },
          reset: () => {
            pending = null;
          },
        };
      },
      ConfigFields: () => null,
      buildAdapterConfig: () => ({}),
    };

    const first = buildTranscript(
      [{ ts, stream: "stdout", chunk: "begin:task-a\n" }],
      statefulAdapter,
    );
    const second = buildTranscript(
      [{ ts, stream: "stdout", chunk: "finish\n" }],
      statefulAdapter,
    );

    expect(first).toEqual([]);
    expect(second).toEqual([{ kind: "stdout", ts, text: "literal:finish" }]);
  });

  it("redacts every field of structured entries", () => {
    const entries = buildTranscript(
      [{ ts, stream: "stdout", chunk: "tool\n" }],
      () => [
        { kind: "tool_call", ts, name: "read", input: { paths: ["/Users/dotta/a"], limit: 2 } },
        { kind: "tool_result", ts, content: "read /home/dotta/a", isError: false },
      ],
      { censorUsernameInLogs: true },
    );

    expect(entries).toEqual([
      { kind: "tool_call", ts, name: "read", input: { paths: ["~/a"], limit: 2 } },
      { kind: "tool_result", ts, content: "read ~/a", isError: false },
    ]);
  });

  it("keeps `this` for class-based stateful parsers", () => {
    class CountingParser {
      private count = 0;
      parseLine(line: string, entryTs: string) {
        this.count += 1;
        return [{ kind: "stdout", ts: entryTs, text: `${this.count}:${line}` }];
      }
      reset() {
        this.count = 0;
      }
    }

    const entries = buildTranscript([{ ts, stream: "stdout", chunk: "a\nb\n" }], {
      parseStdoutLine: () => [],
      createStdoutParser: () => new CountingParser(),
    });

    expect(entries.map((entry) => entry.text)).toEqual(["1:a", "2:b"]);
  });
});
