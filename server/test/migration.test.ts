import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  migrateDatabase,
  migrationsFolder,
} from "../src/db/migrations.js";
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
        "workout_templates",
        "workout_template_exercises",
        "workout_template_operations",
        "workout_recovery_operations",
        "luna_text_runs",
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
          "workout_sessions",
          "source_template_id",
          "workout_templates",
          "id",
        ],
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
        [
          "workout_template_exercises",
          "template_id",
          "workout_templates",
          "id",
        ],
        [
          "workout_template_exercises",
          "exercise_id",
          "exercise_catalog",
          "id",
        ],
        [
          "workout_template_operations",
          "template_id",
          "workout_templates",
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

      const progressionPolicyColumn = database
        .prepare("PRAGMA table_info('workout_template_exercises')")
        .all()
        .find((row) =>
          (row as { name: string }).name === "progression_policy_json") as
        | { notnull: number }
        | undefined;

      assert.equal(progressionPolicyColumn?.notnull, 0);

      assertDatabaseHealthy(database);
    });
  } finally {
    temporary.close();
  }
});

test("the Luna text ledger enforces operation, status, and non-negative usage constraints", () => {
  const temporary = createTemporaryAnalysisDatabase();
  try {
    const insert = temporary.database.$client.prepare(`
      INSERT INTO luna_text_runs (
        id, operation_id, status, model, model_request_count,
        input_tokens, output_tokens, total_tokens,
        started_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'fixture-luna', ?, 0, 0, 0, 1786906800000,
                1786906800000, 1786906800000)
    `);
    insert.run("fixture-luna-run", "fixture-luna-operation", "running", 0);
    assert.throws(() => insert.run(
      "fixture-luna-duplicate",
      "fixture-luna-operation",
      "running",
      0,
    ));
    assert.throws(() => insert.run(
      "fixture-luna-invalid-status",
      "fixture-luna-invalid-status-operation",
      "invalid",
      0,
    ));
    assert.throws(() => insert.run(
      "fixture-luna-negative",
      "fixture-luna-negative-operation",
      "failed",
      -1,
    ));
    assertDatabaseHealthy(temporary.database.$client);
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
      assert.ok(tables.includes("workout_templates"));
      assert.ok(tables.includes("workout_template_exercises"));
      assert.ok(tables.includes("workout_template_operations"));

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
        "workout_templates",
        "workout_template_exercises",
        "workout_template_operations",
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
    assert.equal(firstMigrationCount.count, 6);
    assert.equal(secondMigrationCount.count, 6);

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
        ["workout_templates", 0],
        ["workout_template_exercises", 0],
        ["workout_template_operations", 0],
        ["workout_recovery_operations", 0],
        ["luna_text_runs", 0],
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

test("the Child 4 migration preserves a populated Phase 2 database", () => {
  const temporary = createTemporaryAnalysisDatabase({
    currentSchema: true,
    migrate: false,
  });
  const partialMigrations = mkdtempSync(
    join(tmpdir(), "ericos-phase2-migrations-"),
  );

  try {
    for (const folder of [
      "20260808031638_damp_molly_hayes",
      "20260811225748_rainy_queen_noir",
    ]) {
      cpSync(
        join(migrationsFolder, folder),
        join(partialMigrations, folder),
        { recursive: true },
      );
    }

    migrateDatabase(temporary.database, partialMigrations);
    temporary.database.$client.exec(`
      INSERT INTO exercise_catalog (
        id, canonical_name, normalized_name, category,
        muscle_groups_json, equipment, created_at, updated_at
      ) VALUES (
        'fixture-phase2-exercise', 'Fixture Phase 2 Press',
        'fixture phase 2 press', 'strength', '[]', 'machine',
        1786881600000, 1786881600000
      );

      INSERT INTO workout_sessions (
        id, operation_id, performed_at, workout_type, session_name,
        status, source, created_at, updated_at
      ) VALUES (
        'fixture-phase2-session', 'fixture-phase2-session-operation',
        1786881600000, 'push', 'Fixture Phase 2', 'completed',
        'test', 1786881600000, 1786881600000
      );

      INSERT INTO workout_session_exercises (
        id, operation_id, workout_session_id, exercise_id,
        display_name, exercise_order, planned_target_json,
        created_at, updated_at
      ) VALUES (
        'fixture-phase2-session-exercise',
        'fixture-phase2-session-exercise-operation',
        'fixture-phase2-session', 'fixture-phase2-exercise',
        'Fixture Phase 2 Press', 1,
        '{"sets":3,"repsMin":8,"repsMax":10}',
        1786881600000, 1786881600000
      );

      INSERT INTO workout_sets (
        id, operation_id, workout_exercise_id, set_order,
        set_type, status, reps, weight, weight_unit,
        performed_at, created_at, updated_at
      ) VALUES (
        'fixture-phase2-set', 'fixture-phase2-set-operation',
        'fixture-phase2-session-exercise', 1, 'working',
        'completed', 9, 70, 'lb', 1786881600000,
        1786881600000, 1786881600000
      );
    `);
    const preservedCounts = Object.fromEntries(
      [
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
      ].map((table) => [
        table,
        (temporary.database.$client.prepare(
          `SELECT COUNT(*) AS count FROM ${table}`,
        ).get() as { count: number }).count,
      ]),
    );

    migrateDatabase(temporary.database);
    const firstSchema = getSchemaSignature(temporary.database.$client);
    migrateDatabase(temporary.database);
    const secondSchema = getSchemaSignature(temporary.database.$client);

    assert.deepEqual(secondSchema, firstSchema);
    assert.equal(
      (temporary.database.$client.prepare(
        "SELECT COUNT(*) AS count FROM __drizzle_migrations",
      ).get() as { count: number }).count,
      6,
    );

    for (const [table, expectedCount] of Object.entries(preservedCounts)) {
      const count = temporary.database.$client.prepare(
        `SELECT COUNT(*) AS count FROM ${table}`,
      ).get() as { count: number };

      assert.equal(count.count, expectedCount, table);
    }

    for (const table of [
      "workout_templates",
      "workout_template_exercises",
      "workout_template_operations",
    ]) {
      const count = temporary.database.$client.prepare(
        `SELECT COUNT(*) AS count FROM ${table}`,
      ).get() as { count: number };

      assert.equal(count.count, 0, table);
    }

    const sourceTemplateColumn = temporary.database.$client.prepare(
      "PRAGMA table_info('workout_sessions')",
    ).all().find((row) =>
      (row as { name: string }).name === "source_template_id") as
      | { notnull: number }
      | undefined;
    const existingSession = temporary.database.$client.prepare(`
      SELECT source_template_id AS sourceTemplateId
      FROM workout_sessions
      WHERE id = 'fixture-phase2-session'
    `).get() as { sourceTemplateId: string | null };
    const sessionIndexes = temporary.database.$client.prepare(
      "PRAGMA index_list('workout_sessions')",
    ).all() as Array<{ name: string }>;

    assert.equal(sourceTemplateColumn?.notnull, 0);
    assert.equal(existingSession.sourceTemplateId, null);
    assert.ok(sessionIndexes.some((index) =>
      index.name === "workout_sessions_source_template_id_idx"));

    assertDatabaseHealthy(temporary.database.$client);
  } finally {
    temporary.close();
    rmSync(partialMigrations, { recursive: true, force: true });
  }
});

test("the Child 5 migration preserves a populated Child 4 database", () => {
  const temporary = createTemporaryAnalysisDatabase({
    currentSchema: true,
    migrate: false,
  });
  const partialMigrations = mkdtempSync(
    join(tmpdir(), "ericos-child4-migrations-"),
  );
  const throughChild5Migrations = mkdtempSync(
    join(tmpdir(), "ericos-child5-migrations-"),
  );

  try {
    for (const folder of [
      "20260808031638_damp_molly_hayes",
      "20260811225748_rainy_queen_noir",
      "20260816182435_workout_templates",
    ]) {
      cpSync(
        join(migrationsFolder, folder),
        join(partialMigrations, folder),
        { recursive: true },
      );
    }
    for (const folder of [
      "20260808031638_damp_molly_hayes",
      "20260811225748_rainy_queen_noir",
      "20260816182435_workout_templates",
      "20260816191520_workout_progression_policy",
    ]) {
      cpSync(
        join(migrationsFolder, folder),
        join(throughChild5Migrations, folder),
        { recursive: true },
      );
    }

    migrateDatabase(temporary.database, partialMigrations);
    temporary.database.$client.exec(`
      INSERT INTO analysis_runs (
        id, operation_id, request, analysis_type, domains_json,
        web_mode, status, used_web, started_at, created_at, updated_at
      ) VALUES (
        'fixture-child4-analysis', 'fixture-child4-analysis-operation',
        'Deterministic Child 4 migration fixture.', 'analysis',
        '["workouts"]', 'off', 'succeeded', 0,
        1786903200000, 1786903200000, 1786903200000
      );

      INSERT INTO analysis_sources (
        id, analysis_run_id, title, url, domain, created_at
      ) VALUES (
        'fixture-child4-source', 'fixture-child4-analysis',
        'Deterministic Child 4 source', 'https://example.com/child4',
        'example.com', 1786903200000
      );

      INSERT INTO exercise_catalog (
        id, canonical_name, normalized_name, category,
        muscle_groups_json, equipment, created_at, updated_at
      ) VALUES (
        'fixture-child4-exercise', 'Fixture Child 4 Press',
        'fixture child 4 press', 'strength', '[]', 'machine',
        1786903200000, 1786903200000
      );

      INSERT INTO exercise_aliases (
        id, exercise_id, alias, normalized_alias, created_at
      ) VALUES (
        'fixture-child4-alias', 'fixture-child4-exercise',
        'Fixture Press Alias', 'fixture press alias', 1786903200000
      );

      INSERT INTO workout_templates (
        id, name, normalized_name, workout_type, status,
        created_at, updated_at
      ) VALUES (
        'fixture-child4-template', 'Fixture Push A', 'fixture push a',
        'push', 'active', 1786903200000, 1786903200000
      );

      INSERT INTO workout_template_exercises (
        id, template_id, exercise_id, exercise_order,
        planned_target_json, created_at, updated_at
      ) VALUES (
        'fixture-child4-template-exercise', 'fixture-child4-template',
        'fixture-child4-exercise', 1,
        '{"setType":"working","sets":3,"repsMin":8,"repsMax":10,"weight":70,"weightUnit":"lb"}',
        1786903200000, 1786903200000
      );

      INSERT INTO workout_template_operations (
        operation_id, operation_type, request_hash, template_id, created_at
      ) VALUES (
        'fixture-child4-template-operation', 'create_template',
        'fixture-child4-request-hash', 'fixture-child4-template',
        1786903200000
      );

      INSERT INTO workout_sessions (
        id, operation_id, source_template_id, performed_at,
        workout_type, session_name, status, source,
        completed_at, created_at, updated_at
      ) VALUES (
        'fixture-child4-session', 'fixture-child4-session-operation',
        'fixture-child4-template', 1786903200000, 'push',
        'Fixture Push A', 'completed', 'test', 1786903200000,
        1786903200000, 1786903200000
      );

      INSERT INTO workout_session_exercises (
        id, operation_id, workout_session_id, exercise_id,
        display_name, exercise_order, planned_target_json,
        created_at, updated_at
      ) VALUES (
        'fixture-child4-session-exercise',
        'fixture-child4-session-exercise-operation',
        'fixture-child4-session', 'fixture-child4-exercise',
        'Fixture Child 4 Press', 1,
        '{"setType":"working","sets":3,"repsMin":8,"repsMax":10,"weight":70,"weightUnit":"lb"}',
        1786903200000, 1786903200000
      );

      INSERT INTO workout_sets (
        id, operation_id, workout_exercise_id, set_order,
        set_type, status, reps, weight, weight_unit,
        performed_at, created_at, updated_at
      ) VALUES (
        'fixture-child4-set', 'fixture-child4-set-operation',
        'fixture-child4-session-exercise', 1, 'working',
        'completed', 10, 70, 'lb', 1786903200000,
        1786903200000, 1786903200000
      );
    `);
    const preservedTables = [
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
      "workout_templates",
      "workout_template_exercises",
      "workout_template_operations",
    ];
    const preservedCounts = Object.fromEntries(
      preservedTables.map((table) => [
        table,
        (temporary.database.$client.prepare(
          `SELECT COUNT(*) AS count FROM ${table}`,
        ).get() as { count: number }).count,
      ]),
    );
    const targetBefore = temporary.database.$client.prepare(`
      SELECT planned_target_json AS plannedTarget
      FROM workout_template_exercises
      WHERE id = 'fixture-child4-template-exercise'
    `).get() as { plannedTarget: string };

    migrateDatabase(temporary.database, throughChild5Migrations);
    const firstSchema = getSchemaSignature(temporary.database.$client);
    const firstHash = temporary.database.$client.prepare(`
      SELECT hash FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1
    `).get() as { hash: string };
    migrateDatabase(temporary.database, throughChild5Migrations);
    const secondSchema = getSchemaSignature(temporary.database.$client);

    assert.deepEqual(secondSchema, firstSchema);
    assert.equal(
      (temporary.database.$client.prepare(
        "SELECT COUNT(*) AS count FROM __drizzle_migrations",
      ).get() as { count: number }).count,
      4,
    );
    assert.ok(firstHash.hash.length > 0);

    for (const [table, expectedCount] of Object.entries(preservedCounts)) {
      const count = temporary.database.$client.prepare(
        `SELECT COUNT(*) AS count FROM ${table}`,
      ).get() as { count: number };

      assert.equal(count.count, expectedCount, table);
    }

    const policyColumn = temporary.database.$client.prepare(
      "PRAGMA table_info('workout_template_exercises')",
    ).all().find((row) =>
      (row as { name: string }).name === "progression_policy_json") as
      | { notnull: number }
      | undefined;
    const migratedExercise = temporary.database.$client.prepare(`
      SELECT planned_target_json AS plannedTarget,
             progression_policy_json AS progressionPolicy
      FROM workout_template_exercises
      WHERE id = 'fixture-child4-template-exercise'
    `).get() as {
      plannedTarget: string;
      progressionPolicy: string | null;
    };

    assert.equal(policyColumn?.notnull, 0);
    assert.equal(migratedExercise.progressionPolicy, null);
    assert.equal(migratedExercise.plannedTarget, targetBefore.plannedTarget);
    assertDatabaseHealthy(temporary.database.$client);
  } finally {
    temporary.close();
    rmSync(partialMigrations, { recursive: true, force: true });
    rmSync(throughChild5Migrations, { recursive: true, force: true });
  }
});

test("the Child 9 migration preserves a populated Child 8 database", () => {
  const temporary = createTemporaryAnalysisDatabase({
    currentSchema: true,
    migrate: false,
  });
  const throughChild5Migrations = mkdtempSync(
    join(tmpdir(), "ericos-populated-child5-migrations-"),
  );

  try {
    for (const folder of [
      "20260808031638_damp_molly_hayes",
      "20260811225748_rainy_queen_noir",
      "20260816182435_workout_templates",
      "20260816191520_workout_progression_policy",
      "20260816200203_workout_recovery_operations",
    ]) {
      cpSync(
        join(migrationsFolder, folder),
        join(throughChild5Migrations, folder),
        { recursive: true },
      );
    }

    migrateDatabase(temporary.database, throughChild5Migrations);
    temporary.database.$client.exec(`
      INSERT INTO analysis_runs (
        id, operation_id, request, analysis_type, domains_json,
        web_mode, status, used_web, started_at, created_at, updated_at
      ) VALUES (
        'fixture-child5-analysis', 'fixture-child5-analysis-operation',
        'Deterministic Child 5 migration fixture.', 'analysis',
        '["workouts"]', 'off', 'succeeded', 0,
        1786906800000, 1786906800000, 1786906800000
      );

      INSERT INTO analysis_sources (
        id, analysis_run_id, title, url, domain, created_at
      ) VALUES (
        'fixture-child5-source', 'fixture-child5-analysis',
        'Deterministic Child 5 source', 'https://example.com/child5',
        'example.com', 1786906800000
      );

      INSERT INTO exercise_catalog (
        id, canonical_name, normalized_name, category,
        muscle_groups_json, equipment, created_at, updated_at
      ) VALUES (
        'fixture-child5-exercise', 'Fixture Child 5 Press',
        'fixture child 5 press', 'strength', '[]', 'machine',
        1786906800000, 1786906800000
      );

      INSERT INTO exercise_aliases (
        id, exercise_id, alias, normalized_alias, created_at
      ) VALUES (
        'fixture-child5-alias', 'fixture-child5-exercise',
        'Child 5 Press Alias', 'child 5 press alias', 1786906800000
      );

      INSERT INTO workout_templates (
        id, name, normalized_name, workout_type, status,
        created_at, updated_at
      ) VALUES (
        'fixture-child5-template', 'Fixture Child 5 Push',
        'fixture child 5 push', 'push', 'active',
        1786906800000, 1786906800000
      );

      INSERT INTO workout_template_exercises (
        id, template_id, exercise_id, exercise_order,
        planned_target_json, progression_policy_json,
        created_at, updated_at
      ) VALUES (
        'fixture-child5-template-exercise', 'fixture-child5-template',
        'fixture-child5-exercise', 1,
        '{"setType":"working","sets":3,"repsMin":8,"repsMax":10,"weight":70,"weightUnit":"lb"}',
        '{"strategy":"double_progression","loadIncrement":5}',
        1786906800000, 1786906800000
      );

      INSERT INTO workout_template_operations (
        operation_id, operation_type, request_hash, template_id, created_at
      ) VALUES (
        'fixture-child5-template-operation', 'set_progression_policy',
        'fixture-child5-request-hash', 'fixture-child5-template',
        1786906800000
      );

      INSERT INTO workout_sessions (
        id, operation_id, source_template_id, performed_at,
        workout_type, session_name, status, readiness, energy_before,
        energy_after, soreness_level, pain_level, sleep_quality,
        soreness_notes, pain_notes, recovery_notes, source,
        completed_at, created_at, updated_at
      ) VALUES (
        'fixture-child5-session', 'fixture-child5-session-operation',
        'fixture-child5-template', 1786906800000, 'push',
        'Fixture Child 5 Push', 'completed', 7, 6, 8, 3, 1, 5,
        'Fixture soreness note', 'Fixture pain note',
        'Fixture recovery note', 'test', 1786906800000,
        1786906800000, 1786906800000
      );

      INSERT INTO workout_session_exercises (
        id, operation_id, workout_session_id, exercise_id,
        display_name, exercise_order, planned_target_json,
        created_at, updated_at
      ) VALUES (
        'fixture-child5-session-exercise',
        'fixture-child5-session-exercise-operation',
        'fixture-child5-session', 'fixture-child5-exercise',
        'Fixture Child 5 Press', 1,
        '{"setType":"working","sets":3,"repsMin":8,"repsMax":10,"weight":70,"weightUnit":"lb"}',
        1786906800000, 1786906800000
      );

      INSERT INTO workout_sets (
        id, operation_id, workout_exercise_id, set_order,
        set_type, status, reps, weight, weight_unit,
        performed_at, created_at, updated_at
      ) VALUES (
        'fixture-child5-set', 'fixture-child5-set-operation',
        'fixture-child5-session-exercise', 1, 'working',
        'completed', 10, 70, 'lb', 1786906800000,
        1786906800000, 1786906800000
      );

      INSERT INTO workout_recovery_operations (
        operation_id, workout_session_id, request_hash, created_at
      ) VALUES (
        'fixture-child8-recovery-operation', 'fixture-child5-session',
        'fixture-child8-recovery-request-hash', 1786906800000
      );
    `);
    const preservedTables = [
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
      "workout_templates",
      "workout_template_exercises",
      "workout_template_operations",
      "workout_recovery_operations",
    ];
    const preservedCounts = Object.fromEntries(
      preservedTables.map((table) => [
        table,
        (temporary.database.$client.prepare(
          `SELECT COUNT(*) AS count FROM ${table}`,
        ).get() as { count: number }).count,
      ]),
    );
    const preservedRows = Object.fromEntries(
      preservedTables.map((table) => [
        table,
        temporary.database.$client.prepare(
          `SELECT * FROM ${table} ORDER BY rowid`,
        ).all(),
      ]),
    );
    const recoveryBefore = temporary.database.$client.prepare(`
      SELECT readiness, energy_before, energy_after, soreness_level,
             pain_level, sleep_quality, soreness_notes, pain_notes,
             recovery_notes
      FROM workout_sessions
      WHERE id = 'fixture-child5-session'
    `).get();
    const targetBefore = temporary.database.$client.prepare(`
      SELECT planned_target_json, progression_policy_json
      FROM workout_template_exercises
      WHERE id = 'fixture-child5-template-exercise'
    `).get();

    migrateDatabase(temporary.database);
    const firstSchema = getSchemaSignature(temporary.database.$client);
    migrateDatabase(temporary.database);
    const secondSchema = getSchemaSignature(temporary.database.$client);

    assert.deepEqual(secondSchema, firstSchema);
    assert.equal(
      (temporary.database.$client.prepare(
        "SELECT COUNT(*) AS count FROM __drizzle_migrations",
      ).get() as { count: number }).count,
      6,
    );
    assert.equal(
      (temporary.database.$client.prepare(`
        SELECT COUNT(*) AS count
        FROM __drizzle_migrations
        WHERE name = '20260816200203_workout_recovery_operations'
      `).get() as { count: number }).count,
      1,
    );
    assert.equal(
      (temporary.database.$client.prepare(`
        SELECT COUNT(*) AS count
        FROM __drizzle_migrations
        WHERE name = '20260817010552_luna_text_usage'
      `).get() as { count: number }).count,
      1,
    );

    for (const [table, expectedCount] of Object.entries(preservedCounts)) {
      const count = temporary.database.$client.prepare(
        `SELECT COUNT(*) AS count FROM ${table}`,
      ).get() as { count: number };

      assert.equal(count.count, expectedCount, table);
      assert.deepEqual(
        temporary.database.$client.prepare(
          `SELECT * FROM ${table} ORDER BY rowid`,
        ).all(),
        preservedRows[table],
        `${table} values must remain unchanged`,
      );
    }

    assert.ok(getTableNames(temporary.database.$client)
      .includes("workout_recovery_operations"));
    assert.equal(
      (temporary.database.$client.prepare(`
        SELECT COUNT(*) AS count FROM workout_recovery_operations
      `).get() as { count: number }).count,
      1,
    );
    assert.ok(getTableNames(temporary.database.$client)
      .includes("luna_text_runs"));
    assert.equal(
      (temporary.database.$client.prepare(`
        SELECT COUNT(*) AS count FROM luna_text_runs
      `).get() as { count: number }).count,
      0,
    );
    assert.deepEqual(
      temporary.database.$client.prepare(`
        SELECT readiness, energy_before, energy_after, soreness_level,
               pain_level, sleep_quality, soreness_notes, pain_notes,
               recovery_notes
        FROM workout_sessions
        WHERE id = 'fixture-child5-session'
      `).get(),
      recoveryBefore,
    );
    assert.deepEqual(
      temporary.database.$client.prepare(`
        SELECT planned_target_json, progression_policy_json
        FROM workout_template_exercises
        WHERE id = 'fixture-child5-template-exercise'
      `).get(),
      targetBefore,
    );
    assertDatabaseHealthy(temporary.database.$client);
  } finally {
    temporary.close();
    rmSync(throughChild5Migrations, { recursive: true, force: true });
  }
});
