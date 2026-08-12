import {
  parentPort,
  workerData,
} from "node:worker_threads";

import { createDatabase } from "../../src/db/client.js";
import { createExerciseIdentity } from "../../src/fitness/index.js";

if (!parentPort) {
  throw new Error("The fitness identity worker requires a parent port.");
}

const database = createDatabase(workerData.databasePath as string);

parentPort.postMessage({ kind: "ready" });
parentPort.once("message", (message: { kind: string }) => {
  if (message.kind !== "start") {
    return;
  }

  let result;

  try {
    const created = createExerciseIdentity(
      workerData.input,
      database,
      new Date("2026-08-11T14:00:00.000Z"),
    );
    result = {
      ok: true,
      created: created.created,
      exerciseId: created.exercise.id,
    };
  } catch (error) {
    result = {
      ok: false,
      error: error instanceof Error
        ? error.message
        : "Unknown exercise identity error.",
    };
  } finally {
    database.$client.close();
  }

  parentPort.postMessage({ kind: "result", result });
  parentPort.close();
});
