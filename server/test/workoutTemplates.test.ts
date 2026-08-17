import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Worker } from "node:worker_threads";

import { eq } from "drizzle-orm";

import {
  exerciseCatalog,
  toolRuns,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
  workoutTemplateExercises,
  workoutTemplateOperations,
  workoutTemplates,
} from "../src/db/schema.js";
import { recordToolRun } from "../src/db/repository.js";
import {
  addTemplateExercise,
  archiveWorkoutTemplate,
  completeActiveWorkout,
  confirmWorkoutImport,
  createExerciseIdentity,
  createWorkoutTemplate,
  getCurrentWorkout,
  getWorkoutSession,
  getWorkoutTemplate,
  listWorkoutTemplates,
  logSetInActiveWorkout,
  removeTemplateExercise,
  reorderTemplateExercises,
  startActiveWorkout,
  startWorkoutFromTemplate,
  templatePlannedTargetSchema,
  updateTemplateExercise,
  updateWorkoutTemplate,
  WorkoutTemplateError,
} from "../src/fitness/index.js";
import {
  createDefaultContextAssembler,
} from "../src/analysis/context/index.js";
import {
  executeToolDefinition,
  type ToolAuditWriter,
} from "../src/tools/executor.js";
import {
  createTemplateToolDefinitions,
} from "../src/tools/templateTools.js";
import {
  createTemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

const now = new Date("2026-08-16T12:00:00.000Z");

function createHarness() {
  const temporary = createTemporaryAnalysisDatabase();

  return {
    temporary,
    createPushTemplate: () => createWorkoutTemplate({
      operationId: "template-create-push-a",
      name: "Push A",
      workoutType: "push",
      notes: "Deterministic plan fixture.",
    }, temporary.database, now),
  };
}

function addFixtureExercise(
  database: ReturnType<typeof createTemporaryAnalysisDatabase>["database"],
  input: {
    operationId: string;
    templateName?: string;
    exerciseName: string;
    weight?: number;
    repsMin?: number;
    repsMax?: number;
    confirmExerciseCreation?: boolean;
  },
) {
  return addTemplateExercise({
    operationId: input.operationId,
    templateName: input.templateName ?? "Push A",
    exerciseName: input.exerciseName,
    plannedTarget: {
      setType: "working",
      sets: 3,
      repsMin: input.repsMin ?? 8,
      repsMax: input.repsMax ?? 10,
      ...(input.weight === undefined
        ? {}
        : { weight: input.weight, weightUnit: "lb" as const }),
    },
    confirmExerciseCreation: input.confirmExerciseCreation ?? false,
  }, database, now);
}

test("planned-target contract covers lifting duration and distance without arbitrary fields", () => {
  assert.equal(templatePlannedTargetSchema.safeParse({
    setType: "working",
    sets: 3,
    repsMin: 8,
    repsMax: 10,
    weight: 70,
    weightUnit: "lb",
    targetRpe: 8,
    targetRir: 2,
  }).success, true);
  assert.equal(templatePlannedTargetSchema.safeParse({
    setType: "timed",
    sets: 4,
    durationSeconds: 60,
  }).success, true);
  assert.equal(templatePlannedTargetSchema.safeParse({
    setType: "working",
    distance: 400,
    distanceUnit: "m",
  }).success, true);
  assert.equal(templatePlannedTargetSchema.safeParse({
    repsMin: 12,
    repsMax: 8,
  }).success, false);
  assert.equal(templatePlannedTargetSchema.safeParse({ weight: 70 }).success, false);
  assert.equal(templatePlannedTargetSchema.safeParse({ distance: 1 }).success, false);
  assert.equal(templatePlannedTargetSchema.safeParse({
    sets: 3,
    progression: "add 5 pounds next week",
  }).success, false);
  assert.equal(templatePlannedTargetSchema.safeParse({}).success, false);
});

test("template lifecycle is idempotent and archive-safe", () => {
  const harness = createHarness();

  try {
    const first = harness.createPushTemplate();
    const duplicate = harness.createPushTemplate();
    const active = listWorkoutTemplates({}, harness.temporary.database);

    assert.equal(first.duplicate, false);
    assert.equal(duplicate.duplicate, true);
    assert.equal(active.length, 1);
    assert.equal(active[0]?.name, "Push A");
    assert.equal(JSON.stringify(active).includes('"id"'), false);
    assert.equal(JSON.stringify(active).includes("operationId"), false);

    const updated = updateWorkoutTemplate({
      operationId: "template-update-push-a",
      templateName: "push-a",
      name: "Push Alpha",
      notes: null,
    }, harness.temporary.database, now);
    const updateDuplicate = updateWorkoutTemplate({
      operationId: "template-update-push-a",
      templateName: "push-a",
      name: "Push Alpha",
      notes: null,
    }, harness.temporary.database, now);

    assert.equal(updated.template.name, "Push Alpha");
    assert.equal(updateDuplicate.duplicate, true);
    assert.equal(getWorkoutTemplate(
      { templateName: "push alpha" },
      harness.temporary.database,
    )?.notes, null);

    const archived = archiveWorkoutTemplate({
      operationId: "template-archive-push-a",
      templateName: "Push Alpha",
    }, harness.temporary.database, now);
    const archiveDuplicate = archiveWorkoutTemplate({
      operationId: "template-archive-push-a",
      templateName: "Push Alpha",
    }, harness.temporary.database, now);

    assert.equal(archived.template.status, "archived");
    assert.equal(archiveDuplicate.duplicate, true);
    assert.equal(listWorkoutTemplates({}, harness.temporary.database).length, 0);
    assert.equal(listWorkoutTemplates(
      { includeArchived: true },
      harness.temporary.database,
    ).length, 1);
    assert.throws(() => startWorkoutFromTemplate({
      operationId: "template-start-archived",
      templateName: "Push Alpha",
    }, harness.temporary.database, now), (error) =>
      error instanceof WorkoutTemplateError &&
      error.code === "WORKOUT_TEMPLATE_ARCHIVED");
  } finally {
    harness.temporary.close();
  }
});

test("template exercises use stable identities aliases and deterministic edit order", () => {
  const harness = createHarness();

  try {
    harness.createPushTemplate();
    const incline = createExerciseIdentity({
      canonicalName: "Incline Dumbbell Press",
      aliases: ["Incline DB"],
    }, harness.temporary.database, now).exercise;
    createExerciseIdentity({
      canonicalName: "Cable Fly",
    }, harness.temporary.database, now);
    const addedIncline = addFixtureExercise(harness.temporary.database, {
      operationId: "template-add-incline",
      exerciseName: "incline-db",
      weight: 70,
    });
    const duplicateIncline = addFixtureExercise(harness.temporary.database, {
      operationId: "template-add-incline",
      exerciseName: "incline-db",
      weight: 70,
    });

    assert.equal(addedIncline.duplicate, false);
    assert.equal(duplicateIncline.duplicate, true);

    assert.throws(() => addFixtureExercise(harness.temporary.database, {
      operationId: "template-add-unmatched-blocked",
      exerciseName: "Fixture Machine Press",
      weight: 80,
    }), /explicit creation confirmation/);
    assert.equal(
      harness.temporary.database.select().from(exerciseCatalog).all().length,
      2,
    );

    addFixtureExercise(harness.temporary.database, {
      operationId: "template-add-cable",
      exerciseName: "Cable Fly",
    });
    addFixtureExercise(harness.temporary.database, {
      operationId: "template-add-created",
      exerciseName: "Fixture Machine Press",
      weight: 80,
      confirmExerciseCreation: true,
    });
    const rawIncline = harness.temporary.database.select()
      .from(workoutTemplateExercises)
      .where(eq(workoutTemplateExercises.exerciseId, incline.id))
      .all()[0];

    assert.ok(rawIncline);
    assert.equal(rawIncline.exerciseId, incline.id);
    assert.deepEqual(
      getWorkoutTemplate(
        { templateName: "Push A" },
        harness.temporary.database,
      )?.exercises.map((exercise) => exercise.exerciseName),
      ["Incline Dumbbell Press", "Cable Fly", "Fixture Machine Press"],
    );

    reorderTemplateExercises({
      operationId: "template-reorder-push-a",
      templateName: "Push A",
      orderedExerciseNames: [
        "Cable Fly",
        "Fixture Machine Press",
        "Incline DB",
      ],
    }, harness.temporary.database, now);
    const removed = removeTemplateExercise({
      operationId: "template-remove-machine",
      templateName: "Push A",
      exerciseName: "Fixture Machine Press",
    }, harness.temporary.database, now);

    assert.deepEqual(
      removed.template.exercises.map((exercise) => ({
        order: exercise.exerciseOrder,
        name: exercise.exerciseName,
      })),
      [
        { order: 1, name: "Cable Fly" },
        { order: 2, name: "Incline Dumbbell Press" },
      ],
    );
  } finally {
    harness.temporary.close();
  }
});

test("starting from a template snapshots planned targets separately from performed sets", () => {
  const harness = createHarness();

  try {
    harness.createPushTemplate();
    createExerciseIdentity({
      canonicalName: "Incline Dumbbell Press",
    }, harness.temporary.database, now);
    addFixtureExercise(harness.temporary.database, {
      operationId: "template-snapshot-add",
      exerciseName: "Incline Dumbbell Press",
      weight: 70,
    });
    const sourceTemplate = harness.temporary.database.select()
      .from(workoutTemplates)
      .all()[0];
    assert.ok(sourceTemplate);
    const first = startWorkoutFromTemplate({
      operationId: "template-snapshot-start-1",
      templateName: "Push A",
      readiness: 8,
    }, harness.temporary.database, now);
    const duplicateStart = startWorkoutFromTemplate({
      operationId: "template-snapshot-start-1",
      templateName: "Push A",
      readiness: 8,
    }, harness.temporary.database, now);

    assert.equal(first.duplicate, false);
    assert.equal(duplicateStart.duplicate, true);
    assert.equal(first.session.exercises[0]?.plannedTarget?.weight, 70);
    assert.deepEqual(first.session.exercises[0]?.sets, []);
    assert.equal(first.session.sessionName, "Push A");
    assert.equal(first.session.readiness, 8);

    logSetInActiveWorkout({
      operationId: "template-snapshot-set-1",
      reps: 9,
      weight: 70,
      weightUnit: "lb",
    }, { database: harness.temporary.database, now });
    const activeWithPerformance = getCurrentWorkout(
      harness.temporary.database,
    );

    assert.equal(
      activeWithPerformance?.exercises[0]?.plannedTarget?.weight,
      70,
    );
    assert.equal(activeWithPerformance?.exercises[0]?.sets[0]?.reps, 9);
    completeActiveWorkout({
      operationId: "template-snapshot-complete-1",
    }, harness.temporary.database, now);
    updateWorkoutTemplate({
      operationId: "template-snapshot-rename",
      templateName: "Push A",
      name: "Chest + Shoulders",
    }, harness.temporary.database, new Date("2026-08-16T12:30:00.000Z"));
    updateTemplateExercise({
      operationId: "template-snapshot-update-target",
      templateName: "Chest + Shoulders",
      exerciseName: "Incline Dumbbell Press",
      plannedTarget: {
        setType: "working",
        sets: 3,
        repsMin: 8,
        repsMax: 10,
        weight: 75,
        weightUnit: "lb",
      },
    }, harness.temporary.database, new Date("2026-08-16T13:00:00.000Z"));
    const second = startWorkoutFromTemplate({
      operationId: "template-snapshot-start-2",
      templateName: "Chest + Shoulders",
    }, harness.temporary.database, new Date("2026-08-17T12:00:00.000Z"));
    const firstPersisted = getWorkoutSession(
      first.session.id,
      harness.temporary.database,
    );

    assert.equal(firstPersisted?.exercises[0]?.plannedTarget?.weight, 70);
    assert.equal(firstPersisted?.sessionName, "Push A");
    assert.equal(firstPersisted?.sourceTemplateId, sourceTemplate.id);
    assert.equal(firstPersisted?.exercises[0]?.sets[0]?.weight, 70);
    assert.equal(firstPersisted?.exercises[0]?.sets[0]?.reps, 9);
    assert.equal(second.session.exercises[0]?.plannedTarget?.weight, 75);
    assert.equal(second.session.sessionName, "Chest + Shoulders");
    assert.equal(second.session.sourceTemplateId, sourceTemplate.id);
    assert.deepEqual(second.session.exercises[0]?.sets, []);

    const current = getCurrentWorkout(harness.temporary.database);
    assert.equal(current?.exercises[0]?.plannedTarget?.weight, 75);
    assert.deepEqual(current?.exercises[0]?.sets, []);
  } finally {
    harness.temporary.close();
  }
});

test("template start rolls back the whole workout if an exercise snapshot is invalid", () => {
  const harness = createHarness();

  try {
    harness.createPushTemplate();
    for (const [operationId, exerciseName] of [
      ["template-atomic-add-1", "Atomic Fixture Press"],
      ["template-atomic-add-2", "Atomic Fixture Fly"],
    ] as const) {
      createExerciseIdentity({ canonicalName: exerciseName },
        harness.temporary.database, now);
      addFixtureExercise(harness.temporary.database, {
        operationId,
        exerciseName,
      });
    }

    const secondExercise = harness.temporary.database.select()
      .from(workoutTemplateExercises)
      .where(eq(workoutTemplateExercises.exerciseOrder, 2))
      .all()[0];
    assert.ok(secondExercise);
    harness.temporary.database.$client.prepare(`
      UPDATE workout_template_exercises
      SET planned_target_json = ?
      WHERE id = ?
    `).run(
      JSON.stringify({ repsMin: 12, repsMax: 8 }),
      secondExercise.id,
    );

    assert.throws(() => startWorkoutFromTemplate({
      operationId: "template-atomic-start",
      templateName: "Push A",
    }, harness.temporary.database, now));
    assert.equal(
      harness.temporary.database.select().from(workoutSessions).all().length,
      0,
    );
    assert.equal(
      harness.temporary.database.select().from(workoutSessionExercises).all()
        .length,
      0,
    );
    assert.equal(
      harness.temporary.database.select().from(workoutTemplateOperations).all()
        .filter((operation) =>
          operation.operationId === "template-atomic-start").length,
      0,
    );
  } finally {
    harness.temporary.close();
  }
});

test("template removal and archive never alter historical workout snapshots", () => {
  const harness = createHarness();

  try {
    harness.createPushTemplate();
    createExerciseIdentity({
      canonicalName: "Historical Fixture Press",
    }, harness.temporary.database, now);
    addFixtureExercise(harness.temporary.database, {
      operationId: "template-history-add",
      exerciseName: "Historical Fixture Press",
      weight: 65,
    });
    const started = startWorkoutFromTemplate({
      operationId: "template-history-start",
      templateName: "Push A",
    }, harness.temporary.database, now);
    completeActiveWorkout({
      operationId: "template-history-complete",
    }, harness.temporary.database, now);
    removeTemplateExercise({
      operationId: "template-history-remove",
      templateName: "Push A",
      exerciseName: "Historical Fixture Press",
    }, harness.temporary.database, now);
    archiveWorkoutTemplate({
      operationId: "template-history-archive",
      templateName: "Push A",
    }, harness.temporary.database, now);
    const historical = getWorkoutSession(
      started.session.id,
      harness.temporary.database,
    );

    assert.equal(historical?.sessionName, "Push A");
    assert.equal(historical?.exercises.length, 1);
    assert.equal(historical?.exercises[0]?.plannedTarget?.weight, 65);
    assert.equal(
      harness.temporary.database.select().from(workoutSessionExercises).all()
        .length,
      1,
    );
  } finally {
    harness.temporary.close();
  }
});

test("template start obeys the single active workout rule and keeps ad-hoc workouts valid", () => {
  const harness = createHarness();

  try {
    harness.createPushTemplate();
    createExerciseIdentity({
      canonicalName: "Conflict Fixture Press",
    }, harness.temporary.database, now);
    addFixtureExercise(harness.temporary.database, {
      operationId: "template-conflict-add",
      exerciseName: "Conflict Fixture Press",
    });
    const adHoc = startActiveWorkout({
      operationId: "template-conflict-adhoc",
      workoutType: "pull",
    }, harness.temporary.database, now);

    assert.equal(adHoc.session.sessionName, null);
    assert.equal(adHoc.session.sourceTemplateId, null);
    assert.throws(() => startWorkoutFromTemplate({
      operationId: "template-conflict-start",
      templateName: "Push A",
    }, harness.temporary.database, now), (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "WORKOUT_ALREADY_ACTIVE");
    assert.equal(
      harness.temporary.database.select().from(workoutSessions).all().length,
      1,
    );
  } finally {
    harness.temporary.close();
  }
});

test("scratchpad imports retain null template provenance", () => {
  const harness = createHarness();

  try {
    confirmWorkoutImport({
      rawNote: "Push\nImported Provenance Press\n70x9",
      operationId: "template-provenance-import",
      confirmUnmatchedExercises: true,
    }, {
      database: harness.temporary.database,
      configuration: { defaultWeightUnit: "lb" },
      now,
    });
    const session = harness.temporary.database.select()
      .from(workoutSessions)
      .where(eq(workoutSessions.operationId, "template-provenance-import"))
      .all()[0];

    assert.ok(session);
    assert.equal(session.sourceTemplateId, null);
  } finally {
    harness.temporary.close();
  }
});

test("operation IDs reject conflicting payloads without duplicate mutations", () => {
  const harness = createHarness();

  try {
    harness.createPushTemplate();
    assert.throws(() => createWorkoutTemplate({
      operationId: "template-create-push-a",
      name: "Different Template",
      workoutType: "pull",
    }, harness.temporary.database, now), (error) =>
      error instanceof WorkoutTemplateError &&
      error.code === "WORKOUT_TEMPLATE_OPERATION_CONFLICT");
    assert.equal(
      harness.temporary.database.select().from(workoutTemplates).all().length,
      1,
    );
    assert.equal(
      harness.temporary.database.select().from(workoutTemplateOperations).all()
        .length,
      1,
    );
  } finally {
    harness.temporary.close();
  }
});

type WorkerResult = { ok: boolean; duplicate?: boolean; error?: string };
type TemplateWorkerAction =
  | "create"
  | "start"
  | "add"
  | "update_exercise"
  | "reorder"
  | "archive";

function prepareTemplateWorker(
  databasePath: string,
  action: TemplateWorkerAction,
  input: unknown,
) {
  const worker = new Worker(
    new URL("./support/workoutTemplateWorker.ts", import.meta.url),
    { workerData: { databasePath, action, input } },
  );

  let readyResolve: (() => void) | undefined;
  let readyReject: ((error: Error) => void) | undefined;
  let resultResolve: ((result: WorkerResult) => void) | undefined;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const result = new Promise<WorkerResult>((resolve) => {
    resultResolve = resolve;
  });

  worker.on("error", (error) => {
    readyReject?.(error);
    resultResolve?.({ ok: false, error: error.message });
  });
  worker.on("message", (message: {
    kind: string;
    result?: WorkerResult;
  }) => {
    if (message.kind === "ready") {
      readyResolve?.();
    } else if (message.kind === "result" && message.result) {
      resultResolve?.(message.result);
    }
  });

  return { worker, ready, result };
}

async function runConcurrentTemplateWorkers(
  databasePath: string,
  tasks: Array<{ action: TemplateWorkerAction; input: unknown }>,
) {
  const workers = tasks.map(({ action, input }) =>
    prepareTemplateWorker(databasePath, action, input));

  try {
    await Promise.all(workers.map(({ ready }) => ready));
    workers.forEach(({ worker }) => worker.postMessage({ kind: "start" }));
    return await Promise.all(workers.map(({ result }) => result));
  } finally {
    await Promise.all(workers.map(({ worker }) => worker.terminate()));
  }
}

function createTemplateWorker(
  databasePath: string,
  action: TemplateWorkerAction,
  input: unknown,
) {
  const prepared = prepareTemplateWorker(databasePath, action, input);

  return prepared.ready.then(() => {
    prepared.worker.postMessage({ kind: "start" });
    return prepared.result;
  });
}

test("concurrent duplicate template creation and start each persist once", async () => {
  const harness = createHarness();
  const createInput = {
    operationId: "template-concurrent-create",
    name: "Concurrent Push",
    workoutType: "push",
  };

  try {
    const created = await Promise.all([
      createTemplateWorker(harness.temporary.databasePath, "create", createInput),
      createTemplateWorker(harness.temporary.databasePath, "create", createInput),
    ]);

    assert.ok(created.every((result) => result.ok));
    assert.deepEqual(created.map((result) => result.duplicate).sort(), [false, true]);
    assert.equal(
      harness.temporary.database.select().from(workoutTemplates).all().length,
      1,
    );
    createExerciseIdentity({
      canonicalName: "Concurrent Template Press",
    }, harness.temporary.database, now);
    addFixtureExercise(harness.temporary.database, {
      operationId: "template-concurrent-add",
      templateName: "Concurrent Push",
      exerciseName: "Concurrent Template Press",
    });
    const startInput = {
      operationId: "template-concurrent-start",
      templateName: "Concurrent Push",
    };
    const started = await Promise.all([
      createTemplateWorker(harness.temporary.databasePath, "start", startInput),
      createTemplateWorker(harness.temporary.databasePath, "start", startInput),
    ]);

    assert.ok(started.every((result) => result.ok));
    assert.deepEqual(started.map((result) => result.duplicate).sort(), [false, true]);
    assert.equal(
      harness.temporary.database.select().from(workoutSessions).all().length,
      1,
    );
    assert.equal(
      harness.temporary.database.select().from(workoutSessionExercises).all()
        .length,
      1,
    );
    assert.equal(
      harness.temporary.database.select().from(workoutSets).all().length,
      0,
    );
  } finally {
    harness.temporary.close();
  }
});

test("concurrent separate exercise appends preserve unique contiguous order", async () => {
  const harness = createHarness();

  try {
    harness.createPushTemplate();
    for (const name of ["Concurrent Append Press", "Concurrent Append Fly"]) {
      createExerciseIdentity({ canonicalName: name },
        harness.temporary.database, now);
    }
    const results = await runConcurrentTemplateWorkers(
      harness.temporary.databasePath,
      [
        {
          action: "add",
          input: {
            operationId: "template-concurrent-append-press",
            templateName: "Push A",
            exerciseName: "Concurrent Append Press",
            plannedTarget: { sets: 3, repsMin: 8, repsMax: 10 },
          },
        },
        {
          action: "add",
          input: {
            operationId: "template-concurrent-append-fly",
            templateName: "Push A",
            exerciseName: "Concurrent Append Fly",
            plannedTarget: { sets: 3, repsMin: 10, repsMax: 15 },
          },
        },
      ],
    );
    const rows = harness.temporary.database.select()
      .from(workoutTemplateExercises)
      .all()
      .sort((left, right) => left.exerciseOrder - right.exerciseOrder);

    assert.ok(results.every((result) => result.ok));
    assert.deepEqual(rows.map((row) => row.exerciseOrder), [1, 2]);
    assert.equal(new Set(rows.map((row) => row.exerciseId)).size, 2);
  } finally {
    harness.temporary.close();
  }
});

test("reorder racing with a target edit remains complete and contiguous", async () => {
  const harness = createHarness();

  try {
    harness.createPushTemplate();
    for (const [operationId, name] of [
      ["template-race-add-press", "Race Fixture Press"],
      ["template-race-add-fly", "Race Fixture Fly"],
    ] as const) {
      createExerciseIdentity({ canonicalName: name },
        harness.temporary.database, now);
      addFixtureExercise(harness.temporary.database, {
        operationId,
        exerciseName: name,
        weight: 70,
      });
    }
    const results = await runConcurrentTemplateWorkers(
      harness.temporary.databasePath,
      [
        {
          action: "reorder",
          input: {
            operationId: "template-race-reorder",
            templateName: "Push A",
            orderedExerciseNames: [
              "Race Fixture Fly",
              "Race Fixture Press",
            ],
          },
        },
        {
          action: "update_exercise",
          input: {
            operationId: "template-race-update",
            templateName: "Push A",
            exerciseName: "Race Fixture Press",
            plannedTarget: {
              sets: 3,
              repsMin: 8,
              repsMax: 10,
              weight: 80,
              weightUnit: "lb",
            },
          },
        },
      ],
    );
    const template = getWorkoutTemplate(
      { templateName: "Push A" },
      harness.temporary.database,
    );

    assert.ok(results.every((result) => result.ok));
    assert.deepEqual(template?.exercises.map((exercise) => ({
      order: exercise.exerciseOrder,
      name: exercise.exerciseName,
    })), [
      { order: 1, name: "Race Fixture Fly" },
      { order: 2, name: "Race Fixture Press" },
    ]);
    assert.equal(
      template?.exercises.find((exercise) =>
        exercise.exerciseName === "Race Fixture Press")?.plannedTarget.weight,
      80,
    );
  } finally {
    harness.temporary.close();
  }
});

test("archive racing with start yields no partial workout", async () => {
  const harness = createHarness();

  try {
    harness.createPushTemplate();
    createExerciseIdentity({
      canonicalName: "Archive Race Press",
    }, harness.temporary.database, now);
    addFixtureExercise(harness.temporary.database, {
      operationId: "template-archive-race-add",
      exerciseName: "Archive Race Press",
      weight: 70,
    });
    const sourceTemplate = harness.temporary.database.select()
      .from(workoutTemplates).all()[0];
    assert.ok(sourceTemplate);
    const results = await runConcurrentTemplateWorkers(
      harness.temporary.databasePath,
      [
        {
          action: "archive",
          input: {
            operationId: "template-archive-race-archive",
            templateName: "Push A",
          },
        },
        {
          action: "start",
          input: {
            operationId: "template-archive-race-start",
            templateName: "Push A",
          },
        },
      ],
    );
    const sessions = harness.temporary.database.select()
      .from(workoutSessions).all();
    const sessionExercises = harness.temporary.database.select()
      .from(workoutSessionExercises).all();

    assert.ok(results.some((result) => result.ok));
    assert.equal(
      getWorkoutTemplate(
        { templateName: "Push A" },
        harness.temporary.database,
      )?.status,
      "archived",
    );
    assert.ok(sessions.length === 0 || sessions.length === 1);
    assert.equal(sessionExercises.length, sessions.length);
    assert.equal(
      harness.temporary.database.select().from(workoutSets).all().length,
      0,
    );
    if (sessions[0]) {
      assert.equal(sessions[0].sourceTemplateId, sourceTemplate.id);
      assert.equal(sessions[0].sessionName, "Push A");
    }
  } finally {
    harness.temporary.close();
  }
});

test("template tools keep audits compact and invoke no model path", async () => {
  const harness = createHarness();
  const definitions = createTemplateToolDefinitions({
    database: harness.temporary.database,
    now: () => now,
  });
  const audits: Parameters<ToolAuditWriter>[0][] = [];
  const writeAudit = ((input: Parameters<ToolAuditWriter>[0]) => {
    audits.push(input);
    return recordToolRun(input, harness.temporary.database);
  }) as ToolAuditWriter;
  const privateName = "Private Fixture Push";
  const privateNote = "PRIVATE_TEMPLATE_NOTE_FIXTURE";

  try {
    await executeToolDefinition(
      definitions.create_workout_template!,
      {
        operationId: "private-template-operation",
        name: privateName,
        workoutType: "push",
        notes: privateNote,
      },
      "voice",
      writeAudit,
    );
    const persistedAudit = harness.temporary.database.select()
      .from(toolRuns).all();
    const serializedAudit = JSON.stringify({ audits, persistedAudit });

    assert.equal(serializedAudit.includes(privateName), false);
    assert.equal(serializedAudit.includes(privateNote), false);
    assert.equal(serializedAudit.includes("private-template-operation"), false);
    assert.equal(serializedAudit.includes("plannedTarget"), false);

    const serverSource = readFileSync(
      new URL("../src/tools/templateTools.ts", import.meta.url),
      "utf8",
    );
    const clientSource = readFileSync(
      new URL("../../client/src/lib/templateRealtimeTools.ts", import.meta.url),
      "utf8",
    );
    const instructionsSource = readFileSync(
      new URL("../src/luna/instructions.ts", import.meta.url),
      "utf8",
    );

    for (const source of [serverSource, clientSource]) {
      assert.equal(source.includes("run_deep_analysis"), false);
      assert.equal(source.includes("responses.create"), false);
      assert.equal(source.includes("OPENAI_API_KEY"), false);
    }
    assert.ok(clientSource.includes("startWorkoutFromTemplateTool"));
    assert.ok(instructionsSource.includes('"Start Push A" uses start_workout_from_template'));
    assert.ok(instructionsSource.includes("Do not invent deadlines"));
  } finally {
    harness.temporary.close();
  }
});

test("workout context includes planned snapshots and performed sets without template internals", async () => {
  const harness = createHarness();

  try {
    harness.createPushTemplate();
    createExerciseIdentity({
      canonicalName: "Context Template Press",
    }, harness.temporary.database, now);
    addFixtureExercise(harness.temporary.database, {
      operationId: "template-context-add",
      exerciseName: "Context Template Press",
      weight: 70,
    });
    startWorkoutFromTemplate({
      operationId: "template-context-start",
      templateName: "Push A",
    }, harness.temporary.database, now);
    logSetInActiveWorkout({
      operationId: "template-context-set",
      reps: 9,
      weight: 70,
    }, { database: harness.temporary.database, now });
    completeActiveWorkout({
      operationId: "template-context-complete",
    }, harness.temporary.database, now);
    const context = await createDefaultContextAssembler({
      database: harness.temporary.database,
      now: () => now,
    }).assemble({
      operationId: "template-context-request",
      request: "Inspect the deterministic workout fixture.",
      analysisType: "analysis",
      domains: ["workouts"],
      webMode: "off",
    });
    const serialized = JSON.stringify(context);

    assert.ok(serialized.includes('"plannedTarget"'));
    assert.ok(serialized.includes('"weight":70'));
    assert.ok(serialized.includes('"reps":9'));
    assert.equal(serialized.includes("template-context-start"), false);
    assert.equal(serialized.includes("templateId"), false);
    assert.equal(serialized.includes("sourceTemplateId"), false);
    assert.equal(serialized.includes("operationId"), false);
    assert.equal(serialized.includes("rawTranscript"), false);
  } finally {
    harness.temporary.close();
  }
});
