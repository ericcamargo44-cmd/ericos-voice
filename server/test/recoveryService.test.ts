import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Worker } from "node:worker_threads";

import {
  eq,
} from "drizzle-orm";

import {
  toolRuns,
  workoutRecoveryOperations,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
  workoutTemplateExercises,
  workoutTemplates,
} from "../src/db/schema.js";
import { recordToolRun } from "../src/db/repository.js";
import {
  addTemplateExercise,
  createWorkoutTemplate,
  evaluateCurrentWorkoutReadiness,
  evaluateRecoveryAwareProgression,
  evaluateTemplateProgression,
  RecoveryError,
  setTemplateProgressionPolicy,
  startActiveWorkout,
  startWorkoutFromTemplate,
  updateWorkoutRecoveryCheckin,
} from "../src/fitness/index.js";
import {
  executeToolDefinition,
  type ToolAuditWriter,
} from "../src/tools/executor.js";
import {
  createRecoveryToolDefinitions,
} from "../src/tools/recoveryTools.js";
import {
  createTemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

const now = new Date("2026-08-16T18:00:00.000Z");

function startActive(
  database: ReturnType<typeof createTemporaryAnalysisDatabase>["database"],
  input: {
    operationId?: string;
    readiness?: number;
    energyBefore?: number;
    sleepQuality?: number;
    sorenessLevel?: number;
    painLevel?: number;
  } = {},
) {
  return startActiveWorkout({
    operationId: input.operationId ?? "recovery-active-start",
    workoutType: "push",
    readiness: input.readiness,
    energyBefore: input.energyBefore,
    sleepQuality: input.sleepQuality,
    sorenessLevel: input.sorenessLevel,
    painLevel: input.painLevel,
  }, database, now);
}

test("recovery updates the active session idempotently with conflict protection", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    startActive(temporary.database);
    const input = {
      operationId: "recovery-checkin-update",
      readiness: 7,
      energyBefore: 6,
      sleepQuality: 5,
      sorenessLevel: 3,
      painLevel: 0,
      painNotes: "Fixture bounded pain note.",
    };
    const first = updateWorkoutRecoveryCheckin(
      input,
      temporary.database,
      now,
    );
    const duplicate = updateWorkoutRecoveryCheckin(
      input,
      temporary.database,
      new Date(now.getTime() + 60_000),
    );
    const operationCount = temporary.database.select()
      .from(workoutRecoveryOperations).all().length;

    assert.equal(first.changed, true);
    assert.equal(duplicate.duplicate, true);
    assert.deepEqual(first.signals, {
      readiness: 7,
      energyBefore: 6,
      sleepQuality: 5,
      sorenessLevel: 3,
      painLevel: 0,
    });
    assert.equal(operationCount, 1);
    assert.throws(
      () => updateWorkoutRecoveryCheckin({
        ...input,
        painLevel: 4,
      }, temporary.database, now),
      (error: unknown) => error instanceof RecoveryError &&
        error.code === "RECOVERY_OPERATION_CONFLICT",
    );
    const partial = updateWorkoutRecoveryCheckin({
      operationId: "recovery-checkin-partial-update",
      energyBefore: 5,
    }, temporary.database, now);

    assert.deepEqual(partial.signals, {
      readiness: 7,
      energyBefore: 5,
      sleepQuality: 5,
      sorenessLevel: 3,
      painLevel: 0,
    });
  } finally {
    temporary.close();
  }
});

type RecoveryWorkerResult = {
  ok: boolean;
  duplicate?: boolean;
  error?: string;
};

function prepareRecoveryWorker(databasePath: string, input: unknown) {
  const worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");

    import(workerData.tsxApi).then(async ({ tsImport }) => {
      const [client, recovery] = await Promise.all([
        tsImport(workerData.clientModule, {
          parentURL: workerData.parentUrl,
        }),
        tsImport(workerData.recoveryModule, {
          parentURL: workerData.parentUrl,
        }),
      ]);
      const database = client.createDatabase(workerData.databasePath);
      parentPort.postMessage({ kind: "ready" });
      parentPort.once("message", (message) => {
        if (message.kind !== "start") return;
        let result;
        try {
          const updated = recovery.updateWorkoutRecoveryCheckin(
            workerData.input,
            database,
            new Date("2026-08-16T18:00:00.000Z"),
          );
          result = { ok: true, duplicate: updated.duplicate };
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
    }).catch((error) => {
      parentPort.postMessage({
        kind: "result",
        result: {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        },
      });
      parentPort.close();
    });
  `, {
    eval: true,
    workerData: {
      databasePath,
      input,
      parentUrl: import.meta.url,
      tsxApi: new URL(
        "../node_modules/tsx/dist/esm/api/index.mjs",
        import.meta.url,
      ).href,
      clientModule: new URL("../src/db/client.ts", import.meta.url).href,
      recoveryModule: new URL(
        "../src/fitness/recoveryService.ts",
        import.meta.url,
      ).href,
    },
  });
  let readyResolve: (() => void) | undefined;
  let readyReject: ((error: Error) => void) | undefined;
  let resultResolve: ((result: RecoveryWorkerResult) => void) | undefined;
  let readySettled = false;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = () => {
      readySettled = true;
      resolve();
    };
    readyReject = (error) => {
      readySettled = true;
      reject(error);
    };
  });
  const result = new Promise<RecoveryWorkerResult>((resolve) => {
    resultResolve = resolve;
  });

  worker.on("error", (error) => {
    readyReject?.(error);
    resultResolve?.({ ok: false, error: error.message });
  });
  worker.on("message", (message: {
    kind: string;
    result?: RecoveryWorkerResult;
  }) => {
    if (message.kind === "ready") {
      readyResolve?.();
    } else if (message.kind === "result" && message.result) {
      resultResolve?.(message.result);
      if (!readySettled) {
        readyReject?.(new Error(
          message.result.error ?? "Recovery worker exited before ready.",
        ));
      }
    }
  });

  return { worker, ready, result };
}

test("concurrent duplicate recovery delivery updates exactly once", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    startActive(temporary.database);
    const input = {
      operationId: "recovery-concurrent-update",
      readiness: 7,
      painLevel: 0,
    };
    const workers = [
      prepareRecoveryWorker(temporary.databasePath, input),
      prepareRecoveryWorker(temporary.databasePath, input),
    ];

    try {
      await Promise.all(workers.map(({ ready }) => ready));
      workers.forEach(({ worker }) => worker.postMessage({ kind: "start" }));
      const results = await Promise.all(workers.map(({ result }) => result));

      assert.ok(results.every(({ ok }) => ok), JSON.stringify(results));
      assert.deepEqual(results.map(({ duplicate }) => duplicate).sort(), [
        false,
        true,
      ]);
      assert.equal(temporary.database.select()
        .from(workoutRecoveryOperations).all().length, 1);
    } finally {
      await Promise.all(workers.map(({ worker }) => worker.terminate()));
    }
  } finally {
    temporary.close();
  }
});

test("current readiness uses only the active session and never prior history", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    temporary.database.insert(workoutSessions).values({
      id: "recovery-completed-session",
      operationId: "recovery-completed-operation",
      performedAt: new Date(now.getTime() - 86_400_000),
      workoutType: "push",
      status: "completed",
      readiness: 10,
      energyBefore: 10,
      sleepQuality: 10,
      sorenessLevel: 0,
      painLevel: 0,
      source: "test",
      completedAt: new Date(now.getTime() - 86_000_000),
      createdAt: new Date(now.getTime() - 86_400_000),
      updatedAt: new Date(now.getTime() - 86_000_000),
    }).run();
    const noActive = evaluateCurrentWorkoutReadiness(temporary.database);

    assert.deepEqual(noActive, {
      active: false,
      state: "NO_ACTIVE_WORKOUT",
      sessionPerformedAt: null,
      evaluation: null,
    });

    startActive(temporary.database, {
      operationId: "recovery-current-operation",
      readiness: 4,
      painLevel: 0,
    });
    const current = evaluateCurrentWorkoutReadiness(temporary.database);

    assert.equal(current.active, true);
    assert.equal(current.active && current.evaluation.decision, "CAUTION");
    assert.equal(
      current.active && current.evaluation.signals.energyBefore,
      null,
    );
  } finally {
    temporary.close();
  }
});

test("completed and cancelled sessions cannot receive today's recovery update", () => {
  for (const status of ["completed", "cancelled"] as const) {
    const temporary = createTemporaryAnalysisDatabase();

    try {
      const active = startActive(temporary.database, {
        operationId: `recovery-terminal-${status}`,
      });
      temporary.database.update(workoutSessions).set({ status })
        .where(eq(workoutSessions.id, active.session.id)).run();

      assert.equal(
        evaluateCurrentWorkoutReadiness(temporary.database).active,
        false,
      );
      assert.throws(
        () => updateWorkoutRecoveryCheckin({
          operationId: `recovery-terminal-update-${status}`,
          readiness: 7,
        }, temporary.database, now),
        (error: unknown) => error instanceof RecoveryError &&
          error.code === "NO_ACTIVE_WORKOUT",
      );
    } finally {
      temporary.close();
    }
  }
});

function createProgressionOverlayHarness(reps = [10, 10, 10]) {
  const temporary = createTemporaryAnalysisDatabase();
  const templateName = "Recovery Push A";
  const exerciseName = "Recovery Fixture Press";

  createWorkoutTemplate({
    operationId: "recovery-template-create",
    name: templateName,
    workoutType: "push",
  }, temporary.database, now);
  addTemplateExercise({
    operationId: "recovery-template-exercise",
    templateName,
    exerciseName,
    plannedTarget: {
      setType: "working",
      sets: 3,
      repsMin: 8,
      repsMax: 10,
      weight: 70,
      weightUnit: "lb",
    },
    confirmExerciseCreation: true,
  }, temporary.database, now);
  setTemplateProgressionPolicy({
    operationId: "recovery-progression-policy",
    templateName,
    exerciseName,
    progressionPolicy: {
      strategy: "double_progression",
      loadIncrement: 5,
    },
  }, temporary.database, now);
  const template = temporary.database.select().from(workoutTemplates).all()[0];
  const templateExercise = temporary.database.select()
    .from(workoutTemplateExercises).all()[0];
  assert.ok(template);
  assert.ok(templateExercise);

  temporary.database.insert(workoutSessions).values({
    id: "recovery-performance-session",
    operationId: "recovery-performance-session-operation",
    sourceTemplateId: template.id,
    performedAt: new Date(now.getTime() - 86_400_000),
    workoutType: "push",
    status: "completed",
    source: "test",
    completedAt: new Date(now.getTime() - 86_300_000),
    createdAt: new Date(now.getTime() - 86_400_000),
    updatedAt: new Date(now.getTime() - 86_300_000),
  }).run();
  temporary.database.insert(workoutSessionExercises).values({
    id: "recovery-performance-exercise",
    operationId: "recovery-performance-exercise-operation",
    workoutSessionId: "recovery-performance-session",
    exerciseId: templateExercise.exerciseId,
    displayName: exerciseName,
    exerciseOrder: 1,
    plannedTarget: templateExercise.plannedTarget,
    createdAt: new Date(now.getTime() - 86_400_000),
    updatedAt: new Date(now.getTime() - 86_300_000),
  }).run();
  temporary.database.insert(workoutSets).values(reps.map((rep, index) => ({
    id: `recovery-performance-set-${index + 1}`,
    operationId: `recovery-performance-set-operation-${index + 1}`,
    workoutExerciseId: "recovery-performance-exercise",
    setOrder: index + 1,
    setType: "working" as const,
    status: "completed" as const,
    reps: rep,
    weight: 70,
    weightUnit: "lb" as const,
    performedAt: new Date(now.getTime() - 86_400_000),
    createdAt: new Date(now.getTime() - 86_400_000),
    updatedAt: new Date(now.getTime() - 86_300_000),
  }))).run();
  startWorkoutFromTemplate({
    operationId: "recovery-current-template-start",
    templateName,
    readiness: 8,
    energyBefore: 8,
    sleepQuality: 8,
    sorenessLevel: 2,
    painLevel: 0,
  }, temporary.database, now);

  return { temporary, templateName, exerciseName };
}

test("recovery overlays increase without changing the performance result", () => {
  const harness = createProgressionOverlayHarness();

  try {
    const initialPerformance = evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);
    const proceed = evaluateRecoveryAwareProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);
    updateWorkoutRecoveryCheckin({
      operationId: "recovery-overlay-caution",
      sleepQuality: 4,
    }, harness.temporary.database, now);
    const caution = evaluateRecoveryAwareProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);
    updateWorkoutRecoveryCheckin({
      operationId: "recovery-overlay-review",
      painLevel: 6,
    }, harness.temporary.database, now);
    const review = evaluateRecoveryAwareProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);
    const finalPerformance = evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);

    assert.equal(proceed.performance.decision, "INCREASE");
    assert.equal(proceed.combinedDecision, "PROGRESSION_AVAILABLE");
    assert.equal(caution.performance.decision, "INCREASE");
    assert.equal(
      caution.combinedDecision,
      "PROGRESSION_AVAILABLE_BUT_CAUTION",
    );
    assert.equal(review.performance.decision, "INCREASE");
    assert.equal(review.combinedDecision, "RECOVERY_REVIEW_REQUIRED");
    assert.equal(review.recoveryAwareApplyGuidance, "BLOCKED");
    assert.deepEqual(finalPerformance, initialPerformance);
  } finally {
    harness.temporary.close();
  }
});

test("a hold performance decision remains hold under strong recovery", () => {
  const harness = createProgressionOverlayHarness([10, 9, 8]);

  try {
    const result = evaluateRecoveryAwareProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);

    assert.equal(result.performance.decision, "HOLD");
    assert.equal(result.recovery.active, true);
    assert.equal(
      result.recovery.active && result.recovery.evaluation.decision,
      "PROCEED",
    );
    assert.equal(result.combinedDecision, "HOLD");
    assert.equal(result.recoveryAwareApplyGuidance, "NOT_APPLICABLE");
  } finally {
    harness.temporary.close();
  }
});

test("recovery tools stay local and audit only compact metadata", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    startActive(temporary.database);
    const definitions = createRecoveryToolDefinitions({
      database: temporary.database,
      now: () => now,
    });
    const auditWriter: ToolAuditWriter = (input) =>
      recordToolRun(input, temporary.database);
    const privateNote = "Fixture private shoulder note";

    await executeToolDefinition(
      definitions.update_workout_recovery_checkin!,
      {
        operationId: "recovery-tool-update",
        readiness: 7,
        painLevel: 2,
        painNotes: privateNote,
      },
      "test",
      auditWriter,
    );
    await executeToolDefinition(
      definitions.evaluate_workout_readiness!,
      {},
      "test",
      auditWriter,
    );
    const audits = temporary.database.select().from(toolRuns).all();
    const serialized = JSON.stringify(audits);
    const serviceSource = readFileSync(
      new URL("../src/fitness/recoveryService.ts", import.meta.url),
      "utf8",
    );
    const clientSource = readFileSync(
      new URL("../../client/src/lib/recoveryRealtimeTools.ts", import.meta.url),
      "utf8",
    );
    const instructionsSource = readFileSync(
      new URL("../src/luna/instructions.ts", import.meta.url),
      "utf8",
    );

    assert.equal(audits.length, 2);
    assert.equal(serialized.includes(privateNote), false);
    assert.equal(serialized.includes("recovery-tool-update"), false);
    assert.equal(serialized.includes('"readiness":7'), false);
    assert.equal(serialized.includes('"painLevel":2'), false);
    assert.match(clientSource, /evaluate_workout_readiness/);
    assert.match(instructionsSource, /Explicit numeric recovery check-ins/);
    assert.match(instructionsSource, /RECOVERY_ANALYSIS/);
    assert.match(instructionsSource, /evaluate_recovery_aware_progression/);
    assert.doesNotMatch(serviceSource, /openai|terra|web research/i);
    assert.doesNotMatch(clientSource, /run_deep_analysis/);
  } finally {
    temporary.close();
  }
});
