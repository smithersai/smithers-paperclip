import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { closeDatabase, getSqlite, initDatabase } from "../db/client.js";
import { migrateDatabase } from "../db/migrate.js";
import { workProductService } from "./work-product-service.js";

function seedIssue() {
  const db = getSqlite();
  const now = Math.floor(Date.now() / 1000);
  const companyId = randomUUID();
  const issueId = randomUUID();

  db.prepare(
    `INSERT INTO companies (id, name, issue_prefix, issue_counter, monthly_budget, current_month_spend, created_at, updated_at)
     VALUES (?, ?, ?, 0, 0, 0, ?, ?)`,
  ).run(companyId, "Work Product Co", "WPD", now, now);

  db.prepare(
    `INSERT INTO issues (id, company_id, title, description, status, priority, issue_number, identifier, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'todo', 'medium', 1, 'WPD-1', ?, ?)`,
  ).run(issueId, companyId, "Track work products", "test issue", now, now);

  return { companyId, issueId };
}

describe("workProductService", () => {
  afterEach(() => {
    closeDatabase();
  });

  it("promotes primary work product transactionally", async () => {
    initDatabase({ path: ":memory:" });
    await migrateDatabase(getSqlite());

    const seeded = seedIssue();

    const first = workProductService.create(
      { id: seeded.issueId, companyId: seeded.companyId, projectId: null },
      {
        title: "Preview URL",
        type: "preview_url",
        provider: "vercel",
        url: "https://preview.example.com",
        isPrimary: true,
      },
    );
    expect(first).toBeTruthy();
    expect(first?.is_primary).toBe(1);

    const second = workProductService.create(
      { id: seeded.issueId, companyId: seeded.companyId, projectId: null },
      {
        title: "Pull request",
        type: "pull_request",
        provider: "github",
        url: "https://github.com/org/repo/pull/42",
        isPrimary: true,
      },
    );
    expect(second).toBeTruthy();

    const afterSecond = getSqlite()
      .prepare("SELECT id, is_primary FROM work_products WHERE issue_id = ? ORDER BY created_at ASC")
      .all(seeded.issueId) as Array<{ id: string; is_primary: number }>;
    expect(afterSecond.length).toBe(2);
    expect(afterSecond.filter((row) => row.is_primary === 1).map((row) => row.id)).toEqual([second!.id]);

    const promotedFirst = workProductService.update(String(first!.id), { isPrimary: true });
    expect(promotedFirst).toBeTruthy();

    const afterPromotion = getSqlite()
      .prepare("SELECT id, is_primary FROM work_products WHERE issue_id = ? ORDER BY created_at ASC")
      .all(seeded.issueId) as Array<{ id: string; is_primary: number }>;
    expect(afterPromotion.filter((row) => row.is_primary === 1).map((row) => row.id)).toEqual([first!.id]);
  });

  it("re-promotes another work product when deleting the primary", async () => {
    initDatabase({ path: ":memory:" });
    await migrateDatabase(getSqlite());
    const seeded = seedIssue();

    const first = workProductService.create(
      { id: seeded.issueId, companyId: seeded.companyId, projectId: null },
      {
        title: "Document",
        type: "document",
        provider: "paperclip",
        isPrimary: true,
      },
    );
    const second = workProductService.create(
      { id: seeded.issueId, companyId: seeded.companyId, projectId: null },
      {
        title: "Artifact",
        type: "artifact",
        provider: "s3",
        isPrimary: false,
      },
    );
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();

    workProductService.remove(String(first!.id));
    const rows = getSqlite()
      .prepare("SELECT id, is_primary FROM work_products WHERE issue_id = ?")
      .all(seeded.issueId) as Array<{ id: string; is_primary: number }>;
    expect(rows.length).toBe(1);
    expect(rows[0]?.id).toBe(second!.id);
    expect(rows[0]?.is_primary).toBe(1);
  });
});

