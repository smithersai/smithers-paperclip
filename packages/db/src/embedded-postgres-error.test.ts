import { describe, expect, it } from "vitest";
import { createEmbeddedPostgresLogBuffer, formatEmbeddedPostgresError } from "./embedded-postgres-error.js";

describe("formatEmbeddedPostgresError", () => {
  it("adds a shared-memory hint when initdb logs expose the real cause", () => {
    const error = formatEmbeddedPostgresError("Postgres init script exited with code 1.", {
      fallbackMessage: "Failed to initialize embedded PostgreSQL cluster",
      recentLogs: [
        "running bootstrap script ...",
        "FATAL:  could not create shared memory segment: Cannot allocate memory",
        "DETAIL:  Failed system call was shmget(key=123, size=56, 03600).",
      ],
    });

    expect(error.message).toContain("could not allocate shared memory");
    expect(error.message).toContain("kern.sysv.shm");
    expect(error.message).toContain("could not create shared memory segment");
  });

  it("uses the fallback message when the error and recent logs are omitted", () => {
    const error = formatEmbeddedPostgresError(undefined, {
      fallbackMessage: "Failed to start",
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe("Failed to start");
  });

  it("detects a shared-memory cause older than the eight displayed log lines", () => {
    const cause = "FATAL: could not create shared memory segment: Cannot allocate memory";
    const recentLines = Array.from({ length: 8 }, (_, index) => `later log ${index + 1}`);
    const error = formatEmbeddedPostgresError(undefined, {
      fallbackMessage: "Failed to start",
      recentLogs: [cause, ...recentLines],
    });

    expect(error.message).toContain("could not allocate shared memory");
    expect(error.message).toContain("kern.sysv.shm");
    expect(error.message).not.toContain(cause);
    expect(error.message.split("Recent embedded Postgres logs: ")).toEqual([
      expect.stringContaining("Failed to start"),
      recentLines.join(" | "),
    ]);
  });

  it("returns log snapshots independent of caller mutations and later appends", () => {
    const buffer = createEmbeddedPostgresLogBuffer(2);
    buffer.append("line one\nline two");
    const snapshot = buffer.getRecentLogs();

    snapshot[0] = "changed by caller";
    snapshot.push("added by caller");
    expect(buffer.getRecentLogs()).toEqual(["line one", "line two"]);

    buffer.append("line three");
    expect(buffer.getRecentLogs()).toEqual(["line two", "line three"]);
    expect(snapshot).toEqual(["changed by caller", "line two", "added by caller"]);
  });

  it("keeps only recent non-empty log lines in the collector", () => {
    const buffer = createEmbeddedPostgresLogBuffer(2);
    buffer.append("line one\n\n");
    buffer.append("line two");
    buffer.append("line three");

    expect(buffer.getRecentLogs()).toEqual(["line two", "line three"]);
  });
});
