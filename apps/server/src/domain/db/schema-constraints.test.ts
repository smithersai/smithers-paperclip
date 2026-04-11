import { afterEach, describe, expect, it } from "vitest";
import { closeDatabase, initDatabase } from "./client.js";
import { migrateDatabase } from "./migrate.js";

function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

describe("database constraints and indexes", () => {
  afterEach(() => {
    closeDatabase();
  });

  it("enforces critical unique constraints for company-scoped labels", async () => {
    const db = initDatabase({ path: ":memory:" });
    await migrateDatabase(db);
    const now = nowEpoch();

    db.prepare(
      "INSERT INTO companies (id, name, issue_prefix, issue_counter, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run("co-1", "Acme", "ACM", 0, now, now);
    db.prepare(
      "INSERT INTO companies (id, name, issue_prefix, issue_counter, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run("co-2", "Beta", "BET", 0, now, now);

    db.prepare(
      "INSERT INTO labels (id, company_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run("label-1", "co-1", "backend", "#111111", now);

    expect(() => {
      db.prepare(
        "INSERT INTO labels (id, company_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run("label-2", "co-1", "backend", "#222222", now);
    }).toThrow(/UNIQUE/i);

    expect(() => {
      db.prepare(
        "INSERT INTO labels (id, company_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run("label-3", "co-2", "backend", "#333333", now);
    }).not.toThrow();
  });

  it("enforces foreign keys for sessions", async () => {
    const db = initDatabase({ path: ":memory:" });
    await migrateDatabase(db);

    expect(() => {
      db.prepare(
        "INSERT INTO sessions (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run("sess-missing", "user-missing", "tok-missing", nowEpoch() + 3600, nowEpoch());
    }).toThrow(/FOREIGN KEY/i);

    const now = nowEpoch();
    db.prepare(
      "INSERT INTO users (id, email, name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run("user-1", "u1@example.com", "U1", "pw-hash", now, now);

    expect(() => {
      db.prepare(
        "INSERT INTO sessions (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run("sess-1", "user-1", "tok-1", now + 3600, now);
    }).not.toThrow();
  });

  it("allows terminated agent shortname reuse while blocking active collisions", async () => {
    const db = initDatabase({ path: ":memory:" });
    await migrateDatabase(db);
    const now = nowEpoch();

    db.prepare(
      "INSERT INTO companies (id, name, issue_prefix, issue_counter, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run("co-1", "Acme", "ACM", 0, now, now);

    const insertAgent = db.prepare(
      `INSERT INTO agents (
        id, company_id, name, url_key, role, status, runtime_type, runtime_config, permissions, metadata, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'engineer', ?, 'test_mock', '{}', '{}', '{}', ?, ?)`,
    );

    expect(() => {
      insertAgent.run("agent-terminated", "co-1", "QA Old", "qa", "terminated", now, now);
      insertAgent.run("agent-active", "co-1", "QA New", "qa", "active", now, now);
    }).not.toThrow();

    expect(() => {
      insertAgent.run("agent-paused", "co-1", "QA Pause", "qa", "paused", now, now);
    }).toThrow(/UNIQUE/i);
  });

  it("creates indexes for issue filters, run lists, costs, budgets, and activity feeds", async () => {
    const db = initDatabase({ path: ":memory:" });
    await migrateDatabase(db);

    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all() as { name: string }[];
    const indexNames = new Set(rows.map((row) => row.name));

    const requiredIndexes = [
      "idx_issues_company",
      "idx_issues_status",
      "idx_heartbeat_runs_company",
      "idx_cost_events_occurred",
      "idx_budget_incidents_active_policy",
      "idx_budget_policies_scope",
      "idx_activity_events_created",
    ];

    for (const indexName of requiredIndexes) {
      expect(indexNames.has(indexName), `Missing required index: ${indexName}`).toBe(true);
    }
  });

  it("enforces one active budget incident per company and policy", async () => {
    const db = initDatabase({ path: ":memory:" });
    await migrateDatabase(db);
    const now = nowEpoch();

    db.prepare(
      "INSERT INTO companies (id, name, issue_prefix, issue_counter, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run("co-1", "Acme", "ACM", 0, now, now);
    db.prepare(
      `INSERT INTO budget_policies (
         id, company_id, scope, scope_id, metric, window, amount, warning_pct, hard_stop, notifications, active, created_at, updated_at
       ) VALUES (?, ?, 'company', NULL, 'billed_cents', 'calendar_month_utc', ?, 80, 1, 1, 1, ?, ?)`,
    ).run("policy-1", "co-1", 100, now, now);

    db.prepare(
      `INSERT INTO budget_incidents (
         id, company_id, budget_policy_id, observed_amount, threshold, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
    ).run("incident-active-1", "co-1", "policy-1", 150, 100, now, now);

    expect(() => {
      db.prepare(
        `INSERT INTO budget_incidents (
           id, company_id, budget_policy_id, observed_amount, threshold, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
      ).run("incident-active-2", "co-1", "policy-1", 160, 100, now, now);
    }).toThrow(/UNIQUE/i);

    expect(() => {
      db.prepare(
        `INSERT INTO budget_incidents (
           id, company_id, budget_policy_id, observed_amount, threshold, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'resolved_resumed', ?, ?)`,
      ).run("incident-resolved-1", "co-1", "policy-1", 160, 100, now, now);
    }).not.toThrow();
  });
});
