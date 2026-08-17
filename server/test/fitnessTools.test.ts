import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Worker } from "node:worker_threads";

import { eq } from "drizzle-orm";

import {
  FitnessOperationIdStore,
} from "../../client/src/lib/fitness.js";
import {
  createDefaultContextAssembler,
} from "../src/analysis/context/index.js";
import { createDatabase } from "../src/db/client.js";
import {
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
} from "../src/db/schema.js";
import {
  createExerciseIdentity,
  getCurrentWorkout,
  getFitnessConfiguration,
} from "../src/fitness/index.js";
import {
  executeToolDefinition,
  ToolValidationError,
  type ToolAuditWriter,
} from "../src/tools/executor.js";
import {
  createFitnessToolDefinitions,
} from "../src/tools/fitnessTools.js";
import {
  createTemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

const baseTime = new Date("2026-08-12T14:00:00.000Z");

type AuditInput = Parameters<ToolAuditWriter>[0];

test("fitness weight-unit configuration defaults and validates", () => {
  assert.deepEqual(getFitnessConfiguration({}), {
    defaultWeightUnit: "lb",
  });
  assert.deepEqual(getFitnessConfiguration({
    FITNESS_DEFAULT_WEIGHT_UNIT: "kg",
  }), {
    defaultWeightUnit: "kg",
  });
  assert.throws(() => getFitnessConfiguration({
    FITNESS_DEFAULT_WEIGHT_UNIT: "stone",
  }));
});

function createHarness() {
  const temporary = createTemporaryAnalysisDatabase();
  const audits: AuditInput[] = [];
  const definitions = createFitnessToolDefinitions({
    database: temporary.database,
    now: () => baseTime,
    configuration: { defaultWeightUnit: "lb" },
  });
  const writeAudit = ((input: AuditInput) => {
    audits.push(input);
    return input;
  }) as ToolAuditWriter;

  return {
    temporary,
    audits,
    definitions,
    execute: async <Result>(
      name: keyof typeof definitions,
      input: Record<string, unknown>,
    ) => {
      const definition = definitions[name];

      assert.ok(definition, `${String(name)} must be registered`);

      const execution = await executeToolDefinition(
        definition,
        input,
        "voice",
        writeAudit,
      );

      return execution.result as Result;
    },
  };
}

test("start is idempotent rejects a second active workout and survives recreation", async () => {
  const harness = createHarness();

  try {
    const input = {
      operationId: "fitness-start-001",
      workoutType: "push",
      sessionName: "Push A",
      readiness: 8,
    };
    const started = await harness.execute<{
      ok: true;
      duplicate: boolean;
      workout: { status: string; workoutType: string };
    }>("start_workout_session", input);
    const duplicate = await harness.execute<{
      ok: true;
      duplicate: boolean;
    }>("start_workout_session", input);
    const conflict = await harness.execute<{
      ok: false;
      code: string;
      currentWorkout: { workoutType: string };
    }>("start_workout_session", {
      operationId: "fitness-start-002",
      workoutType: "pull",
    });
    const reopened = createDatabase(harness.temporary.databasePath);

    try {
      const recovered = getCurrentWorkout(reopened);

      assert.equal(recovered?.workoutType, "push");
      assert.equal(recovered?.status, "in_progress");
    } finally {
      reopened.$client.close();
    }

    assert.equal(started.ok, true);
    assert.equal(started.duplicate, false);
    assert.equal(started.workout.status, "in_progress");
    assert.equal(duplicate.duplicate, true);
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, "WORKOUT_ALREADY_ACTIVE");
    assert.equal(conflict.currentWorkout.workoutType, "push");
    assert.equal(
      harness.temporary.database.select().from(workoutSessions).all()
        .length,
      1,
    );
  } finally {
    harness.temporary.close();
  }
});

test("exercise resolution reuses aliases and appends deterministic order", async () => {
  const harness = createHarness();

  try {
    createExerciseIdentity({
      canonicalName: "Incline Dumbbell Press",
      aliases: ["Incline DB Press"],
    }, harness.temporary.database, baseTime);
    await harness.execute("start_workout_session", {
      operationId: "fitness-exercise-session",
      workoutType: "push",
    });
    const firstInput = {
      operationId: "fitness-exercise-001",
      exerciseName: "incline-db press",
    };
    const first = await harness.execute<{
      duplicate: boolean;
      exerciseName: string;
      exerciseOrder: number;
    }>("add_workout_exercise", firstInput);
    const duplicate = await harness.execute<{
      duplicate: boolean;
      exerciseOrder: number;
    }>("add_workout_exercise", firstInput);
    const second = await harness.execute<{
      exerciseOrder: number;
    }>("add_workout_exercise", {
      operationId: "fitness-exercise-002",
      exerciseName: "Cable Fly",
    });
    const repeated = await harness.execute<{
      exerciseOrder: number;
    }>("add_workout_exercise", {
      operationId: "fitness-exercise-003",
      exerciseName: "Incline Dumbbell Press",
    });

    assert.equal(first.exerciseName, "Incline Dumbbell Press");
    assert.equal(first.exerciseOrder, 1);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.exerciseOrder, 1);
    assert.equal(second.exerciseOrder, 2);
    assert.equal(repeated.exerciseOrder, 3);
    assert.deepEqual(
      harness.temporary.database
        .select({ order: workoutSessionExercises.exerciseOrder })
        .from(workoutSessionExercises)
        .all()
        .map(({ order }) => order),
      [1, 2, 3],
    );
  } finally {
    harness.temporary.close();
  }
});

test("set logging supports lifting bodyweight timed distance effort and ordering", async () => {
  const harness = createHarness();

  try {
    await harness.execute("start_workout_session", {
      operationId: "fitness-set-session",
      workoutType: "mixed",
    });
    await harness.execute("add_workout_exercise", {
      operationId: "fitness-set-exercise",
      exerciseName: "Fixture Movement",
    });
    const fixtures = [
      {
        operationId: "fitness-set-001",
        setType: "warmup",
        reps: 10,
        weight: 70,
        rpe: 6,
        rir: 4,
      },
      { operationId: "fitness-set-002", reps: 12 },
      {
        operationId: "fitness-set-003",
        setType: "timed",
        durationSeconds: 60,
      },
      {
        operationId: "fitness-set-004",
        distance: 400,
        distanceUnit: "m",
      },
      {
        operationId: "fitness-set-005",
        reps: 8,
        weight: 80,
        weightUnit: "lb",
        rpe: 8,
        rir: 2,
        setType: "working",
      },
    ];

    for (const fixture of fixtures) {
      await harness.execute("log_workout_set", fixture);
    }

    const duplicate = await harness.execute<{
      duplicate: boolean;
      set: { setOrder: number };
    }>("log_workout_set", fixtures[4]!);
    const current = await harness.execute<{
      active: boolean;
      workout: {
        exercises: Array<{
          sets: Array<{
            setOrder: number;
            weightUnit: string | null;
          }>;
        }>;
      };
    }>("get_current_workout", {});
    const sets = current.workout.exercises[0]!.sets;

    assert.equal(current.active, true);
    assert.deepEqual(sets.map((set) => set.setOrder), [1, 2, 3, 4, 5]);
    assert.equal(sets[0]?.weightUnit, "lb");
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.set.setOrder, 5);
    assert.equal(
      harness.temporary.database.select().from(workoutSets).all().length,
      5,
    );
  } finally {
    harness.temporary.close();
  }
});

type WorkerResult = {
  ok: boolean;
  created?: boolean;
  setOrder?: number;
  error?: string;
};

function createSetWorker(databasePath: string, input: unknown) {
  const worker = new Worker(new URL(
    "./support/fitnessOperationWorker.ts",
    import.meta.url,
  ), { workerData: { databasePath, input } });
  let readyResolve: (() => void) | undefined;
  let readyReject: ((error: Error) => void) | undefined;
  let resultResolve: (result: WorkerResult) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const result = new Promise<WorkerResult>((resolve) => {
    resultResolve = resolve;
  });

  worker.on("message", (message: {
    kind: string;
    result?: WorkerResult;
  }) => {
    if (message.kind === "ready") {
      readyResolve?.();
    } else if (message.kind === "result" && message.result) {
      resultResolve(message.result);
    }
  });
  worker.on("error", (error) => {
    readyReject?.(error);
    resultResolve({ ok: false, error: error.message });
  });

  return { worker, ready, result };
}

test("concurrent duplicate set delivery persists exactly once", async () => {
  const harness = createHarness();

  try {
    await harness.execute("start_workout_session", {
      operationId: "fitness-concurrent-session",
      workoutType: "push",
    });
    await harness.execute("add_workout_exercise", {
      operationId: "fitness-concurrent-exercise",
      exerciseName: "Concurrent Press",
    });
    const input = {
      operationId: "fitness-concurrent-set",
      reps: 9,
      weight: 70,
    };
    const workers = [
      createSetWorker(harness.temporary.databasePath, input),
      createSetWorker(harness.temporary.databasePath, input),
    ];

    try {
      await Promise.all(workers.map(({ ready }) => ready));
      workers.forEach(({ worker }) => worker.postMessage({ kind: "start" }));
      const results = await Promise.all(
        workers.map(({ result }) => result),
      );

      assert.ok(results.every((result) => result.ok));
      assert.equal(results.filter((result) => result.created).length, 1);
      assert.deepEqual(results.map((result) => result.setOrder), [1, 1]);
      assert.equal(
        harness.temporary.database.select().from(workoutSets).all().length,
        1,
      );
    } finally {
      await Promise.all(
        workers.map(({ worker }) => worker.terminate()),
      );
    }
  } finally {
    harness.temporary.close();
  }
});

test("correction skip completion and terminal failures are deterministic", async () => {
  const harness = createHarness();

  try {
    await harness.execute("start_workout_session", {
      operationId: "fitness-correct-session",
      workoutType: "push",
    });
    await harness.execute("add_workout_exercise", {
      operationId: "fitness-correct-exercise",
      exerciseName: "Correction Press",
    });
    await harness.execute("log_workout_set", {
      operationId: "fitness-correct-set",
      reps: 9,
      weight: 70,
    });
    const corrected = await harness.execute<{
      ok: true;
      set: { reps: number; weight: number; weightUnit: string; rpe: number };
    }>("correct_workout_set", {
      operationId: "fitness-correction-001",
      reps: 7,
      weight: 75,
      rpe: 9,
    });
    const correctedAgain = await harness.execute<{
      set: { reps: number; weight: number; rpe: number };
    }>("correct_workout_set", {
      operationId: "fitness-correction-001",
      reps: 7,
      weight: 75,
      rpe: 9,
    });
    const unitCorrected = await harness.execute<{
      set: { weight: number; weightUnit: string };
    }>("correct_workout_set", {
      operationId: "fitness-correction-unit-only",
      weightUnit: "kg",
    });
    const skipped = await harness.execute<{
      set: Record<string, unknown>;
    }>("skip_workout_set", {
      operationId: "fitness-skip-001",
    });

    await assert.rejects(
      harness.execute("correct_workout_set", {
        operationId: "fitness-invalid-correction",
      }),
      ToolValidationError,
    );

    const completed = await harness.execute<{
      ok: true;
      status: string;
      completedSetCount: number;
      skippedSetCount: number;
    }>("complete_workout_session", {
      operationId: "fitness-complete-001",
      durationMinutes: 45,
      energyAfter: 8,
    });
    const duplicateCompletion = await harness.execute<{
      ok: false;
      code: string;
    }>("complete_workout_session", {
      operationId: "fitness-complete-001",
    });
    const terminalSet = await harness.execute<{
      ok: false;
      code: string;
    }>("log_workout_set", {
      operationId: "fitness-after-complete-set",
      reps: 5,
    });

    assert.deepEqual(
      {
        reps: corrected.set.reps,
        weight: corrected.set.weight,
        unit: corrected.set.weightUnit,
        rpe: corrected.set.rpe,
      },
      { reps: 7, weight: 75, unit: "lb", rpe: 9 },
    );
    assert.equal(correctedAgain.set.reps, 7);
    assert.equal(correctedAgain.set.weight, 75);
    assert.equal(correctedAgain.set.rpe, 9);
    assert.equal(unitCorrected.set.weight, 75);
    assert.equal(unitCorrected.set.weightUnit, "kg");
    assert.equal(skipped.set.status, "skipped");
    assert.equal(skipped.set.reps, null);
    assert.equal(skipped.set.weight, null);
    assert.equal(skipped.set.durationSeconds, null);
    assert.equal(skipped.set.distance, null);
    assert.equal(completed.status, "completed");
    assert.equal(completed.completedSetCount, 1);
    assert.equal(completed.skippedSetCount, 1);
    assert.equal(duplicateCompletion.code, "WORKOUT_ALREADY_COMPLETED");
    assert.equal(terminalSet.code, "WORKOUT_ALREADY_COMPLETED");
    assert.equal(
      harness.temporary.database.select().from(workoutSets).all().length,
      2,
    );
  } finally {
    harness.temporary.close();
  }
});

test("correction can target an explicitly ordered set without changing the latest set", async () => {
  const harness = createHarness();

  try {
    await harness.execute("start_workout_session", {
      operationId: "fitness-ordered-correction-start",
      workoutType: "push",
    });
    await harness.execute("add_workout_exercise", {
      operationId: "fitness-ordered-correction-exercise",
      exerciseName: "Ordered Correction Press",
    });
    await harness.execute("log_workout_set", {
      operationId: "fitness-ordered-correction-set-1",
      reps: 10,
      weight: 60,
    });
    await harness.execute("log_workout_set", {
      operationId: "fitness-ordered-correction-set-2",
      reps: 8,
      weight: 65,
    });
    await harness.execute("correct_workout_set", {
      operationId: "fitness-ordered-correction-operation",
      setOrder: 1,
      reps: 9,
    });

    const current = await harness.execute<{
      workout: {
        exercises: Array<{
          sets: Array<{ setOrder: number; reps: number; weight: number }>;
        }>;
      };
    }>("get_current_workout", {});
    const sets = current.workout.exercises[0]?.sets;

    assert.deepEqual(sets, [
      {
        setOrder: 1,
        setType: "working",
        status: "completed",
        reps: 9,
        weight: 60,
        weightUnit: "lb",
        rpe: null,
        rir: null,
        durationSeconds: null,
        distance: null,
        distanceUnit: null,
      },
      {
        setOrder: 2,
        setType: "working",
        status: "completed",
        reps: 8,
        weight: 65,
        weightUnit: "lb",
        rpe: null,
        rir: null,
        durationSeconds: null,
        distance: null,
        distanceUnit: null,
      },
    ]);
  } finally {
    harness.temporary.close();
  }
});

test("cancel preserves recorded history and never deletes the session", async () => {
  const harness = createHarness();

  try {
    await harness.execute("start_workout_session", {
      operationId: "fitness-cancel-session",
      workoutType: "pull",
    });
    await harness.execute("add_workout_exercise", {
      operationId: "fitness-cancel-exercise",
      exerciseName: "Fixture Row",
    });
    await harness.execute("log_workout_set", {
      operationId: "fitness-cancel-set",
      reps: 10,
    });
    const cancelled = await harness.execute<{
      status: string;
      completedSetCount: number;
    }>("cancel_workout_session", {
      operationId: "fitness-cancel-operation",
    });
    const current = await harness.execute<{
      active: boolean;
    }>("get_current_workout", {});

    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.completedSetCount, 1);
    assert.equal(current.active, false);
    assert.equal(
      harness.temporary.database.select().from(workoutSessions).all()
        .length,
      1,
    );
    assert.equal(
      harness.temporary.database.select().from(workoutSets).all().length,
      1,
    );
  } finally {
    harness.temporary.close();
  }
});

test("previous performance is bounded local and excludes internal identifiers", async () => {
  const harness = createHarness();

  try {
    for (let index = 1; index <= 3; index += 1) {
      await harness.execute("start_workout_session", {
        operationId: `fitness-previous-session-${index}`,
        workoutType: "push",
        performedAt: new Date(baseTime.getTime() + index * 60_000)
          .toISOString(),
      });
      await harness.execute("add_workout_exercise", {
        operationId: `fitness-previous-exercise-${index}`,
        exerciseName: "Previous Press",
      });
      await harness.execute("log_workout_set", {
        operationId: `fitness-previous-set-${index}`,
        reps: 8 + index,
        weight: 60 + index * 5,
        rpe: 8,
      });
      await harness.execute("complete_workout_session", {
        operationId: `fitness-previous-complete-${index}`,
      });
    }

    const previous = await harness.execute<{
      found: boolean;
      exerciseName: string;
      performances: Array<Record<string, unknown>>;
    }>("get_previous_exercise_performance", {
      exerciseName: "previous-press",
      limit: 2,
    });
    const serialized = JSON.stringify(previous);

    assert.equal(previous.found, true);
    assert.equal(previous.exerciseName, "Previous Press");
    assert.equal(previous.performances.length, 2);
    assert.equal(serialized.includes("sessionId"), false);
    assert.equal(serialized.includes("operationId"), false);
    assert.equal(serialized.includes("analysis"), false);
  } finally {
    harness.temporary.close();
  }
});

test("tool audit projections exclude operation IDs notes metrics and history", async () => {
  const harness = createHarness();

  try {
    await harness.execute("start_workout_session", {
      operationId: "private-operation-value",
      workoutType: "push",
      recoveryNotes: "private recovery note",
    });
    await harness.execute("add_workout_exercise", {
      operationId: "private-exercise-operation",
      exerciseName: "Private Exercise Name",
    });
    await harness.execute("log_workout_set", {
      operationId: "private-set-operation",
      reps: 9,
      weight: 73,
      rpe: 8,
    });
    await harness.execute("get_current_workout", {});
    const auditJson = JSON.stringify(harness.audits);

    assert.equal(auditJson.includes("private-operation-value"), false);
    assert.equal(auditJson.includes("private recovery note"), false);
    assert.equal(auditJson.includes("Private Exercise Name"), false);
    assert.equal(auditJson.includes("private-set-operation"), false);
    assert.equal(auditJson.includes('"weight":73'), false);
    assert.equal(auditJson.includes('"reps":9'), false);
    assert.equal(auditJson.includes("workout_sessions"), false);
    assert.ok(harness.audits.every((audit) => audit.status === "success"));
  } finally {
    harness.temporary.close();
  }
});

test("normalized tool inputs are strict and return sanitized state errors", async () => {
  const harness = createHarness();

  try {
    const logDefinition = harness.definitions.log_workout_set;
    const startDefinition = harness.definitions.start_workout_session;

    assert.ok(logDefinition);
    assert.ok(startDefinition);
    assert.equal(logDefinition.inputSchema.safeParse({
      operationId: "fitness-invalid-empty-set",
    }).success, false);
    assert.equal(logDefinition.inputSchema.safeParse({
      operationId: "fitness-invalid-unit",
      reps: 8,
      weightUnit: "lb",
    }).success, false);
    assert.equal(startDefinition.inputSchema.safeParse({
      operationId: "fitness-invalid-field",
      workoutType: "push",
      model: "not-allowed",
    }).success, false);

    const noActive = await harness.execute<{
      ok: false;
      code: string;
      message: string;
    }>("add_workout_exercise", {
      operationId: "fitness-no-active-exercise",
      exerciseName: "Fixture Press",
    });

    assert.equal(noActive.code, "NO_ACTIVE_WORKOUT");
    assert.equal(noActive.message, "There is no active workout.");
    assert.equal(JSON.stringify(noActive).includes("SQL"), false);
  } finally {
    harness.temporary.close();
  }
});

test("new normalized sets appear in bounded context without internal metadata", async () => {
  const harness = createHarness();

  try {
    await harness.execute("start_workout_session", {
      operationId: "context-private-session-operation",
      workoutType: "push",
    });
    await harness.execute("add_workout_exercise", {
      operationId: "context-private-exercise-operation",
      exerciseName: "Context Press",
    });
    await harness.execute("log_workout_set", {
      operationId: "context-private-set-operation",
      reps: 9,
      weight: 70,
    });
    const assembler = createDefaultContextAssembler({
      database: harness.temporary.database,
      now: () => baseTime,
    });
    const context = await assembler.assemble({
      operationId: "context-assembly-operation",
      request: "Read deterministic workout context.",
      analysisType: "analysis",
      domains: ["workouts"],
      webMode: "off",
    });
    const serialized = JSON.stringify(context);

    assert.ok(serialized.includes("Context Press"));
    assert.ok(serialized.includes('"reps":9'));
    assert.equal(serialized.includes("context-private-session-operation"), false);
    assert.equal(serialized.includes("context-private-exercise-operation"), false);
    assert.equal(serialized.includes("context-private-set-operation"), false);
    assert.equal(serialized.includes("rawTranscript"), false);
  } finally {
    harness.temporary.close();
  }
});

test("client operation IDs are stable per logical action and routing stays local", () => {
  let nextId = 0;
  const store = new FitnessOperationIdStore(() => `fitness-id-${++nextId}`);
  const input = { reps: 9, weight: 70 };
  const first = store.getOrCreate("message-1", "log_workout_set", input);
  const duplicate = store.getOrCreate(
    "message-1",
    "log_workout_set",
    { weight: 70, reps: 9 },
  );
  const newAction = store.getOrCreate(
    "message-2",
    "log_workout_set",
    input,
  );
  const instructionsSource = readFileSync(
    new URL("../src/luna/instructions.ts", import.meta.url),
    "utf8",
  );
  const bridgeSource = readFileSync(
    new URL(
      "../../client/src/lib/fitnessRealtimeTools.ts",
      import.meta.url,
    ),
    "utf8",
  );

  assert.equal(first, duplicate);
  assert.notEqual(first, newAction);
  assert.ok(instructionsSource.includes("normalized local fitness tools, never Terra"));
  assert.ok(instructionsSource.includes("get_previous_exercise_performance"));
  assert.equal(bridgeSource.includes("run_deep_analysis"), false);
});
