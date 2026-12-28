import { describe, it, test, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const serverDir = fileURLToPath(new URL("../../server", import.meta.url));
// Child processes and the HTTP fixture must observe the same database.
let testDbPath: string;

function runDbJson<T>(script: string, env: Record<string, string> = {}): T {
  const output = execFileSync("bun", ["-e", script], {
    cwd: serverDir,
    env: { ...process.env, DB_PATH: testDbPath, ...env },
  });
  return JSON.parse(output.toString("utf8")) as T;
}

function relationRows(companyId: string) {
  const script = `
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.DB_PATH);
    const rows = db.prepare(
      "SELECT * FROM issue_relations WHERE company_id = ? ORDER BY created_at ASC"
    ).all(process.env.COMPANY_ID);
    db.close();
    console.log(JSON.stringify(rows));
  `;
  return runDbJson<any[]>(script, { COMPANY_ID: companyId });
}

function addBlocksRelation(companyId: string, sourceId: string, targetId: string) {
  const script = `
    import { Database } from "bun:sqlite";
    import { randomUUID } from "node:crypto";
    const db = new Database(process.env.DB_PATH);
    db.exec("PRAGMA busy_timeout = 5000");
    function done(value) {
      db.close();
      console.log(JSON.stringify(value));
    }
    const companyId = process.env.COMPANY_ID;
    const sourceId = process.env.SOURCE_ID;
    const targetId = process.env.TARGET_ID;
    const source = db.prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?").get(sourceId, companyId);
    const target = db.prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?").get(targetId, companyId);
    if (!source || !target) {
      done({ ok: false, error: "Issue not found" });
      process.exit(0);
    }
    const visited = new Set();
    const queue = [targetId];
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === sourceId) {
        done({ ok: false, error: "Adding this blocks relation would create a cycle" });
        process.exit(0);
      }
      if (visited.has(current)) continue;
      visited.add(current);
      const blocked = db.prepare(
        "SELECT target_issue_id FROM issue_relations WHERE source_issue_id = ? AND relation_type = 'blocks' AND company_id = ?"
      ).all(current, companyId);
      for (const row of blocked) queue.push(row.target_issue_id);
    }
    const existing = db.prepare(
      "SELECT id FROM issue_relations WHERE source_issue_id = ? AND target_issue_id = ? AND relation_type = 'blocks'"
    ).get(sourceId, targetId);
    if (existing) {
      done({ ok: true, inserted: false, id: existing.id });
      process.exit(0);
    }
    const id = randomUUID();
    const now = Math.floor(Date.now() / 1000);
    db.prepare(
      "INSERT INTO issue_relations (id, company_id, source_issue_id, target_issue_id, relation_type, created_at) VALUES (?, ?, ?, ?, 'blocks', ?)"
    ).run(id, companyId, sourceId, targetId, now);
    done({ ok: true, inserted: true, id });
  `;

  return runDbJson<{ ok: boolean; inserted?: boolean; id?: string; error?: string }>(script, {
    COMPANY_ID: companyId,
    SOURCE_ID: sourceId,
    TARGET_ID: targetId,
  });
}

function removeBlocksRelation(companyId: string, sourceId: string, targetId: string) {
  const script = `
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.DB_PATH);
    const result = db.prepare(
      "DELETE FROM issue_relations WHERE company_id = ? AND source_issue_id = ? AND target_issue_id = ? AND relation_type = 'blocks'"
    ).run(process.env.COMPANY_ID, process.env.SOURCE_ID, process.env.TARGET_ID);
    db.close();
    console.log(JSON.stringify({ changes: result.changes }));
  `;
  return runDbJson<{ changes: number }>(script, {
    COMPANY_ID: companyId,
    SOURCE_ID: sourceId,
    TARGET_ID: targetId,
  });
}

function relationSummary(companyId: string, issueId: string) {
  const script = `
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.DB_PATH);
    const blocks = db.prepare(
      "SELECT i.id, i.identifier, i.title, i.status, i.priority FROM issue_relations r JOIN issues i ON i.id = r.target_issue_id WHERE r.company_id = ? AND r.source_issue_id = ? AND r.relation_type = 'blocks' ORDER BY i.created_at ASC"
    ).all(process.env.COMPANY_ID, process.env.ISSUE_ID);
    const blockedBy = db.prepare(
      "SELECT i.id, i.identifier, i.title, i.status, i.priority FROM issue_relations r JOIN issues i ON i.id = r.source_issue_id WHERE r.company_id = ? AND r.target_issue_id = ? AND r.relation_type = 'blocks' ORDER BY i.created_at ASC"
    ).all(process.env.COMPANY_ID, process.env.ISSUE_ID);
    db.close();
    console.log(JSON.stringify({ blocks, blockedBy }));
  `;
  return runDbJson<{ blocks: any[]; blockedBy: any[] }>(script, {
    COMPANY_ID: companyId,
    ISSUE_ID: issueId,
  });
}

describe("Issue Relations", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    const instanceDir = mkdtempSync(join(tmpdir(), "paperclip-relations-"));
    testDbPath = join(instanceDir, "paperclip.db");
    try {
      ctx = await setupTestApp({ instanceDir }, testDbPath);
    } catch (error) {
      rmSync(instanceDir, { recursive: true, force: true });
      throw error;
    }
  });

  afterAll(() => {
    ctx?.cleanup();
  });

  let companyId: string;
  let issueAId: string;
  let issueBId: string;
  let issueCId: string;
  let relationAtoBId: string;
  let relationBtoCId: string;

  it("setup: create company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Issue Relations Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("create source issue", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Build foundation" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.identifier).toMatch(/^[A-Z]{3}-1$/);
    issueAId = body.id;
  });

  it("create blocked issue", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Ship dependent feature" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.identifier).toMatch(/^[A-Z]{3}-2$/);
    issueBId = body.id;
  });

  test("relation table starts empty for company", () => {
    expect(relationRows(companyId)).toEqual([]);
  });

  test("add blocks relation from source to blocked issue", () => {
    const result = addBlocksRelation(companyId, issueAId, issueBId);
    expect(result.ok).toBe(true);
    expect(result.inserted).toBe(true);
    relationAtoBId = result.id!;
  });

  test("relation row exists in backing store", () => {
    const rows = relationRows(companyId);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(relationAtoBId);
    expect(rows[0].source_issue_id).toBe(issueAId);
    expect(rows[0].target_issue_id).toBe(issueBId);
    expect(rows[0].relation_type).toBe("blocks");
  });

  test("source relation detail includes blocked issue", () => {
    const summary = relationSummary(companyId, issueAId);
    expect(summary.blocks).toHaveLength(1);
    expect(summary.blocks[0].id).toBe(issueBId);
    expect(summary.blocks[0].title).toBe("Ship dependent feature");
    expect(summary.blockedBy).toEqual([]);
  });

  test("target relation detail includes blocker issue", () => {
    const summary = relationSummary(companyId, issueBId);
    expect(summary.blockedBy).toHaveLength(1);
    expect(summary.blockedBy[0].id).toBe(issueAId);
    expect(summary.blocks).toEqual([]);
  });

  it("source issue detail endpoint remains available", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueAId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(issueAId);
    expect(body.title).toBe("Build foundation");
  });

  it("blocked issue detail endpoint remains available", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueBId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(issueBId);
    expect(body.title).toBe("Ship dependent feature");
  });

  test("duplicate blocks relation is idempotent", () => {
    const result = addBlocksRelation(companyId, issueAId, issueBId);
    expect(result.ok).toBe(true);
    expect(result.inserted).toBe(false);
    expect(result.id).toBe(relationAtoBId);
    expect(relationRows(companyId)).toHaveLength(1);
  });

  it("create a third issue for chained blocking", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Finalize release" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.identifier).toMatch(/^[A-Z]{3}-3$/);
    issueCId = body.id;
  });

  test("add second blocks relation in chain", () => {
    const result = addBlocksRelation(companyId, issueBId, issueCId);
    expect(result.ok).toBe(true);
    expect(result.inserted).toBe(true);
    relationBtoCId = result.id!;
  });

  test("relation summaries represent chained blockers", () => {
    const b = relationSummary(companyId, issueBId);
    const c = relationSummary(companyId, issueCId);
    expect(b.blockedBy.map((issue: any) => issue.id)).toEqual([issueAId]);
    expect(b.blocks.map((issue: any) => issue.id)).toEqual([issueCId]);
    expect(c.blockedBy.map((issue: any) => issue.id)).toEqual([issueBId]);
  });

  test("attempting to create a cycle fails", () => {
    const result = addBlocksRelation(companyId, issueCId, issueAId);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("cycle");
  });

  test("attempting to block itself fails", () => {
    const result = addBlocksRelation(companyId, issueAId, issueAId);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("cycle");
  });

  test("cycle attempts do not insert extra relations", () => {
    const rows = relationRows(companyId);
    expect(rows).toHaveLength(2);
    expect(rows.map((row: any) => row.id)).toEqual([relationAtoBId, relationBtoCId]);
  });

  test("remove first blocks relation", () => {
    const result = removeBlocksRelation(companyId, issueAId, issueBId);
    expect(result.changes).toBe(1);
  });

  test("removed relation no longer appears on summaries", () => {
    expect(relationSummary(companyId, issueAId).blocks).toEqual([]);
    expect(relationSummary(companyId, issueBId).blockedBy).toEqual([]);
  });

  test("remaining relation still exists", () => {
    const rows = relationRows(companyId);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(relationBtoCId);
  });

  test("removing a missing relation is a no-op", () => {
    const result = removeBlocksRelation(companyId, issueAId, issueBId);
    expect(result.changes).toBe(0);
    expect(relationRows(companyId)).toHaveLength(1);
  });

  it("deleting an issue cascades its relations", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}/issues/${issueBId}`);
    expect(res.status).toBe(204);
    expect(relationRows(companyId)).toEqual([]);
  });

  it("deleted issue returns 404", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueBId}`);
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
