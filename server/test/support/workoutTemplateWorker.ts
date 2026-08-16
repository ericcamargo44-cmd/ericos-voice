import {
  parentPort,
  workerData,
} from "node:worker_threads";

import { createDatabase } from "../../src/db/client.js";
import {
  addTemplateExercise,
  archiveWorkoutTemplate,
  createWorkoutTemplate,
  reorderTemplateExercises,
  startWorkoutFromTemplate,
  updateTemplateExercise,
} from "../../src/fitness/index.js";

if (!parentPort) {
  throw new Error("The workout-template worker requires a parent port.");
}

const database = createDatabase(workerData.databasePath as string);

parentPort.postMessage({ kind: "ready" });
parentPort.once("message", (message: { kind: string }) => {
  if (message.kind !== "start") {
    return;
  }

  let result;

  try {
    const action = workerData.action as
      | "create"
      | "start"
      | "add"
      | "update_exercise"
      | "reorder"
      | "archive";
    const now = new Date("2026-08-16T12:00:00.000Z");
    const operations = {
      create: () => createWorkoutTemplate(workerData.input, database, now),
      start: () => startWorkoutFromTemplate(workerData.input, database, now),
      add: () => addTemplateExercise(workerData.input, database, now),
      update_exercise: () => updateTemplateExercise(
        workerData.input,
        database,
        now,
      ),
      reorder: () => reorderTemplateExercises(
        workerData.input,
        database,
        now,
      ),
      archive: () => archiveWorkoutTemplate(workerData.input, database, now),
    };
    const operation = operations[action];

    if (!operation) {
      throw new Error("Unsupported workout-template worker action.");
    }

    const value = operation();

    result = { ok: true, duplicate: value.duplicate };
  } catch (error) {
    result = {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    database.$client.close();
  }

  parentPort.postMessage({ kind: "result", result });
  parentPort.close();
});
