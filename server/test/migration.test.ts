import assert from "node:assert/strict";
import test from "node:test";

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

function getTableNames(database: {
  prepare: (sql: string) => {
    all: () => unknown[];
  };
}) {
  return database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    )
    .all()
    .map((row) => (row as { name: string }).name);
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
    });
  } finally {
    temporary.close();
  }
});
