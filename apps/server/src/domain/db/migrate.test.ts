import { afterEach, describe, expect, it } from "vitest";
import { closeDatabase, initDatabase } from "./client.js";
import {
  assertDatabaseSchemaCompatibility,
  databaseSchemaCompatibility,
  migrateDatabase,
} from "./migrate.js";

describe("database schema compatibility", () => {
  afterEach(() => {
    closeDatabase();
  });

  it("is compatible after migrations apply", async () => {
    const db = initDatabase({ path: ":memory:" });
    await migrateDatabase(db);
    const compatibility = databaseSchemaCompatibility(db);
    expect(compatibility.compatible).toBe(true);
    expect(compatibility.missingTables).toEqual([]);
    expect(() => assertDatabaseSchemaCompatibility(db)).not.toThrow();
  });

  it("repairs earlier compatibility views and preserves the backing rows", async () => {
    const db = initDatabase({ path: ":memory:" });
    // Earlier versions created the view without its backing table.
    db.exec("CREATE VIEW instance_user_roles AS SELECT id, user_id, role, created_at, updated_at FROM instance_user_role_grants");
    await migrateDatabase(db);
    db.exec(`
      DROP VIEW issue_comments;
      CREATE VIEW issue_comments AS SELECT author_agent_id, author_user_id FROM comments;
      DROP VIEW plugin_config;
      CREATE VIEW plugin_config AS SELECT config_json, last_error FROM plugin_configs;
      INSERT INTO companies (id, name, issue_prefix) VALUES ('c', 'Demo', 'D');
      INSERT INTO issues (id, company_id, issue_number, identifier, title) VALUES ('i', 'c', 1, 'D-1', 'Example');
      INSERT INTO comments (id, company_id, issue_id, author_type, author_id, body)
        VALUES ('1', 'c', 'i', 'agent', 'a', 'First'), ('2', 'c', 'i', 'board', 'b', 'Second');
      INSERT INTO plugins (id, global_id, display_name) VALUES ('p', 'demo', 'Demo');
      INSERT INTO plugin_configs (id, plugin_id, key, value)
        VALUES ('3', 'p', 'default', '{"color":"blue"}'), ('4', 'p', 'extra', '{}');
    `);
    db.exec("INSERT INTO users (id, email) VALUES ('example', 'example@example.invalid')");
    db.exec("INSERT INTO instance_user_role_grants (id, user_id, role) VALUES ('sample', 'example', 'reader')");
    await migrateDatabase(db);
    await migrateDatabase(db);
    expect(db.prepare("SELECT author_agent_id, author_user_id FROM issue_comments ORDER BY id").all()).toEqual([
      { author_agent_id: "a", author_user_id: null },
      { author_agent_id: null, author_user_id: "b" },
    ]);
    expect(db.prepare("SELECT id, config_json, last_error FROM plugin_config").all()).toEqual([
      { id: "3", config_json: '{"color":"blue"}', last_error: null },
    ]);
    const views = db.prepare("SELECT name FROM sqlite_master WHERE type = 'view'").all() as { name: string }[];
    for (const { name } of views) {
      // SQLite defers validation until a view is read or a table is renamed.
      expect(() => db.prepare(`SELECT * FROM "${name}" LIMIT 0`).all(), name).not.toThrow();
    }
    expect(db.prepare("SELECT user_id, role FROM instance_user_roles").all()).toEqual([
      { user_id: "example", role: "reader" },
    ]);
  });

  it("supports split author columns and JSON configuration on older databases", async () => {
    const db = initDatabase({ path: ":memory:" });
    db.exec(`
      CREATE TABLE comments (id, company_id, issue_id, author_agent_id, author_user_id, body, created_at, updated_at);
      CREATE TABLE plugin_configs (id, plugin_id, config_json, last_error, created_at, updated_at);
      INSERT INTO comments (author_user_id, body) VALUES ('tester', 'hello');
      INSERT INTO plugin_configs (config_json, last_error) VALUES ('{}', 'example');
    `);
    await migrateDatabase(db);
    expect(db.prepare("SELECT author_user_id FROM issue_comments").get()).toEqual({ author_user_id: "tester" });
    expect(db.prepare("SELECT last_error FROM plugin_config").get()).toEqual({ last_error: "example" });
  });

  it("reports missing tables when migrations are not applied", () => {
    const db = initDatabase({ path: ":memory:" });
    const compatibility = databaseSchemaCompatibility(db);
    expect(compatibility.compatible).toBe(false);
    expect(compatibility.missingTables.length).toBeGreaterThan(0);
    expect(() => assertDatabaseSchemaCompatibility(db)).toThrow(
      "Database schema is missing required tables",
    );
  });
});
