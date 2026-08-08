import {
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  join,
  resolve,
} from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  createDatabase,
  type EricOSDatabase,
} from "../../src/db/client.js";
import {
  migrateDatabase,
} from "../../src/db/migrations.js";

const serverRoot = fileURLToPath(
  new URL("../../", import.meta.url),
);

export const currentSchemaSql = `
  CREATE TABLE workouts (
    id text PRIMARY KEY,
    performed_at integer,
    workout_type text DEFAULT 'other' NOT NULL,
    duration_minutes integer,
    basketball_minutes integer,
    exercises text,
    energy_before integer,
    energy_after integer,
    soreness_notes text,
    pain_notes text,
    summary text NOT NULL,
    raw_transcript text,
    source text DEFAULT 'voice' NOT NULL,
    created_at integer NOT NULL
  );

  CREATE TABLE projects (
    id text PRIMARY KEY,
    name text NOT NULL,
    objective text NOT NULL,
    status text DEFAULT 'captured' NOT NULL,
    current_milestone text,
    next_action text,
    raw_transcript text,
    operation_id text UNIQUE,
    source text DEFAULT 'voice' NOT NULL,
    created_at integer NOT NULL,
    updated_at integer NOT NULL
  );

  CREATE TABLE tool_runs (
    id text PRIMARY KEY,
    tool_name text NOT NULL,
    access text NOT NULL,
    approval_required integer NOT NULL,
    source text DEFAULT 'voice' NOT NULL,
    status text NOT NULL,
    input_json text NOT NULL,
    output_json text,
    error_message text,
    duration_ms integer NOT NULL,
    started_at integer NOT NULL,
    completed_at integer NOT NULL
  );
`;

const deterministicFixtureSql = `
  INSERT INTO workouts (
    id, performed_at, workout_type, duration_minutes,
    exercises, summary, source, created_at
  ) VALUES (
    'fixture-workout-001', 1786017600000, 'other', 30,
    '[]', 'Deterministic migration fixture.', 'test',
    1786017600000
  );

  INSERT INTO projects (
    id, name, objective, status, next_action,
    operation_id, source, created_at, updated_at
  ) VALUES (
    'fixture-project-001', 'Migration fixture',
    'Prove additive migration behavior.', 'captured',
    'Run the temporary migration test.',
    'fixture-project-operation-001', 'test',
    1786017600000, 1786017600000
  );

  INSERT INTO tool_runs (
    id, tool_name, access, approval_required, source,
    status, input_json, output_json, duration_ms,
    started_at, completed_at
  ) VALUES (
    'fixture-tool-run-001', 'fixture_tool', 'read', 0,
    'test', 'success', '{}', '{}', 1,
    1786017600000, 1786017600001
  );
`;

export type TemporaryAnalysisDatabase = {
  database: EricOSDatabase;
  databasePath: string;
  inspect: <Result>(
    callback: (database: DatabaseSync) => Result,
  ) => Result;
  close: () => void;
};

export function createTemporaryAnalysisDatabase(
  options: {
    currentSchema?: boolean;
    migrate?: boolean;
  } = {},
): TemporaryAnalysisDatabase {
  const directory = mkdtempSync(
    join(tmpdir(), "ericos-analysis-db-test-"),
  );
  const databasePath = join(
    directory,
    "ericos-analysis-test.db",
  );
  const privateDatabasePath = resolve(
    serverRoot,
    "../data/ericos.db",
  );

  if (resolve(databasePath) === privateDatabasePath) {
    throw new Error(
      "A test database must never use the private EricOS database path.",
    );
  }

  if (options.currentSchema) {
    const fixtureDatabase = new DatabaseSync(databasePath);

    fixtureDatabase.exec(currentSchemaSql);
    fixtureDatabase.exec(deterministicFixtureSql);
    fixtureDatabase.close();
  }

  const database = createDatabase(databasePath);

  if (options.migrate ?? true) {
    migrateDatabase(database);
  }

  return {
    database,
    databasePath,
    inspect: (callback) => {
      const inspectionDatabase = new DatabaseSync(
        databasePath,
        { readOnly: true },
      );

      try {
        return callback(inspectionDatabase);
      } finally {
        inspectionDatabase.close();
      }
    },
    close: () => {
      database.$client.close();
      rmSync(directory, {
        recursive: true,
        force: true,
      });
    },
  };
}
