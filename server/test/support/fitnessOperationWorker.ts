import {
  parentPort,
  workerData,
} from "node:worker_threads";

import { createDatabase } from "../../src/db/client.js";
import { logSetInActiveWorkout } from "../../src/fitness/index.js";

if (!parentPort) {
  throw new Error("The fitness operation worker requires a parent port.");
}

const database = createDatabase(workerData.databasePath as string);

parentPort.postMessage({ kind: "ready" });
parentPort.once("message", (message: { kind: string }) => {
  if (message.kind !== "start") {
    return;
  }

  let result;

  try {
    const logged = logSetInActiveWorkout(workerData.input, {
      database,
      now: new Date("2026-08-12T14:00:00.000Z"),
      defaultWeightUnit: "lb",
    });
    result = {
      ok: true,
      created: logged.created,
      setOrder: logged.set.setOrder,
    };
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
