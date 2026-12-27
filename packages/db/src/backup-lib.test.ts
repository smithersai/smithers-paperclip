import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { createBufferedTextFileWriter, runDatabaseBackup, runDatabaseRestore } from "./backup-lib.js";
import { applyPendingMigrations, ensurePostgresDatabase, inspectMigrations } from "./client.js";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./test-embedded-postgres.js";

const cleanups: Array<() => Promise<void> | void> = [];
const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function createTempDatabase(): Promise<string> {
  const db = await startEmbeddedPostgresTestDatabase("paperclip-db-backup-");
  cleanups.push(db.cleanup);
  return db.connectionString;
}

async function createSiblingDatabase(connectionString: string, databaseName: string): Promise<string> {
  const adminUrl = new URL(connectionString);
  adminUrl.pathname = "/postgres";
  await ensurePostgresDatabase(adminUrl.toString(), databaseName);
  const targetUrl = new URL(connectionString);
  targetUrl.pathname = `/${databaseName}`;
  return targetUrl.toString();
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    await cleanup?.();
  }
});

if (!embeddedPostgresSupport.supported) {
  console.warn(
    `Skipping embedded Postgres backup tests on this host: ${embeddedPostgresSupport.reason ?? "unsupported environment"}`,
  );
}

describe("createBufferedTextFileWriter", () => {
  it("preserves line boundaries across buffered flushes", async () => {
    const tempDir = createTempDir("paperclip-buffered-writer-");
    const outputPath = path.join(tempDir, "backup.sql");
    const writer = createBufferedTextFileWriter(outputPath, 16);
    const lines = [
      "-- header",
      "BEGIN;",
      "",
      "INSERT INTO test VALUES (1);",
      "-- footer",
    ];

    for (const line of lines) {
      writer.emit(line);
    }

    await writer.close();

    expect(fs.readFileSync(outputPath, "utf8")).toBe(lines.join("\n"));
  });

  it("aborts and removes the file while a write is waiting to drain", async () => {
    const tempDir = createTempDir("paperclip-buffered-writer-abort-");
    const outputPath = path.join(tempDir, "backup.sql");
    const writer = createBufferedTextFileWriter(outputPath, 16);

    writer.emit("x".repeat(1024 * 1024));
    await Promise.resolve();
    await writer.abort();

    expect(fs.existsSync(outputPath)).toBe(false);
  }, 5_000);
});

describeEmbeddedPostgres("runDatabaseBackup", () => {
  it(
    "backs up and restores large table payloads without materializing one giant string",
    async () => {
      const sourceConnectionString = await createTempDatabase();
      const restoreConnectionString = await createSiblingDatabase(
        sourceConnectionString,
        "paperclip_restore_target",
      );
      const backupDir = createTempDir("paperclip-db-backup-output-");
      const sourceSql = postgres(sourceConnectionString, { max: 1, onnotice: () => {} });
      const restoreSql = postgres(restoreConnectionString, { max: 1, onnotice: () => {} });

      try {
        await sourceSql.unsafe(`
          CREATE TYPE "public"."backup_test_state" AS ENUM ('pending', 'done');
        `);
        await sourceSql.unsafe(`
          CREATE TABLE "public"."backup_test_records" (
            "id" serial PRIMARY KEY,
            "title" text NOT NULL,
            "payload" text NOT NULL,
            "state" "public"."backup_test_state" NOT NULL,
            "metadata" jsonb,
            "created_at" timestamptz NOT NULL DEFAULT now()
          );
        `);

        const payload = "x".repeat(8192);
        for (let index = 0; index < 160; index += 1) {
          const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, index));
          await sourceSql`
            INSERT INTO "public"."backup_test_records" (
              "title",
              "payload",
              "state",
              "metadata",
              "created_at"
            )
            VALUES (
              ${`row-${index}`},
              ${payload},
              ${index % 2 === 0 ? "pending" : "done"}::"public"."backup_test_state",
              ${sourceSql.json({ index, even: index % 2 === 0 })},
              ${createdAt}
            )
          `;
        }

        const result = await runDatabaseBackup({
          connectionString: sourceConnectionString,
          backupDir,
          retention: { dailyDays: 7, weeklyWeeks: 4, monthlyMonths: 1 },
          filenamePrefix: "paperclip-test",
        });

        expect(result.backupFile).toMatch(/paperclip-test-.*\.sql\.gz$/);
        expect(result.sizeBytes).toBeGreaterThan(0);
        expect(fs.existsSync(result.backupFile)).toBe(true);

        await runDatabaseRestore({
          connectionString: restoreConnectionString,
          backupFile: result.backupFile,
        });

        const counts = await restoreSql.unsafe<{ count: number }[]>(`
          SELECT count(*)::int AS count
          FROM "public"."backup_test_records"
        `);
        expect(counts[0]?.count).toBe(160);

        const sampleRows = await restoreSql.unsafe<{
          title: string;
          payload: string;
          state: string;
          metadata: { index: number; even: boolean };
        }[]>(`
          SELECT "title", "payload", "state"::text AS "state", "metadata"
          FROM "public"."backup_test_records"
          WHERE "title" IN ('row-0', 'row-159')
          ORDER BY "title"
        `);
        expect(sampleRows).toEqual([
          {
            title: "row-0",
            payload,
            state: "pending",
            metadata: { index: 0, even: true },
          },
          {
            title: "row-159",
            payload,
            state: "done",
            metadata: { index: 159, even: false },
          },
        ]);
      } finally {
        await sourceSql.end();
        await restoreSql.end();
      }
    },
    60_000,
  );

  it(
    "round-trips text, jsonb, array and timestamp values exactly",
    async () => {
      const sourceConnectionString = await createTempDatabase();
      const restoreConnectionString = await createSiblingDatabase(sourceConnectionString, "paperclip_restore_values");
      const sourceSql = postgres(sourceConnectionString, { max: 1, onnotice: () => {} });
      const restoreSql = postgres(restoreConnectionString, { max: 1, onnotice: () => {} });
      const bodies = [
        "a\r\nb", "a\rb", "a\u2028b", "x^@y", "ends in $paperclip",
        "it's \\quoted\\\n-- paperclip statement breakpoint 69f6f3f1-42fd-46a6-bf17-d1d85f8f3900\nend",
      ];
      const docs = ['"hello"', "true", "7", "null", '{"a": [1]}', null];
      const selectValues = `
        SELECT "id", "body", "doc"::text AS "doc", "tags"::text AS "tags", "at"::text AS "at"
        FROM "public"."backup_test_values"
        ORDER BY "id"
      `;

      try {
        await sourceSql.unsafe(`
          CREATE TABLE "public"."backup_test_values" (
            "id" integer PRIMARY KEY,
            "body" text,
            "doc" jsonb,
            "tags" text[],
            "at" timestamptz
          );
        `);
        for (const [index, body] of bodies.entries()) {
          await sourceSql`
            INSERT INTO "public"."backup_test_values" ("id", "body", "doc", "tags", "at")
            VALUES (
              ${index},
              ${body},
              ${docs[index]!}::text::jsonb,
              ARRAY['a,b', 'c"d', NULL, ''],
              '2026-01-02 03:04:05.123456+00'
            )
          `;
        }

        const result = await runDatabaseBackup({
          connectionString: sourceConnectionString,
          backupDir: createTempDir("paperclip-db-backup-values-"),
          retention: { dailyDays: 7, weeklyWeeks: 4, monthlyMonths: 1 },
        });
        await runDatabaseRestore({
          connectionString: restoreConnectionString,
          backupFile: result.backupFile,
        });

        const expected = await sourceSql.unsafe(selectValues);
        const restored = await restoreSql.unsafe(selectValues);
        expect(expected).toHaveLength(bodies.length);
        expect([...restored]).toEqual([...expected]);
      } finally {
        await sourceSql.end();
        await restoreSql.end();
      }
    },
    60_000,
  );

  it(
    "reads every table from one consistent snapshot",
    async () => {
      const sourceConnectionString = await createTempDatabase();
      const restoreConnectionString = await createSiblingDatabase(sourceConnectionString, "paperclip_restore_snapshot");
      const sourceSql = postgres(sourceConnectionString, { max: 1, onnotice: () => {} });
      const restoreSql = postgres(restoreConnectionString, { max: 1, onnotice: () => {} });

      try {
        await sourceSql.unsafe(`
          CREATE TABLE "public"."zz_snapshot_a" ("id" integer);
          CREATE TABLE "public"."zz_snapshot_b" ("a_id" integer);
          INSERT INTO "public"."zz_snapshot_a" VALUES (1);
          INSERT INTO "public"."zz_snapshot_b" VALUES (1);
        `);

        // Hold the backup at table b, after it has read table a, then commit a related pair.
        const { backup } = await sourceSql.begin(async (tx) => {
          await tx.unsafe(`LOCK TABLE "public"."zz_snapshot_b" IN ACCESS EXCLUSIVE MODE`);
          const backup = runDatabaseBackup({
            connectionString: sourceConnectionString,
            backupDir: createTempDir("paperclip-db-backup-snapshot-"),
            retention: { dailyDays: 7, weeklyWeeks: 4, monthlyMonths: 1 },
          });
          await vi.waitFor(async () => {
            const waiting = await tx.unsafe(`
              SELECT 1 FROM pg_locks
              WHERE NOT granted AND relation = '"public"."zz_snapshot_b"'::regclass
            `);
            expect(waiting).toHaveLength(1);
          }, { timeout: 20_000, interval: 50 });
          await tx.unsafe(`INSERT INTO "public"."zz_snapshot_a" VALUES (2)`);
          await tx.unsafe(`INSERT INTO "public"."zz_snapshot_b" VALUES (2)`);
          return { backup };
        });
        const result = await backup;
        await runDatabaseRestore({
          connectionString: restoreConnectionString,
          backupFile: result.backupFile,
        });

        const orphans = await restoreSql.unsafe(`
          SELECT b."a_id"
          FROM "public"."zz_snapshot_b" b
          LEFT JOIN "public"."zz_snapshot_a" a ON a."id" = b."a_id"
          WHERE a."id" IS NULL
        `);
        expect(orphans).toHaveLength(0);
        const restored = await restoreSql`SELECT a_id FROM public.zz_snapshot_b ORDER BY a_id`;
        expect(restored.map((row) => row.a_id)).toEqual([1]);
      } finally {
        await sourceSql.end();
        await restoreSql.end();
      }
    },
    60_000,
  );

  it(
    "restores a journaled backup that can still be migrated",
    async () => {
      const sourceConnectionString = await createTempDatabase();
      const restoreConnectionString = await createSiblingDatabase(sourceConnectionString, "paperclip_restore_journal");
      const result = await runDatabaseBackup({
        connectionString: sourceConnectionString,
        backupDir: createTempDir("paperclip-db-backup-journal-"),
        retention: { dailyDays: 7, weeklyWeeks: 4, monthlyMonths: 1 },
        includeMigrationJournal: true,
      });
      await runDatabaseRestore({
        connectionString: restoreConnectionString,
        backupFile: result.backupFile,
      });

      await applyPendingMigrations(restoreConnectionString);
      expect((await inspectMigrations(restoreConnectionString)).status).toBe("upToDate");
    },
    60_000,
  );

  it(
    "restores statements incrementally when backup comments precede the first breakpoint",
    async () => {
      const restoreConnectionString = await createTempDatabase();
      const restoreSql = postgres(restoreConnectionString, { max: 1, onnotice: () => {} });
      const backupDir = createTempDir("paperclip-db-restore-manual-");
      const backupFile = path.join(backupDir, "manual.sql");

      try {
        await fs.promises.writeFile(
          backupFile,
          [
            "-- Paperclip database backup",
            "-- Created: 2026-04-06T00:00:00.000Z",
            "",
            "BEGIN;",
            "-- paperclip statement breakpoint 69f6f3f1-42fd-46a6-bf17-d1d85f8f3900",
            "CREATE TABLE public.restore_stream_test (id integer primary key, payload text not null);",
            "-- paperclip statement breakpoint 69f6f3f1-42fd-46a6-bf17-d1d85f8f3900",
            "INSERT INTO public.restore_stream_test (id, payload)",
            "VALUES (1, $paperclip$hello\r\nworld\r!$paperclip$);",
            "-- paperclip statement breakpoint 69f6f3f1-42fd-46a6-bf17-d1d85f8f3900",
            "COMMIT;",
            "-- paperclip statement breakpoint 69f6f3f1-42fd-46a6-bf17-d1d85f8f3900",
          ].join("\n"),
          "utf8",
        );

        await runDatabaseRestore({
          connectionString: restoreConnectionString,
          backupFile,
        });

        const rows = await restoreSql.unsafe<{ payload: string }[]>(`
          SELECT payload
          FROM public.restore_stream_test
        `);
        expect(rows).toEqual([{ payload: "hello\r\nworld\r!" }]);
      } finally {
        await restoreSql.end();
      }
    },
    20_000,
  );
});
