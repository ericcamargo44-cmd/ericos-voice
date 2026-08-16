import {
  parentPort,
  workerData,
} from "node:worker_threads";

import { createDatabase } from "../../src/db/client.js";
import {
  confirmWorkoutImport,
} from "../../src/fitness/index.js";

if (!parentPort) {
  throw new Error("The workout import worker requires a parent port.");
}

const database = createDatabase(workerData.databasePath as string);

parentPort.postMessage({ kind: "ready" });
parentPort.once("message", (message: { kind: string }) => {
  if (message.kind !== "start") {
    return;
  }

  let result;

  try {
    const confirmation = confirmWorkoutImport(workerData.input, {
      database,
      configuration: { defaultWeightUnit: "lb" },
      now: new Date("2026-08-12T16:00:00.000Z"),
    });
    result = { ok: true, ...confirmation };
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
