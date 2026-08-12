import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { migrateDatabase } from "../src/db/migrations.js";
import {
  createTemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

const expectedCurrentColumns = {
  workouts: [
    "id",
    "performed_at",
    "workout_type",
    "duration_minutes",
    "basketball_minutes",
    "exercises",
    "energy_before",
    "energy_after",
    "soreness_notes",
    "pain_notes",
    "summary",
    "raw_transcript",
    "source",
    "created_at",
  ],
  projects: [
    "id",
    "name",
    "objective",
    "status",
    "current_milestone",
    "next_action",
    "raw_transcript",
    "operation_id",
    "source",
    "created_at",
    "updated_at",
  ],
  tool_runs: [
    "id",
    "tool_name",
    "access",
    "approval_required",
    "source",
    "status",
    "input_json",
    "output_json",
    "error_message",
    "duration_ms",
    "started_at",
    "completed_at",
  ],
} as const;

function getTableNames(database: DatabaseSync) {
  return database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    )
    .all()
    .map((row) => (row as { name: string }).name);
}

function assertDatabaseHealthy(database: DatabaseSync) {
  const integrity = database
    .prepare("PRAGMA integrity_check")
    .all() as Array<{ integrity_check: string }>;

  assert.deepEqual(
    integrity.map((row) => row.integrity_check),
    ["ok"],
  );
  assert.deepEqual(
    database.prepare("PRAGMA foreign_key_check").all(),
    [],
  );
}

function getSchemaSignature(database: DatabaseSync) {
  return database.prepare(`
    SELECT type, name, tbl_name, sql
    FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%'
    ORDER BY type, name
  `).all();
}

function executeGeneratedMigration(
  sql: string,
  execute: (statement: string) => void,
) {
  for (const statement of sql.split("--> statement-breakpoint")) {
    const trimmed = statement.trim();

    if (trimmed) {
      execute(trimmed);
    }
  }
}

test("the baseline migration creates a fresh complete schema", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    temporary.inspect((database) => {
      const tables = getTableNames(database);

      for (const table of [
        "workouts",
        "projects",
        "tool_runs",
        "analysis_runs",
        "analysis_sources",
        "exercise_catalog",
        "exercise_aliases",
        "workout_sessions",
        "workout_session_exercises",
        "workout_sets",
        "__drizzle_migrations",
      ]) {
        assert.ok(tables.includes(table), `${table} must exist`);
      }

      const runIndexes = database
        .prepare("PRAGMA index_list('analysis_runs')")
        .all() as Array<{
          name: string;
          unique: number;
        }>;
      const sourceIndexes = database
        .prepare("PRAGMA index_list('analysis_sources')")
        .all() as Array<{
          name: string;
          unique: number;
        }>;

      assert.ok(
        runIndexes.some(
          (index) => index.name === "analysis_runs_created_at_idx",
        ),
      );
      assert.ok(
        runIndexes.some(
          (index) => index.name === "analysis_runs_status_idx",
        ),
      );
      assert.ok(
        runIndexes.some((index) => {
          if (index.unique !== 1) {
            return false;
          }

          const columns = database
            .prepare(`PRAGMA index_info('${index.name}')`)
            .all()
            .map((row) => (row as { name: string }).name);

          return columns.length === 1 &&
            columns[0] === "operation_id";
        }),
      );
      assert.ok(
        sourceIndexes.some(
          (index) =>
            index.name === "analysis_sources_run_url_unique" &&
            index.unique === 1,
        ),
      );

      const foreignKeys = database
        .prepare("PRAGMA foreign_key_list('analysis_sources')")
        .all() as Array<{
          from: string;
          table: string;
          to: string;
        }>;

      assert.ok(
        foreignKeys.some(
          (foreignKey) =>
            foreignKey.from === "analysis_run_id" &&
            foreignKey.table === "analysis_runs" &&
            foreignKey.to === "id",
        ),
      );

      const expectedFitnessForeignKeys = [
        ["exercise_aliases", "exercise_id", "exercise_catalog", "id"],
        ["workout_sessions", "legacy_workout_id", "workouts", "id"],
        [
          "workout_session_exercises",
          "workout_session_id",
          "workout_sessions",
          "id",
        ],
        [
          "workout_session_exercises",
          "exercise_id",
          "exercise_catalog",
          "id",
        ],
        [
          "workout_sets",
          "workout_exercise_id",
          "workout_session_exercises",
          "id",
        ],
      ] as const;

      for (const [table, from, parent, to] of
        expectedFitnessForeignKeys) {
        const keys = database
          .prepare(`PRAGMA foreign_key_list('${table}')`)
          .all() as Array<{
            from: string;
            table: string;
            to: string;
          }>;

        assert.ok(
          keys.some((key) =>
            key.from === from &&
            key.table === parent &&
            key.to === to),
          `${table}.${from} must reference ${parent}.${to}`,
        );
      }

      assertDatabaseHealthy(database);
    });
  } finally {
    temporary.close();
  }
});

test("the baseline migration preserves the current MVP schema and rows", () => {
  const temporary = createTemporaryAnalysisDatabase({
    currentSchema: true,
  });

  try {
    temporary.inspect((database) => {
      const tables = getTableNames(database);

      assert.ok(tables.includes("analysis_runs"));
      assert.ok(tables.includes("analysis_sources"));
      assert.ok(tables.includes("exercise_catalog"));
      assert.ok(tables.includes("exercise_aliases"));
      assert.ok(tables.includes("workout_sessions"));
      assert.ok(tables.includes("workout_session_exercises"));
      assert.ok(tables.includes("workout_sets"));

      for (const [table, expectedColumns] of Object.entries(
        expectedCurrentColumns,
      )) {
        const columns = database
          .prepare(`PRAGMA table_info('${table}')`)
          .all()
          .map((row) => (row as { name: string }).name);

        assert.deepEqual(columns, expectedColumns);

        const count = database
          .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
          .get() as { count: number };

        assert.equal(count.count, 1);
      }

      const fixtureIds = [
        ["workouts", "fixture-workout-001"],
        ["projects", "fixture-project-001"],
        ["tool_runs", "fixture-tool-run-001"],
      ] as const;

      for (const [table, id] of fixtureIds) {
        const row = database
          .prepare(`SELECT id FROM ${table} WHERE id = ?`)
          .get(id) as { id: string } | undefined;

        assert.equal(row?.id, id);
      }

      for (const table of [
        "exercise_catalog",
        "exercise_aliases",
        "workout_sessions",
        "workout_session_exercises",
        "workout_sets",
      ]) {
        const count = database
          .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
          .get() as { count: number };

        assert.equal(
          count.count,
          0,
          `${table} must not fabricate normalized legacy data`,
        );
      }

      assertDatabaseHealthy(database);
    });
  } finally {
    temporary.close();
  }
});

test("the Phase 2 migration preserves a populated Phase 1 database", () => {
  const temporary = createTemporaryAnalysisDatabase({
    currentSchema: true,
    migrate: false,
  });
  const phase1Sql = readFileSync(
    new URL(
      "../drizzle/20260808031638_damp_molly_hayes/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );

  try {
    executeGeneratedMigration(
      phase1Sql,
      (statement) => temporary.database.$client.exec(statement),
    );
    temporary.database.$client.exec(`
      INSERT INTO analysis_runs (
        id, operation_id, request, analysis_type, domains_json,
        web_mode, status, used_web, started_at, created_at, updated_at
      ) VALUES (
        'fixture-analysis-001', 'fixture-analysis-operation-001',
        'Deterministic populated Phase 1 fixture.', 'analysis',
        '["workouts"]', 'off', 'succeeded', 0,
        1786017600000, 1786017600000, 1786017600000
      );

      INSERT INTO analysis_sources (
        id, analysis_run_id, title, url, domain, created_at
      ) VALUES (
        'fixture-analysis-source-001', 'fixture-analysis-001',
        'Deterministic fixture source', 'https://example.com/fixture',
        'example.com', 1786017600000
      );
    `);

    const existingTableCounts = Object.fromEntries(
      [
        "workouts",
        "projects",
        "tool_runs",
        "analysis_runs",
        "analysis_sources",
      ].map((table) => [
        table,
        (temporary.database.$client.prepare(
          `SELECT COUNT(*) AS count FROM ${table}`,
        ).get() as { count: number }).count,
      ]),
    );

    migrateDatabase(temporary.database);
    const firstSchema = getSchemaSignature(
      temporary.database.$client,
    );
    const firstMigrationCount = temporary.database.$client
      .prepare(
        "SELECT COUNT(*) AS count FROM __drizzle_migrations",
      )
      .get() as { count: number };

    migrateDatabase(temporary.database);
    const secondSchema = getSchemaSignature(
      temporary.database.$client,
    );
    const secondMigrationCount = temporary.database.$client
      .prepare(
        "SELECT COUNT(*) AS count FROM __drizzle_migrations",
      )
      .get() as { count: number };

    assert.deepEqual(secondSchema, firstSchema);
    assert.equal(firstMigrationCount.count, 2);
    assert.equal(secondMigrationCount.count, 2);

    temporary.inspect((database) => {
      for (const [table, expectedCount] of [
        ["workouts", 1],
        ["projects", 1],
        ["tool_runs", 1],
        ["analysis_runs", 1],
        ["analysis_sources", 1],
        ["exercise_catalog", 0],
        ["exercise_aliases", 0],
        ["workout_sessions", 0],
        ["workout_session_exercises", 0],
        ["workout_sets", 0],
      ] as const) {
        const count = database
          .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
          .get() as { count: number };

        assert.equal(count.count, expectedCount, table);

        if (table in existingTableCounts) {
          assert.equal(
            count.count,
            existingTableCounts[table],
            `${table} pre-existing count must not change`,
          );
        }
      }

      assertDatabaseHealthy(database);
    });
  } finally {
    temporary.close();
  }
});
