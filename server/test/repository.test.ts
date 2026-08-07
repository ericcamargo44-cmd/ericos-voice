import assert from "node:assert/strict";
import test from "node:test";

import {
  findProjectByOperationId,
  saveProject,
} from "../src/db/repository.js";
import { projects } from "../src/db/schema.js";
import {
  createTemporaryProjectDatabase,
} from "./support/temporaryDatabase.js";

test("project operation IDs prevent duplicate records", () => {
  const temporary =
    createTemporaryProjectDatabase();

  try {
    assert.match(
      temporary.databasePath,
      /ericos-db-test-/,
    );

    const first = saveProject(
      {
        name: "Fixture project",
        objective:
          "Prove local idempotency safely.",
        nextAction:
          "Run the deterministic test.",
        operationId:
          "fixture-operation-001",
      },
      temporary.database,
    );
    const duplicate = saveProject(
      {
        name: "Changed duplicate input",
        objective:
          "This must not create another row.",
        nextAction:
          "Return the original record.",
        operationId:
          "fixture-operation-001",
      },
      temporary.database,
    );

    assert.equal(first.created, true);
    assert.equal(duplicate.created, false);
    assert.equal(
      duplicate.record.id,
      first.record.id,
    );
    assert.equal(
      duplicate.record.name,
      "Fixture project",
    );

    const records = temporary.database
      .select()
      .from(projects)
      .all();

    assert.equal(records.length, 1);
    assert.equal(
      findProjectByOperationId(
        "fixture-operation-001",
        temporary.database,
      )?.id,
      first.record.id,
    );
  } finally {
    temporary.close();
  }
});
