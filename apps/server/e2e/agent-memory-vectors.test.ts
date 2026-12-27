import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearAgentMemory, searchAgentMemory, setAgentMemoryFact } from "../src/agents/memory.js";
import { closeDatabase, getSqlite, initDatabase } from "../src/domain/db/client.js";

describe("agent memory vectors", () => {
  beforeEach(() => {
    initDatabase({ path: ":memory:" });
  });
  afterEach(closeDatabase);

  it("can read pre-existing vectors without re-indexing or leaking across namespaces", async () => {
    await setAgentMemoryFact("company", "agent", "topic", "oranges");
    const db = getSqlite();
    db.exec("DELETE FROM _smithers_memory_facts");
    db.prepare(
      "UPDATE _smithers_vectors SET id = ?, content = ?, metadata_json = ?, document_id = NULL, chunk_index = NULL",
    ).run("old-id", "stored citrus", JSON.stringify({ source: "legacy" }));

    const results = await searchAgentMemory("company", "agent", "oranges", 1);
    expect(results).toMatchObject([{ content: "stored citrus", metadata: { source: "legacy" } }]);
    expect(results[0].score).toBeGreaterThan(0);
    expect(await searchAgentMemory("other", "agent", "oranges", 1)).toEqual([]);
    expect(await searchAgentMemory("company", "other", "oranges", 1)).toEqual([]);
    clearAgentMemory("company", "agent");
    expect(await searchAgentMemory("company", "agent", "oranges", 1)).toEqual([]);
  });

  it("keeps overlapping long chunks, ranks late matches and removes obsolete chunks on update", async () => {
    const content = "cedar ".repeat(500) + "saffron marigold";
    await setAgentMemoryFact("company", "agent", "note", content);
    const chunks = () => getSqlite().prepare(
      "SELECT content, chunk_index FROM _smithers_vectors ORDER BY chunk_index",
    ).all() as { content: string; chunk_index: number }[];
    const rows = chunks();
    expect(rows.length).toBeGreaterThan(2);
    for (const [index, row] of rows.entries()) {
      expect(row.chunk_index).toBe(index);
      expect(row.content.length).toBeLessThanOrEqual(1200);
      if (index) expect(row.content.slice(0, 120)).toBe(rows[index - 1].content.slice(-120));
    }
    expect(rows.map((row, i) => row.content.slice(i ? 120 : 0)).join("")).toBe(`note: ${content}`);
    const matches = await searchAgentMemory("company", "agent", "saffron marigold", 1);
    expect(matches).toHaveLength(1);
    expect(matches[0].content).toContain("saffron marigold");
    expect(matches[0].metadata).toMatchObject({ companyId: "company", agentId: "agent", key: "note" });
    await setAgentMemoryFact("company", "agent", "note", "short");
    expect(chunks()).toEqual([{ chunk_index: 0, content: "note: short" }]);
  });
});
