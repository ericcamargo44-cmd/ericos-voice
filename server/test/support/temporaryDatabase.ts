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

const projectSchemaSql = `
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
`;

const serverRoot = fileURLToPath(
  new URL("../../", import.meta.url),
);

export type TemporaryDatabase = {
  database: EricOSDatabase;
  databasePath: string;
  close: () => void;
};

export function createTemporaryProjectDatabase():
  TemporaryDatabase {
  const directory = mkdtempSync(
    join(tmpdir(), "ericos-db-test-"),
  );
  const databasePath = join(
    directory,
    "ericos-test.db",
  );
  const privateDatabasePath = resolve(
    serverRoot,
    "../data/ericos.db",
  );

  if (
    resolve(databasePath) === privateDatabasePath
  ) {
    throw new Error(
      "A test database must never use the private EricOS database path.",
    );
  }

  const schemaDatabase = new DatabaseSync(
    databasePath,
  );
  schemaDatabase.exec(projectSchemaSql);
  schemaDatabase.close();

  const database = createDatabase(databasePath);

  return {
    database,
    databasePath,
    close: () => {
      database.$client.close();
      rmSync(directory, {
        recursive: true,
        force: true,
      });
    },
  };
}
