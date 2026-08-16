import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Worker } from "node:worker_threads";

import {
  exerciseCatalog,
  toolRuns,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
} from "../src/db/schema.js";
import { recordToolRun } from "../src/db/repository.js";
import {
  confirmWorkoutImport,
  createExerciseIdentity,
  parseWorkoutImport,
  startActiveWorkout,
} from "../src/fitness/index.js";
import {
  executeToolDefinition,
  type ToolAuditWriter,
} from "../src/tools/executor.js";
import {
  createWorkoutImportToolDefinitions,
} from "../src/tools/workoutImportTools.js";
import {
  createDefaultContextAssembler,
} from "../src/analysis/context/index.js";
import {
  canConfirmWorkoutImport,
  initialWorkoutImportState,
  workoutImportReducer,
} from "../../client/src/lib/workoutImport.js";
import {
  createTemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

const now = new Date("2026-08-12T16:00:00.000Z");
const completeNote = `Push
readiness 7
energy 8
energy after 6
soreness 3
sleep 7

Incline DB
w 40 x 10
70x9 @8
70 lb x 8 @RPE9
70x7 rir 2

Cable Fly
25kg x 12

Plank
timed 60 sec

Run
1 mi

right shoulder pain 2/10`;

function parserHarness(defaultWeightUnit: "lb" | "kg" = "lb") {
  const temporary = createTemporaryAnalysisDatabase();
  createExerciseIdentity({
    canonicalName: "Incline Dumbbell Press",
    aliases: ["Incline DB"],
  }, temporary.database, now);

  return {
    temporary,
    parse: (rawNote: string) => parseWorkoutImport(
      { rawNote },
      { database: temporary.database, defaultWeightUnit, now },
    ),
  };
}

test("parser handles session metadata exercise inheritance and supported set shorthand", () => {
  const harness = parserHarness();

  try {
    const preview = harness.parse(completeNote);
    const inclineSets = preview.exercises[0]?.sets;

    assert.equal(preview.session.workoutType, "push");
    assert.equal(preview.session.readiness, 7);
    assert.equal(preview.session.energyBefore, 8);
    assert.equal(preview.session.energyAfter, 6);
    assert.equal(preview.session.sorenessLevel, 3);
    assert.equal(preview.session.sleepQuality, 7);
    assert.equal(preview.session.painLevel, 2);
    assert.equal(preview.session.painNotes, "right shoulder");
    assert.equal(preview.exercises[0]?.canonicalName, "Incline Dumbbell Press");
    assert.deepEqual(inclineSets?.map((set) => ({
      order: set.setOrder,
      type: set.setType,
      weight: set.weight,
      unit: set.weightUnit,
      reps: set.reps,
      rpe: set.rpe,
      rir: set.rir,
    })), [
      { order: 1, type: "warmup", weight: 40, unit: "lb", reps: 10, rpe: null, rir: null },
      { order: 2, type: "working", weight: 70, unit: "lb", reps: 9, rpe: 8, rir: null },
      { order: 3, type: "working", weight: 70, unit: "lb", reps: 8, rpe: 9, rir: null },
      { order: 4, type: "working", weight: 70, unit: "lb", reps: 7, rpe: null, rir: 2 },
    ]);
    assert.deepEqual(preview.exercises[1]?.sets[0], {
      setOrder: 1,
      setType: "working",
      reps: 12,
      weight: 25,
      weightUnit: "kg",
      rpe: null,
      rir: null,
      durationSeconds: null,
      distance: null,
      distanceUnit: null,
    });
    assert.equal(preview.exercises[2]?.sets[0]?.durationSeconds, 60);
    assert.equal(preview.exercises[2]?.sets[0]?.setType, "timed");
    assert.equal(preview.exercises[3]?.sets[0]?.distance, 1);
    assert.equal(preview.exercises[3]?.sets[0]?.distanceUnit, "mi");
    assert.equal(preview.setCount, 7);
    assert.equal(preview.unresolvedCount, 0);
  } finally {
    harness.temporary.close();
  }
});

test("parser supports bodyweight distance whitespace variants and configured units", () => {
  const harness = parserHarness("kg");

  try {
    const preview = harness.parse(`Full Body
Pull Up
BW x 10
bodyweight x 8 @RPE8

Carry
70 x 9

Row
400 m`);

    assert.equal(preview.session.workoutType, "mixed");
    assert.equal(preview.session.sessionName, "Full Body");
    assert.equal(preview.exercises[0]?.sets[0]?.weight, null);
    assert.equal(preview.exercises[0]?.sets[0]?.reps, 10);
    assert.equal(preview.exercises[0]?.sets[1]?.rpe, 8);
    assert.equal(preview.exercises[1]?.sets[0]?.weightUnit, "kg");
    assert.equal(preview.exercises[2]?.sets[0]?.distance, 400);
    assert.equal(preview.exercises[2]?.sets[0]?.distanceUnit, "m");
  } finally {
    harness.temporary.close();
  }
});

test("parser preserves explicit supported set types without inferring them", () => {
  const harness = parserHarness();

  try {
    const preview = harness.parse(`Push
Fixture Press
working 70x9
backoff 60x12
drop 40x15
failure 30x18`);

    assert.deepEqual(
      preview.exercises[0]?.sets.map((set) => set.setType),
      ["working", "backoff", "drop", "failure"],
    );
  } finally {
    harness.temporary.close();
  }
});

test("explicit performed time and workout type override are deterministic", () => {
  const harness = parserHarness();
  const performedAt = "2026-08-10T18:30:00.000-04:00";

  try {
    const preview = parseWorkoutImport({
      rawNote: "Pull\nFixture Press\n70x9",
      performedAt,
      workoutTypeOverride: "upper",
    }, {
      database: harness.temporary.database,
      defaultWeightUnit: "lb",
      now,
    });

    assert.equal(preview.session.workoutType, "upper");
    assert.equal(
      preview.session.performedAt,
      new Date(performedAt).toISOString(),
    );
    assert.ok(preview.warnings.some(
      (item) => item.code === "TYPE_OVERRIDE_APPLIED",
    ));
  } finally {
    harness.temporary.close();
  }
});

test("ambiguity policy flags uncertainty incomplete sets and aggregate data", () => {
  const harness = parserHarness();

  try {
    const preview = harness.parse(`Push
Bench Press
around 8 reps
70 or 75 x 8
70x?
3 sets around 10
bench felt hard`);
    const codes = preview.ambiguities.map((item) => item.code);

    assert.equal(preview.setCount, 0);
    assert.ok(codes.includes("AMBIGUOUS_PERFORMANCE"));
    assert.ok(codes.includes("AGGREGATE_SET_DATA"));
    assert.ok(preview.warningCount >= 1);
    assert.ok(preview.unresolvedCount >= 4);
    assert.equal(preview.canConfirm, false);
  } finally {
    harness.temporary.close();
  }
});

test("preview resolves aliases surfaces unmatched names and has zero mutations", () => {
  const harness = parserHarness();

  try {
    const before = {
      catalog: harness.temporary.database.select().from(exerciseCatalog).all().length,
      sessions: harness.temporary.database.select().from(workoutSessions).all().length,
      exercises: harness.temporary.database.select().from(workoutSessionExercises).all().length,
      sets: harness.temporary.database.select().from(workoutSets).all().length,
    };
    const preview = harness.parse(`Push
Incline Dumbbell Press
70x9
Incline DB
65x10
Unmatched Fixture Machine
20x12`);
    const after = {
      catalog: harness.temporary.database.select().from(exerciseCatalog).all().length,
      sessions: harness.temporary.database.select().from(workoutSessions).all().length,
      exercises: harness.temporary.database.select().from(workoutSessionExercises).all().length,
      sets: harness.temporary.database.select().from(workoutSets).all().length,
    };

    assert.equal(preview.exercises[0]?.matched, true);
    assert.equal(preview.exercises[0]?.canonicalName, "Incline Dumbbell Press");
    assert.equal(preview.exercises[1]?.matched, true);
    assert.equal(preview.exercises[1]?.canonicalName, "Incline Dumbbell Press");
    assert.equal(preview.exercises[2]?.matched, false);
    assert.equal(preview.unmatchedExerciseCount, 1);
    assert.deepEqual(after, before);
    assert.equal(JSON.stringify(preview).includes("operationId"), false);
    assert.equal(JSON.stringify(preview).includes('"id"'), false);
  } finally {
    harness.temporary.close();
  }
});

test("strict parser input rejects oversized and server-controlled fields", () => {
  const harness = parserHarness();

  try {
    assert.throws(() => parseWorkoutImport({
      rawNote: "x".repeat(16_385),
    }, {
      database: harness.temporary.database,
      defaultWeightUnit: "lb",
      now,
    }));
    assert.throws(() => parseWorkoutImport({
      rawNote: "Push\nPress\n70x9",
      model: "not-allowed",
    } as never, {
      database: harness.temporary.database,
      defaultWeightUnit: "lb",
      now,
    }));
    const longLine = harness.parse(`Push\n${"x".repeat(501)}\n70x9`);

    assert.ok(longLine.validationErrors.some(
      (item) => item.code === "LINE_TOO_LONG",
    ));
    assert.equal(longLine.canConfirm, false);
  } finally {
    harness.temporary.close();
  }
});

test("confirmation reparses and atomically creates one completed normalized workout", () => {
  const harness = parserHarness();

  try {
    const result = confirmWorkoutImport({
      rawNote: completeNote,
      operationId: "workout-import-confirm-001",
      confirmUnmatchedExercises: true,
    }, {
      database: harness.temporary.database,
      configuration: { defaultWeightUnit: "lb" },
      now,
    });
    const session = harness.temporary.database.select()
      .from(workoutSessions).all()[0];

    assert.equal(result.duplicate, false);
    assert.equal(result.status, "completed");
    assert.equal(result.exerciseCount, 4);
    assert.equal(result.setCount, 7);
    assert.equal(session?.status, "completed");
    assert.equal(
      harness.temporary.database.select().from(exerciseCatalog).all()
        .some((row) => row.canonicalName === "Cable Fly"),
      true,
    );
  } finally {
    harness.temporary.close();
  }
});

test("confirmation blocks unresolved unmatched and active-workout conflicts without partial writes", () => {
  const harness = parserHarness();

  try {
    assert.throws(() => confirmWorkoutImport({
      rawNote: "Push\nUnknown Fixture Press\n70x9",
      operationId: "workout-import-unmatched-block",
      confirmUnmatchedExercises: false,
    }, {
      database: harness.temporary.database,
      configuration: { defaultWeightUnit: "lb" },
      now,
    }), /explicit creation confirmation/);
    assert.throws(() => confirmWorkoutImport({
      rawNote: "Push\nBench Press\n70x?",
      operationId: "workout-import-unresolved-block",
      confirmUnmatchedExercises: true,
    }, {
      database: harness.temporary.database,
      configuration: { defaultWeightUnit: "lb" },
      now,
    }), /unresolved/);

    startActiveWorkout({
      operationId: "workout-import-active-session",
      workoutType: "pull",
    }, harness.temporary.database, now);
    assert.throws(() => confirmWorkoutImport({
      rawNote: "Push\nUnknown Fixture Press\n70x9",
      operationId: "workout-import-active-block",
      confirmUnmatchedExercises: true,
    }, {
      database: harness.temporary.database,
      configuration: { defaultWeightUnit: "lb" },
      now,
    }), /active workout/);
    assert.equal(
      harness.temporary.database.select().from(workoutSessions).all().length,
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

test("duplicate confirmation is idempotent", () => {
  const harness = parserHarness();
  const input = {
    rawNote: "Push\nFixture Press\n70x9",
    operationId: "workout-import-idempotent",
    confirmUnmatchedExercises: true,
  };

  try {
    const first = confirmWorkoutImport(input, {
      database: harness.temporary.database,
      configuration: { defaultWeightUnit: "lb" },
      now,
    });
    const duplicate = confirmWorkoutImport(input, {
      database: harness.temporary.database,
      configuration: { defaultWeightUnit: "lb" },
      now,
    });

    assert.equal(first.duplicate, false);
    assert.equal(duplicate.duplicate, true);
    assert.equal(harness.temporary.database.select().from(workoutSessions).all().length, 1);
    assert.equal(harness.temporary.database.select().from(workoutSessionExercises).all().length, 1);
    assert.equal(harness.temporary.database.select().from(workoutSets).all().length, 1);
  } finally {
    harness.temporary.close();
  }
});

async function runImportWorker(databasePath: string, input: unknown) {
  const worker = new Worker(
    new URL("./support/workoutImportWorker.ts", import.meta.url),
    { workerData: { databasePath, input } },
  );

  return new Promise<Record<string, unknown>>((resolve, reject) => {
    worker.once("error", reject);
    worker.on("message", (message: Record<string, unknown>) => {
      if (message.kind === "ready") {
        worker.postMessage({ kind: "start" });
      } else if (message.kind === "result") {
        resolve(message.result as Record<string, unknown>);
      }
    });
  });
}

test("concurrent duplicate confirmation persists one complete import", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const input = {
    rawNote: "Push\nConcurrent Fixture Press\n70x9\n70x8",
    operationId: "workout-import-concurrent",
    confirmUnmatchedExercises: true,
  };

  try {
    const results = await Promise.all([
      runImportWorker(temporary.databasePath, input),
      runImportWorker(temporary.databasePath, input),
    ]);

    assert.ok(results.every((result) => result.ok === true));
    assert.deepEqual(results.map((result) => result.duplicate).sort(), [false, true]);
    assert.equal(temporary.database.select().from(workoutSessions).all().length, 1);
    assert.equal(temporary.database.select().from(workoutSessionExercises).all().length, 1);
    assert.equal(temporary.database.select().from(workoutSets).all().length, 2);
  } finally {
    temporary.close();
  }
});

test("tool audit excludes raw scratchpad operation IDs and workout details", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const audits: Parameters<ToolAuditWriter>[0][] = [];
  const definitions = createWorkoutImportToolDefinitions({
    database: temporary.database,
    configuration: { defaultWeightUnit: "lb" },
    now: () => now,
  });
  const writeAudit = ((input: Parameters<ToolAuditWriter>[0]) => {
    audits.push(input);
    return input;
  }) as ToolAuditWriter;
  const rawNote = "Push\nPrivate Fixture Press\n73x9 @8";

  try {
    await executeToolDefinition(
      definitions.parse_workout_import!,
      { rawNote },
      "client",
      writeAudit,
    );
    await executeToolDefinition(
      definitions.confirm_workout_import!,
      {
        rawNote,
        operationId: "private-import-operation",
        confirmUnmatchedExercises: true,
      },
      "client",
      writeAudit,
    );
    const serialized = JSON.stringify(audits);

    assert.equal(serialized.includes(rawNote), false);
    assert.equal(serialized.includes("Private Fixture Press"), false);
    assert.equal(serialized.includes("private-import-operation"), false);
    assert.equal(serialized.includes('"weight":73'), false);
    assert.equal(audits[1]?.approvalRequired, true);
  } finally {
    temporary.close();
  }
});

test("confirmed import appears in workout context without raw note or operation metadata", async () => {
  const harness = parserHarness();
  const rawNote = "Push\nContext Import Press\n70x9 @8";

  try {
    confirmWorkoutImport({
      rawNote,
      operationId: "context-import-private-operation",
      confirmUnmatchedExercises: true,
    }, {
      database: harness.temporary.database,
      configuration: { defaultWeightUnit: "lb" },
      now,
    });
    const context = await createDefaultContextAssembler({
      database: harness.temporary.database,
      now: () => now,
    }).assemble({
      operationId: "context-request-operation",
      request: "Inspect workout context.",
      analysisType: "analysis",
      domains: ["workouts"],
      webMode: "off",
    });
    const serialized = JSON.stringify(context);

    assert.ok(serialized.includes("Context Import Press"));
    assert.ok(serialized.includes('"reps":9'));
    assert.equal(serialized.includes(rawNote), false);
    assert.equal(serialized.includes("context-import-private-operation"), false);
    assert.equal(serialized.includes("rawNote"), false);
  } finally {
    harness.temporary.close();
  }
});

test("client import state enforces preview confirm reset success and error transitions", () => {
  const preview = {
    mode: "new_completed" as const,
    session: {
      workoutType: "push" as const,
      sessionName: null,
      performedAt: now.toISOString(),
      readiness: null,
      energyBefore: null,
      energyAfter: null,
      sorenessLevel: null,
      painLevel: null,
      sleepQuality: null,
      painNotes: null,
    },
    exercises: [],
    warnings: [],
    ambiguities: [],
    validationErrors: [],
    exerciseCount: 1,
    setCount: 1,
    unmatchedExerciseCount: 1,
    warningCount: 1,
    unresolvedCount: 0,
    canConfirm: true,
  };
  let state = workoutImportReducer(initialWorkoutImportState, {
    type: "edit",
    rawNote: "Push\nFixture Press\n70x9",
  });
  state = workoutImportReducer(state, { type: "parse_start" });
  state = workoutImportReducer(state, {
    type: "parse_success",
    preview,
    operationId: "client-import-operation",
  });

  assert.equal(canConfirmWorkoutImport(state), false);
  const edited = workoutImportReducer(state, {
    type: "edit",
    rawNote: "Push\nFixture Press\n70x8",
  });
  assert.equal(edited.preview, null);
  assert.equal(edited.operationId, null);
  assert.equal(canConfirmWorkoutImport({
    ...state,
    preview: { ...preview, canConfirm: false, unresolvedCount: 1 },
    confirmUnmatchedExercises: true,
  }), false);
  state = workoutImportReducer(state, {
    type: "set_confirm_unmatched",
    value: true,
  });
  assert.equal(canConfirmWorkoutImport(state), true);
  state = workoutImportReducer(state, { type: "confirm_start" });
  assert.equal(canConfirmWorkoutImport(state), false);
  state = workoutImportReducer(state, {
    type: "confirm_error",
    message: "Fixture failure",
  });
  assert.equal(state.error, "Fixture failure");
  state = workoutImportReducer(state, {
    type: "confirm_success",
    result: { ok: true, exerciseCount: 1, setCount: 1 },
  });
  assert.equal(state.success?.ok, true);
  assert.deepEqual(
    workoutImportReducer(state, { type: "reset" }),
    initialWorkoutImportState,
  );

  const panelSource = readFileSync(
    new URL(
      "../../client/src/components/WorkoutImportPanel.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  const realtimeBridgeSource = readFileSync(
    new URL(
      "../../client/src/lib/fitnessRealtimeTools.ts",
      import.meta.url,
    ),
    "utf8",
  );

  assert.ok(panelSource.includes("Parse and preview"));
  assert.ok(panelSource.includes("Confirm completed workout import"));
  assert.equal(panelSource.includes("dangerouslySetInnerHTML"), false);
  assert.equal(realtimeBridgeSource.includes("parse_workout_import"), false);
  assert.equal(realtimeBridgeSource.includes("confirm_workout_import"), false);
});

test("general tool audit persistence remains bounded for workout import", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const definitions = createWorkoutImportToolDefinitions({
    database: temporary.database,
    configuration: { defaultWeightUnit: "lb" },
    now: () => now,
  });

  try {
    await executeToolDefinition(
      definitions.parse_workout_import!,
      { rawNote: "Push\nAudit Fixture Press\n70x9" },
      "client",
      ((input) => recordToolRun(
        input,
        temporary.database,
      )) as ToolAuditWriter,
    );
    const persisted = temporary.database.select().from(toolRuns).all();
    const serialized = JSON.stringify(persisted);

    assert.equal(persisted.length, 1);
    assert.equal(serialized.includes("Audit Fixture Press"), false);
    assert.equal(serialized.includes("70x9"), false);
  } finally {
    temporary.close();
  }
});
