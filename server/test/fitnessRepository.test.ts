import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";

import { eq } from "drizzle-orm";

import {
  addWorkoutExercise,
  addWorkoutSet,
  completeWorkoutSession,
  correctWorkoutSet,
  createExerciseIdentity,
  createWorkoutSession,
  getPreviousExercisePerformance,
  getWorkoutSession,
  resolveExerciseIdentity,
} from "../src/fitness/index.js";
import {
  addWorkoutSetInputSchema,
  createWorkoutSessionInputSchema,
  exerciseCatalogInputSchema,
} from "../src/fitness/contracts.js";
import {
  exerciseAliases,
  exerciseCatalog,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
} from "../src/db/schema.js";
import {
  createTemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

const baseTime = new Date("2026-08-11T14:00:00.000Z");

type ConcurrentIdentityInput = {
  canonicalName: string;
  aliases?: string[];
};

type ConcurrentIdentityResult = {
  ok: boolean;
  created?: boolean;
  exerciseId?: string;
  error?: string;
};

function createIdentityWorker(
  databasePath: string,
  input: ConcurrentIdentityInput,
) {
  const worker = new Worker(new URL(
    "./support/fitnessIdentityWorker.ts",
    import.meta.url,
  ), {
    workerData: {
      databasePath,
      input,
    },
  });
  let readyResolve: (() => void) | undefined;
  let readyReject: ((error: Error) => void) | undefined;
  let resultResolve: (
    result: ConcurrentIdentityResult,
  ) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const result = new Promise<ConcurrentIdentityResult>(
    (resolve) => {
      resultResolve = resolve;
    },
  );

  worker.on("message", (message: {
    kind: string;
    result?: ConcurrentIdentityResult;
    error?: string;
  }) => {
    if (message.kind === "ready") {
      readyResolve?.();
    } else if (message.kind === "result" && message.result) {
      resultResolve(message.result);
    } else if (message.kind === "setup-error") {
      const error = new Error(
        message.error ?? "Exercise identity worker setup failed.",
      );
      readyReject?.(error);
      resultResolve({ ok: false, error: error.message });
    }
  });
  worker.on("error", (error) => {
    readyReject?.(error);
    resultResolve({ ok: false, error: error.message });
  });

  return { worker, ready, result };
}

async function runConcurrentIdentityCreates(
  databasePath: string,
  inputs: [ConcurrentIdentityInput, ConcurrentIdentityInput],
) {
  const workers = inputs.map((input) =>
    createIdentityWorker(databasePath, input));

  try {
    await Promise.all(workers.map(({ ready }) => ready));

    for (const { worker } of workers) {
      worker.postMessage({ kind: "start" });
    }

    return await Promise.all(
      workers.map(({ result }) => result),
    );
  } finally {
    await Promise.all(
      workers.map(({ worker }) => worker.terminate()),
    );
  }
}

test("exercise aliases resolve to one stable canonical identity", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const created = createExerciseIdentity({
      canonicalName: "Incline Dumbbell Press",
      aliases: ["DB Incline Press", "Incline DB Press"],
      category: "strength",
      muscleGroups: ["chest", "triceps"],
      equipment: "dumbbells",
    }, temporary.database, baseTime);
    const canonical = resolveExerciseIdentity(
      "incline dumbbell press",
      temporary.database,
    );
    const firstAlias = resolveExerciseIdentity(
      "DB INCLINE PRESS",
      temporary.database,
    );
    const secondAlias = resolveExerciseIdentity(
      "Incline-DB Press",
      temporary.database,
    );
    const duplicate = createExerciseIdentity({
      canonicalName: "Incline Dumbbell Press",
    }, temporary.database, baseTime);

    assert.equal(created.created, true);
    assert.equal(duplicate.created, false);
    assert.equal(canonical?.id, created.exercise.id);
    assert.equal(firstAlias?.id, created.exercise.id);
    assert.equal(secondAlias?.id, created.exercise.id);
    assert.deepEqual(created.exercise.aliases, [
      "DB Incline Press",
      "Incline DB Press",
    ]);
  } finally {
    temporary.close();
  }
});

test("concurrent canonical and alias claims cannot become ambiguous", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const results = await runConcurrentIdentityCreates(
      temporary.databasePath,
      [
        { canonicalName: "Shared Name Claim" },
        {
          canonicalName: "Different Exercise",
          aliases: ["shared-name claim"],
        },
      ],
    );
    const created = results.filter((result) => result.created);
    const successfulIds = results.flatMap((result) =>
      result.exerciseId ? [result.exerciseId] : []);
    const canonicalClaims = temporary.database
      .select({ exerciseId: exerciseCatalog.id })
      .from(exerciseCatalog)
      .where(eq(
        exerciseCatalog.normalizedName,
        "shared name claim",
      ))
      .all();
    const aliasClaims = temporary.database
      .select({ exerciseId: exerciseAliases.exerciseId })
      .from(exerciseAliases)
      .where(eq(
        exerciseAliases.normalizedAlias,
        "shared name claim",
      ))
      .all();
    const storedClaims = [...canonicalClaims, ...aliasClaims];

    assert.equal(created.length, 1);
    assert.equal(storedClaims.length, 1);
    assert.ok(results.every((result) => result.ok || result.error));
    assert.ok(
      successfulIds.every((id) => id === storedClaims[0]?.exerciseId),
    );
  } finally {
    temporary.close();
  }
});

test("concurrent canonical creation returns one stable identity", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const results = await runConcurrentIdentityCreates(
      temporary.databasePath,
      [
        { canonicalName: "Concurrent Squat" },
        { canonicalName: "concurrent-squat" },
      ],
    );
    const rows = temporary.database
      .select()
      .from(exerciseCatalog)
      .where(eq(
        exerciseCatalog.normalizedName,
        "concurrent squat",
      ))
      .all();

    assert.ok(results.every((result) => result.ok));
    assert.equal(
      results.filter((result) => result.created).length,
      1,
    );
    assert.equal(new Set(
      results.map((result) => result.exerciseId),
    ).size, 1);
    assert.equal(rows.length, 1);
    assert.equal(results[0]?.exerciseId, rows[0]?.id);
  } finally {
    temporary.close();
  }
});

test("concurrent alias creation returns one stable mapping", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const results = await runConcurrentIdentityCreates(
      temporary.databasePath,
      [
        {
          canonicalName: "Concurrent Row",
          aliases: ["Concurrent Cable Row"],
        },
        {
          canonicalName: "concurrent-row",
          aliases: ["concurrent-cable-row"],
        },
      ],
    );
    const aliases = temporary.database
      .select()
      .from(exerciseAliases)
      .where(eq(
        exerciseAliases.normalizedAlias,
        "concurrent cable row",
      ))
      .all();

    assert.ok(results.every((result) => result.ok));
    assert.equal(
      results.filter((result) => result.created).length,
      1,
    );
    assert.equal(new Set(
      results.map((result) => result.exerciseId),
    ).size, 1);
    assert.equal(aliases.length, 1);
    assert.equal(results[0]?.exerciseId, aliases[0]?.exerciseId);
  } finally {
    temporary.close();
  }
});

test("normalized sessions persist ordered exercises and individual sets", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    createExerciseIdentity({
      canonicalName: "Incline Dumbbell Press",
      aliases: ["DB Incline Press"],
    }, temporary.database, baseTime);
    const sessionResult = createWorkoutSession({
      operationId: "fixture-session-full",
      performedAt: baseTime.toISOString(),
      workoutType: "push",
      sessionName: "Push A",
      durationMinutes: 55,
      readiness: 8,
      sorenessLevel: 2,
      painLevel: 0,
      sleepQuality: 7,
      recoveryNotes: "Normal deterministic recovery fixture.",
    }, temporary.database, baseTime);
    const exerciseResult = addWorkoutExercise({
      operationId: "fixture-exercise-full",
      workoutSessionId: sessionResult.session.id,
      exerciseName: "DB Incline Press",
      exerciseOrder: 1,
      plannedTarget: {
        sets: 3,
        repsMin: 8,
        repsMax: 10,
        weight: 60,
        weightUnit: "lb",
      },
    }, temporary.database, baseTime);
    const warmup = addWorkoutSet({
      operationId: "fixture-set-warmup",
      workoutExerciseId: exerciseResult.exercise.id,
      setOrder: 1,
      setType: "warmup",
      reps: 12,
      weight: 30,
      weightUnit: "lb",
    }, temporary.database, baseTime);
    const working = addWorkoutSet({
      operationId: "fixture-set-working",
      workoutExerciseId: exerciseResult.exercise.id,
      setOrder: 2,
      setType: "working",
      reps: 9,
      weight: 60,
      weightUnit: "lb",
      rpe: 9,
      rir: 1,
    }, temporary.database, baseTime);
    const corrected = correctWorkoutSet({
      setId: working.set.id,
      reps: 10,
      rpe: 8.5,
    }, temporary.database, new Date(baseTime.getTime() + 1_000));
    const completed = completeWorkoutSession({
      workoutSessionId: sessionResult.session.id,
      completedAt: new Date(baseTime.getTime() + 3_600_000)
        .toISOString(),
    }, temporary.database);
    const reloaded = getWorkoutSession(
      sessionResult.session.id,
      temporary.database,
    );

    assert.equal(warmup.set.setType, "warmup");
    assert.equal(warmup.set.rpe, null);
    assert.equal(warmup.set.rir, null);
    assert.equal(corrected.reps, 10);
    assert.equal(corrected.rpe, 8.5);
    assert.equal(completed.status, "completed");
    assert.equal(reloaded?.exercises.length, 1);
    assert.equal(
      reloaded?.exercises[0]?.exercise.canonicalName,
      "Incline Dumbbell Press",
    );
    assert.equal(reloaded?.exercises[0]?.sets.length, 2);
    assert.deepEqual(
      reloaded?.exercises[0]?.sets.map((set) => set.setOrder),
      [1, 2],
    );
    assert.equal("operationId" in completed, false);
    assert.equal("operationId" in completed.exercises[0]!, false);
    assert.equal("operationId" in completed.exercises[0]!.sets[0]!, false);
  } finally {
    temporary.close();
  }
});

test("performed sets represent bodyweight weighted timed distance carry and skipped work", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const session = createWorkoutSession({
      operationId: "fixture-session-edge-sets",
      performedAt: baseTime.toISOString(),
      workoutType: "mixed",
    }, temporary.database, baseTime);
    const exercise = addWorkoutExercise({
      operationId: "fixture-exercise-edge-sets",
      workoutSessionId: session.session.id,
      exerciseName: "Edge Case Exercise",
      exerciseOrder: 1,
    }, temporary.database, baseTime);
    const inputs = [
      { setOrder: 1, reps: 12 },
      {
        setOrder: 2,
        reps: 8,
        weight: 100,
        weightUnit: "lb" as const,
      },
      {
        setOrder: 3,
        setType: "timed" as const,
        durationSeconds: 60,
      },
      {
        setOrder: 4,
        distance: 400,
        distanceUnit: "m" as const,
      },
      {
        setOrder: 5,
        weight: 24,
        weightUnit: "kg" as const,
        distance: 40,
        distanceUnit: "m" as const,
      },
      {
        setOrder: 6,
        status: "skipped" as const,
      },
    ];

    for (const input of inputs) {
      addWorkoutSet({
        operationId: `fixture-edge-set-${input.setOrder}`,
        workoutExerciseId: exercise.exercise.id,
        ...input,
      }, temporary.database, baseTime);
    }

    const sets = getWorkoutSession(
      session.session.id,
      temporary.database,
    )?.exercises[0]?.sets;

    assert.equal(sets?.length, 6);
    assert.deepEqual(
      sets?.map((set) => ({
        status: set.status,
        reps: set.reps,
        weight: set.weight,
        weightUnit: set.weightUnit,
        durationSeconds: set.durationSeconds,
        distance: set.distance,
        distanceUnit: set.distanceUnit,
      })),
      [
        {
          status: "completed",
          reps: 12,
          weight: null,
          weightUnit: null,
          durationSeconds: null,
          distance: null,
          distanceUnit: null,
        },
        {
          status: "completed",
          reps: 8,
          weight: 100,
          weightUnit: "lb",
          durationSeconds: null,
          distance: null,
          distanceUnit: null,
        },
        {
          status: "completed",
          reps: null,
          weight: null,
          weightUnit: null,
          durationSeconds: 60,
          distance: null,
          distanceUnit: null,
        },
        {
          status: "completed",
          reps: null,
          weight: null,
          weightUnit: null,
          durationSeconds: null,
          distance: 400,
          distanceUnit: "m",
        },
        {
          status: "completed",
          reps: null,
          weight: 24,
          weightUnit: "kg",
          durationSeconds: null,
          distance: 40,
          distanceUnit: "m",
        },
        {
          status: "skipped",
          reps: null,
          weight: null,
          weightUnit: null,
          durationSeconds: null,
          distance: null,
          distanceUnit: null,
        },
      ],
    );
  } finally {
    temporary.close();
  }
});

test("session exercise and set operation IDs remain idempotent", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const [firstSession, secondSession] = await Promise.all([
      Promise.resolve().then(() => createWorkoutSession({
        operationId: "fixture-session-idempotent",
        workoutType: "upper",
      }, temporary.database, baseTime)),
      Promise.resolve().then(() => createWorkoutSession({
        operationId: "fixture-session-idempotent",
        workoutType: "legs",
      }, temporary.database, baseTime)),
    ]);
    const [firstExercise, secondExercise] = await Promise.all([
      Promise.resolve().then(() => addWorkoutExercise({
        operationId: "fixture-exercise-idempotent",
        workoutSessionId: firstSession.session.id,
        exerciseName: "Bench Press",
        exerciseOrder: 1,
      }, temporary.database, baseTime)),
      Promise.resolve().then(() => addWorkoutExercise({
        operationId: "fixture-exercise-idempotent",
        workoutSessionId: firstSession.session.id,
        exerciseName: "Different Name",
        exerciseOrder: 2,
      }, temporary.database, baseTime)),
    ]);
    const input = {
      operationId: "fixture-set-idempotent",
      workoutExerciseId: firstExercise.exercise.id,
      setOrder: 1,
      reps: 8,
      weight: 185,
      weightUnit: "lb" as const,
    };
    const [firstSet, secondSet] = await Promise.all([
      Promise.resolve().then(() =>
        addWorkoutSet(input, temporary.database, baseTime)),
      Promise.resolve().then(() =>
        addWorkoutSet(input, temporary.database, baseTime)),
    ]);

    assert.equal(firstSession.created, true);
    assert.equal(secondSession.created, false);
    assert.equal(firstSession.session.id, secondSession.session.id);
    assert.equal(firstExercise.created, true);
    assert.equal(secondExercise.created, false);
    assert.equal(firstExercise.exercise.id, secondExercise.exercise.id);
    assert.equal(firstSet.created, true);
    assert.equal(secondSet.created, false);
    assert.equal(firstSet.set.id, secondSet.set.id);
    assert.equal(
      temporary.database.select().from(workoutSessions).all().length,
      1,
    );
    assert.equal(
      temporary.database.select().from(workoutSessionExercises).all()
        .length,
      1,
    );
    assert.equal(
      temporary.database.select().from(workoutSets).all().length,
      1,
    );
  } finally {
    temporary.close();
  }
});

test("previous exercise performance is bounded and newest first", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    createExerciseIdentity({
      canonicalName: "Back Squat",
      aliases: ["Barbell Squat"],
    }, temporary.database, baseTime);

    for (let index = 0; index < 4; index += 1) {
      const performedAt = new Date(
        baseTime.getTime() + index * 86_400_000,
      );
      const session = createWorkoutSession({
        operationId: `fixture-history-session-${index}`,
        performedAt: performedAt.toISOString(),
        workoutType: "legs",
        readiness: 6 + index,
      }, temporary.database, performedAt);
      const exercise = addWorkoutExercise({
        operationId: `fixture-history-exercise-${index}`,
        workoutSessionId: session.session.id,
        exerciseName: "Barbell Squat",
        exerciseOrder: 1,
      }, temporary.database, performedAt);

      addWorkoutSet({
        operationId: `fixture-history-set-${index}`,
        workoutExerciseId: exercise.exercise.id,
        setOrder: 1,
        reps: 5 + index,
        weight: 185 + index * 5,
        weightUnit: "lb",
        rpe: 7 + index * 0.5,
      }, temporary.database, performedAt);
      completeWorkoutSession({
        workoutSessionId: session.session.id,
        completedAt: performedAt.toISOString(),
      }, temporary.database, performedAt);
    }

    const history = getPreviousExercisePerformance({
      exerciseName: "Back Squat",
      limit: 3,
    }, temporary.database);

    assert.equal(history?.performances.length, 3);
    assert.deepEqual(
      history?.performances.map((performance) =>
        performance.sets[0]?.weight),
      [200, 195, 190],
    );
    assert.equal(history?.exercise.canonicalName, "Back Squat");
  } finally {
    temporary.close();
  }
});

test("fitness contracts reject invalid ranges units fields and names", () => {
  assert.equal(addWorkoutSetInputSchema.safeParse({
    operationId: "fixture-invalid-reps",
    workoutExerciseId: "00000000-0000-4000-8000-000000000001",
    setOrder: 1,
    reps: 0,
  }).success, false);
  assert.equal(addWorkoutSetInputSchema.safeParse({
    operationId: "fixture-invalid-rpe",
    workoutExerciseId: "00000000-0000-4000-8000-000000000001",
    setOrder: 1,
    reps: 8,
    rpe: 11,
  }).success, false);
  assert.equal(addWorkoutSetInputSchema.safeParse({
    operationId: "fixture-invalid-rir",
    workoutExerciseId: "00000000-0000-4000-8000-000000000001",
    setOrder: 1,
    reps: 8,
    rir: -1,
  }).success, false);
  assert.equal(addWorkoutSetInputSchema.safeParse({
    operationId: "fixture-invalid-unit",
    workoutExerciseId: "00000000-0000-4000-8000-000000000001",
    setOrder: 1,
    reps: 8,
    weight: 100,
    weightUnit: "stone",
  }).success, false);
  assert.equal(addWorkoutSetInputSchema.safeParse({
    operationId: "fixture-missing-unit",
    workoutExerciseId: "00000000-0000-4000-8000-000000000001",
    setOrder: 1,
    reps: 8,
    weight: 100,
  }).success, false);
  assert.equal(createWorkoutSessionInputSchema.safeParse({
    operationId: "fixture-arbitrary-field",
    workoutType: "push",
    model: "client-controlled-model",
  }).success, false);
  assert.equal(exerciseCatalogInputSchema.safeParse({
    canonicalName: "x".repeat(201),
  }).success, false);
});

test("database constraints reject orphan normalized rows", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    assert.throws(() => {
      temporary.database.insert(workoutSets).values({
        id: "00000000-0000-4000-8000-000000000010",
        operationId: "fixture-orphan-set",
        workoutExerciseId: "00000000-0000-4000-8000-000000000011",
        setOrder: 1,
        setType: "working",
        status: "completed",
        reps: 5,
        createdAt: baseTime,
        updatedAt: baseTime,
      }).run();
    });

    assert.equal(
      temporary.database.select().from(workoutSets).where(
        eq(workoutSets.operationId, "fixture-orphan-set"),
      ).all().length,
      0,
    );
  } finally {
    temporary.close();
  }
});
