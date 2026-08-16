import {
  parentPort,
  workerData,
} from "node:worker_threads";

import { createDatabase } from "../../src/db/client.js";
import { applyTemplateProgression } from "../../src/fitness/index.js";

if (!parentPort) {
  throw new Error("The progression worker requires a parent port.");
}

const database = createDatabase(workerData.databasePath as string);

parentPort.postMessage({ kind: "ready" });
parentPort.once("message", (message: { kind: string }) => {
  if (message.kind !== "start") {
    return;
  }

  let result;

  try {
    const value = applyTemplateProgression(
      workerData.input,
      database,
      new Date("2026-08-16T12:00:00.000Z"),
    );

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
