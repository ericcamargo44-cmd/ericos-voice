import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Worker } from "node:worker_threads";

import {
  and,
  eq,
} from "drizzle-orm";

import {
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
  applyTemplateProgression,
  archiveWorkoutTemplate,
  createWorkoutTemplate,
  evaluateTemplateProgression,
  evaluateWholeTemplateProgression,
  getWorkoutTemplate,
  increaseRecommendationSchema,
  ProgressionError,
  removeTemplateExercise,
  resolveExerciseIdentity,
  setTemplateProgressionPolicy,
  startWorkoutFromTemplate,
  updateTemplateExercise,
  updateWorkoutTemplate,
  type IncreaseRecommendation,
} from "../src/fitness/index.js";
import {
  executeToolDefinition,
  type ToolAuditWriter,
} from "../src/tools/executor.js";
import {
  createProgressionToolDefinitions,
} from "../src/tools/progressionTools.js";
import {
  createTemporaryAnalysisDatabase,
  type TemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

const now = new Date("2026-08-16T12:00:00.000Z");
const defaultTarget = {
  setType: "working" as const,
  sets: 3,
  repsMin: 8,
  repsMax: 10,
  weight: 70,
  weightUnit: "lb" as const,
};
let fixtureSequence = 0;

function createHarness(
  options: {
    templateName?: string;
    exerciseName?: string;
    target?: typeof defaultTarget;
  } = {},
) {
  const temporary = createTemporaryAnalysisDatabase();
  const templateName = options.templateName ?? "Push A";
  const exerciseName = options.exerciseName ?? "Incline Fixture Press";

  createWorkoutTemplate({
    operationId: "progression-template-create",
    name: templateName,
    workoutType: "push",
  }, temporary.database, now);
  addTemplateExercise({
    operationId: "progression-template-add-exercise",
    templateName,
    exerciseName,
    plannedTarget: options.target ?? defaultTarget,
    confirmExerciseCreation: true,
  }, temporary.database, now);

  return { temporary, templateName, exerciseName };
}

function configurePolicy(
  harness: ReturnType<typeof createHarness>,
  operationId = "progression-policy-set",
  loadIncrement = 5,
) {
  return setTemplateProgressionPolicy({
    operationId,
    templateName: harness.templateName,
    exerciseName: harness.exerciseName,
    progressionPolicy: {
      strategy: "double_progression",
      loadIncrement,
    },
  }, harness.temporary.database, now);
}

type AttemptSet = {
  reps?: number | null;
  weight?: number | null;
  weightUnit?: "lb" | "kg" | null;
  setType?: "warmup" | "working" | "backoff";
  status?: "completed" | "skipped";
  rpe?: number | null;
};

function insertAttempt(
  temporary: TemporaryAnalysisDatabase,
  input: {
    templateName: string;
    exerciseName: string;
    plannedTarget?: typeof defaultTarget;
    sets: AttemptSet[];
    status?: "completed" | "cancelled" | "in_progress";
    sourceTemplateId?: string | null;
    sessionName?: string;
    performedAt?: Date;
  },
) {
  fixtureSequence += 1;
  const suffix = String(fixtureSequence).padStart(3, "0");
  const template = temporary.database.select().from(workoutTemplates)
    .where(eq(workoutTemplates.normalizedName,
      input.templateName.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()))
    .all()[0];
  assert.ok(template);
  const identity = resolveExerciseIdentity(
    input.exerciseName,
    temporary.database,
  );
  assert.ok(identity);
  const templateExercise = temporary.database.select()
    .from(workoutTemplateExercises)
    .where(and(
      eq(workoutTemplateExercises.templateId, template.id),
      eq(workoutTemplateExercises.exerciseId, identity.id),
    ))
    .all()[0];
  assert.ok(templateExercise);
  const performedAt = input.performedAt ??
    new Date(now.getTime() + fixtureSequence * 60_000);
  const sessionId = `progression-session-${suffix}`;
  const workoutExerciseId = `progression-session-exercise-${suffix}`;
  const status = input.status ?? "completed";

  temporary.database.insert(workoutSessions).values({
    id: sessionId,
    operationId: `progression-session-operation-${suffix}`,
    sourceTemplateId: input.sourceTemplateId === undefined
      ? template.id
      : input.sourceTemplateId,
    performedAt,
    workoutType: "push",
    sessionName: input.sessionName ?? input.templateName,
    status,
    source: "test",
    completedAt: status === "completed" ? performedAt : null,
    createdAt: performedAt,
    updatedAt: performedAt,
  }).run();
  temporary.database.insert(workoutSessionExercises).values({
    id: workoutExerciseId,
    operationId: `progression-session-exercise-operation-${suffix}`,
    workoutSessionId: sessionId,
    exerciseId: templateExercise.exerciseId,
    displayName: input.exerciseName,
    exerciseOrder: 1,
    plannedTarget: input.plannedTarget ?? defaultTarget,
    createdAt: performedAt,
    updatedAt: performedAt,
  }).run();
  if (input.sets.length > 0) {
    temporary.database.insert(workoutSets).values(
      input.sets.map((set, index) => ({
        id: `progression-set-${suffix}-${index + 1}`,
        operationId: `progression-set-operation-${suffix}-${index + 1}`,
        workoutExerciseId,
        setOrder: index + 1,
        setType: set.setType ?? "working",
        status: set.status ?? "completed",
        reps: set.reps === undefined ? 10 : set.reps,
        weight: set.weight === undefined ? 70 : set.weight,
        weightUnit: set.weightUnit === undefined ? "lb" : set.weightUnit,
        rpe: set.rpe ?? null,
        performedAt,
        createdAt: performedAt,
        updatedAt: performedAt,
      })),
    ).run();
  }

  return { sessionId, workoutExerciseId, template, templateExercise };
}

function expectedIncrease(
  recommendation: ReturnType<typeof evaluateTemplateProgression>,
): IncreaseRecommendation {
  assert.equal(recommendation.decision, "INCREASE");
  assert.ok(recommendation.proposedTarget);
  assert.ok(recommendation.latestAttempt);
  assert.ok(recommendation.policy);

  return increaseRecommendationSchema.parse({
    decision: recommendation.decision,
    reasonCode: recommendation.reasonCode,
    currentTarget: recommendation.currentTarget,
    policy: recommendation.policy,
    proposedTarget: recommendation.proposedTarget,
    latestAttempt: recommendation.latestAttempt,
  });
}

test("policy configuration is explicit idempotent and visible on the template", () => {
  const harness = createHarness();

  try {
    const unconfigured = evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);
    const first = configurePolicy(harness);
    const duplicate = configurePolicy(harness);
    const template = getWorkoutTemplate(
      { templateName: harness.templateName },
      harness.temporary.database,
    );

    assert.equal(unconfigured.decision, "PROGRESSION_NOT_CONFIGURED");
    assert.equal(first.changed, true);
    assert.equal(duplicate.duplicate, true);
    assert.deepEqual(template?.exercises[0]?.progressionPolicy, {
      strategy: "double_progression",
      loadIncrement: 5,
    });
    assert.throws(() => setTemplateProgressionPolicy({
      operationId: "progression-policy-set",
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      progressionPolicy: {
        strategy: "double_progression",
        loadIncrement: 2.5,
      },
    }, harness.temporary.database, now), (error) =>
      error instanceof ProgressionError &&
      error.code === "PROGRESSION_OPERATION_CONFLICT");
  } finally {
    harness.temporary.close();
  }
});

test("history uses stable template and exercise lineage across rename", () => {
  const harness = createHarness();

  try {
    configurePolicy(harness);
    createWorkoutTemplate({
      operationId: "progression-unrelated-template",
      name: "Unrelated Push",
      workoutType: "push",
    }, harness.temporary.database, now);
    const unrelated = harness.temporary.database.select()
      .from(workoutTemplates)
      .where(eq(workoutTemplates.normalizedName, "unrelated push"))
      .all()[0];
    assert.ok(unrelated);
    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      sourceTemplateId: unrelated.id,
      sessionName: harness.templateName,
      sets: [{}, {}, {}],
    });
    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      sourceTemplateId: null,
      sessionName: harness.templateName,
      sets: [{}, {}, {}],
    });
    assert.equal(evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database).decision, "INSUFFICIENT_HISTORY");

    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      sets: [{}, {}, {}],
    });
    updateWorkoutTemplate({
      operationId: "progression-template-rename",
      templateName: harness.templateName,
      name: "Chest + Shoulders",
    }, harness.temporary.database, now);
    const renamed = evaluateTemplateProgression({
      templateName: "Chest + Shoulders",
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);

    assert.equal(renamed.decision, "INCREASE");
    assert.equal(renamed.completedLineageSessionCount, 1);
    assert.equal(JSON.stringify(renamed).includes('"id"'), false);
  } finally {
    harness.temporary.close();
  }
});

test("current-target matching rejects old load rep-range and set-count history", () => {
  const harness = createHarness();

  try {
    configurePolicy(harness);
    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      plannedTarget: { ...defaultTarget, weight: 65 },
      sets: [{ weight: 65 }, { weight: 65 }, { weight: 65 }],
    });
    assert.equal(evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database).decision,
    "AWAITING_ATTEMPT_AT_CURRENT_TARGET");

    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      sets: [{}, {}, {}],
    });
    updateTemplateExercise({
      operationId: "progression-rep-range-edit",
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      plannedTarget: { ...defaultTarget, repsMin: 6, repsMax: 8 },
    }, harness.temporary.database, now);
    assert.equal(evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database).decision,
    "AWAITING_ATTEMPT_AT_CURRENT_TARGET");

    updateTemplateExercise({
      operationId: "progression-set-count-edit",
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      plannedTarget: { ...defaultTarget, sets: 4 },
    }, harness.temporary.database, now);
    assert.equal(evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database).decision,
    "AWAITING_ATTEMPT_AT_CURRENT_TARGET");
  } finally {
    harness.temporary.close();
  }
});

test("completed target-type sets are exact while warmups are ignored", () => {
  const harness = createHarness();

  try {
    configurePolicy(harness);
    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      status: "cancelled",
      sets: [{}, {}, {}],
    });
    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      status: "in_progress",
      sets: [{}, {}, {}],
    });
    assert.equal(evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database).decision, "INSUFFICIENT_HISTORY");

    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      sets: [
        { reps: 5, weight: 30, setType: "warmup" },
        {},
        {},
        {},
      ],
    });
    const recommendation = evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);

    assert.equal(recommendation.decision, "INCREASE");
    assert.equal(recommendation.latestAttempt?.targetSets.length, 3);

    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      sets: [{}, {}, {}, {}],
    });
    assert.equal(evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database).reasonCode, "target_set_count_mismatch");
  } finally {
    harness.temporary.close();
  }
});

test("evaluation is side-effect free and explicit apply snapshots only future starts", () => {
  const harness = createHarness();

  try {
    configurePolicy(harness);
    const historical = insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      sets: [{}, {}, {}],
    });
    const operationsBefore = harness.temporary.database.select()
      .from(workoutTemplateOperations).all().length;
    const recommendation = evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);
    const operationsAfterEvaluation = harness.temporary.database.select()
      .from(workoutTemplateOperations).all().length;
    const expected = expectedIncrease(recommendation);
    const applied = applyTemplateProgression({
      operationId: "progression-apply-70-to-75",
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      expectedRecommendation: expected,
    }, harness.temporary.database, now);
    const duplicate = applyTemplateProgression({
      operationId: "progression-apply-70-to-75",
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      expectedRecommendation: expected,
    }, harness.temporary.database, now);
    const historicalSnapshot = harness.temporary.database.select()
      .from(workoutSessionExercises)
      .where(eq(workoutSessionExercises.id, historical.workoutExerciseId))
      .all()[0];
    const afterApply = evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);

    assert.equal(operationsAfterEvaluation, operationsBefore);
    assert.equal(applied.changed, true);
    assert.equal(duplicate.duplicate, true);
    assert.equal(applied.postApplyRecommendation?.decision,
      "AWAITING_ATTEMPT_AT_CURRENT_TARGET");
    assert.equal(afterApply.decision, "AWAITING_ATTEMPT_AT_CURRENT_TARGET");
    assert.equal(
      (historicalSnapshot?.plannedTarget as { weight: number }).weight,
      70,
    );
    assert.equal(getWorkoutTemplate(
      { templateName: harness.templateName },
      harness.temporary.database,
    )?.exercises[0]?.plannedTarget.weight, 75);

    const started = startWorkoutFromTemplate({
      operationId: "progression-future-template-start",
      templateName: harness.templateName,
    }, harness.temporary.database, new Date("2026-08-17T12:00:00.000Z"));
    assert.equal(started.session.exercises[0]?.plannedTarget?.weight, 75);
    assert.throws(() => applyTemplateProgression({
      operationId: "progression-apply-70-to-75",
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      expectedRecommendation: {
        ...expected,
        proposedTarget: { ...expected.proposedTarget, weight: 80 },
      },
    }, harness.temporary.database, now), (error) =>
      error instanceof ProgressionError &&
      error.code === "PROGRESSION_OPERATION_CONFLICT");
  } finally {
    harness.temporary.close();
  }
});

test("manual edits newer attempts and archive make old recommendations stale", () => {
  for (const mutation of ["manual_edit", "new_attempt", "archive"] as const) {
    const harness = createHarness();

    try {
      configurePolicy(harness);
      insertAttempt(harness.temporary, {
        templateName: harness.templateName,
        exerciseName: harness.exerciseName,
        sets: [{}, {}, {}],
      });
      const expected = expectedIncrease(evaluateTemplateProgression({
        templateName: harness.templateName,
        exerciseName: harness.exerciseName,
      }, harness.temporary.database));

      if (mutation === "manual_edit") {
        updateTemplateExercise({
          operationId: "progression-manual-target-edit",
          templateName: harness.templateName,
          exerciseName: harness.exerciseName,
          plannedTarget: { ...defaultTarget, weight: 72.5 },
        }, harness.temporary.database, now);
      } else if (mutation === "new_attempt") {
        insertAttempt(harness.temporary, {
          templateName: harness.templateName,
          exerciseName: harness.exerciseName,
          sets: [{ reps: 10 }, { reps: 9 }, { reps: 8 }],
          performedAt: new Date("2026-08-18T12:00:00.000Z"),
        });
      } else {
        archiveWorkoutTemplate({
          operationId: "progression-archive-before-apply",
          templateName: harness.templateName,
        }, harness.temporary.database, now);
      }

      assert.throws(() => applyTemplateProgression({
        operationId: `progression-stale-${mutation}`,
        templateName: harness.templateName,
        exerciseName: harness.exerciseName,
        expectedRecommendation: expected,
      }, harness.temporary.database, now), (error) =>
        error instanceof ProgressionError &&
        (error.code === "PROGRESSION_STALE" ||
          error.code === "PROGRESSION_TEMPLATE_ARCHIVED"));
    } finally {
      harness.temporary.close();
    }
  }
});

test("exercise removal preserves history while re-add uses the new current target", () => {
  const harness = createHarness();

  try {
    configurePolicy(harness);
    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      sets: [{}, {}, {}],
    });
    const historicalSessionCount = harness.temporary.database.select()
      .from(workoutSessions).all().length;

    removeTemplateExercise({
      operationId: "progression-remove-exercise",
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database, now);
    addTemplateExercise({
      operationId: "progression-readd-exercise",
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      plannedTarget: { ...defaultTarget, weight: 75 },
    }, harness.temporary.database, now);
    configurePolicy(harness, "progression-readd-policy");
    const recommendation = evaluateTemplateProgression({
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
    }, harness.temporary.database);

    assert.equal(recommendation.completedLineageSessionCount, 1);
    assert.equal(
      recommendation.decision,
      "AWAITING_ATTEMPT_AT_CURRENT_TARGET",
    );
    assert.equal(harness.temporary.database.select()
      .from(workoutSessions).all().length, historicalSessionCount);
  } finally {
    harness.temporary.close();
  }
});

type WorkerResult = { ok: boolean; duplicate?: boolean; error?: string };

function prepareProgressionWorker(databasePath: string, input: unknown) {
  const worker = new Worker(
    new URL("./support/progressionWorker.ts", import.meta.url),
    { workerData: { databasePath, input } },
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
  worker.on("message", (message: { kind: string; result?: WorkerResult }) => {
    if (message.kind === "ready") {
      readyResolve?.();
    } else if (message.kind === "result" && message.result) {
      resultResolve?.(message.result);
    }
  });

  return { worker, ready, result };
}

test("concurrent duplicate apply advances the target exactly once", async () => {
  const harness = createHarness();

  try {
    configurePolicy(harness);
    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      sets: [{}, {}, {}],
    });
    const input = {
      operationId: "progression-concurrent-apply",
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      expectedRecommendation: expectedIncrease(evaluateTemplateProgression({
        templateName: harness.templateName,
        exerciseName: harness.exerciseName,
      }, harness.temporary.database)),
    };
    const workers = [
      prepareProgressionWorker(harness.temporary.databasePath, input),
      prepareProgressionWorker(harness.temporary.databasePath, input),
    ];

    try {
      await Promise.all(workers.map(({ ready }) => ready));
      workers.forEach(({ worker }) => worker.postMessage({ kind: "start" }));
      const results = await Promise.all(workers.map(({ result }) => result));

      assert.ok(results.every((result) => result.ok));
      assert.deepEqual(results.map((result) => result.duplicate).sort(),
        [false, true]);
      assert.equal(getWorkoutTemplate(
        { templateName: harness.templateName },
        harness.temporary.database,
      )?.exercises[0]?.plannedTarget.weight, 75);
      assert.equal(harness.temporary.database.select()
        .from(workoutTemplateOperations)
        .where(eq(
          workoutTemplateOperations.operationId,
          "progression-concurrent-apply",
        )).all().length, 1);
    } finally {
      await Promise.all(workers.map(({ worker }) => worker.terminate()));
    }
  } finally {
    harness.temporary.close();
  }
});

test("whole-template evaluation is bounded and has no global score", () => {
  const harness = createHarness();

  try {
    configurePolicy(harness);
    addTemplateExercise({
      operationId: "progression-add-second-exercise",
      templateName: harness.templateName,
      exerciseName: "Cable Fly Fixture",
      plannedTarget: { ...defaultTarget, weight: 30 },
      confirmExerciseCreation: true,
    }, harness.temporary.database, now);
    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      sets: [{}, {}, {}],
    });
    const whole = evaluateWholeTemplateProgression({
      templateName: harness.templateName,
      limit: 1,
    }, harness.temporary.database);
    const serialized = JSON.stringify(whole);

    assert.equal(whole.evaluatedCount, 1);
    assert.equal(whole.truncated, true);
    assert.equal(whole.recommendations[0]?.decision, "INCREASE");
    assert.equal(serialized.includes("score"), false);
    assert.equal(serialized.includes('"id"'), false);
    assert.equal(serialized.includes("operationId"), false);
  } finally {
    harness.temporary.close();
  }
});

test("progression tools audit compact metadata and routing stays local", async () => {
  const harness = createHarness({ exerciseName: "Private Progression Press" });
  const definitions = createProgressionToolDefinitions({
    database: harness.temporary.database,
    now: () => now,
  });
  const audits: Parameters<ToolAuditWriter>[0][] = [];
  const writeAudit = ((input: Parameters<ToolAuditWriter>[0]) => {
    audits.push(input);
    return recordToolRun(input, harness.temporary.database);
  }) as ToolAuditWriter;

  try {
    await executeToolDefinition(
      definitions.set_template_progression_policy!,
      {
        operationId: "private-progression-operation",
        templateName: harness.templateName,
        exerciseName: harness.exerciseName,
        progressionPolicy: {
          strategy: "double_progression",
          loadIncrement: 5,
        },
      },
      "voice",
      writeAudit,
    );
    insertAttempt(harness.temporary, {
      templateName: harness.templateName,
      exerciseName: harness.exerciseName,
      sets: [{ rpe: 9 }, { rpe: 9 }, { rpe: 9 }],
    });
    await executeToolDefinition(
      definitions.evaluate_template_progression!,
      {
        templateName: harness.templateName,
        exerciseName: harness.exerciseName,
      },
      "voice",
      writeAudit,
    );
    const persistedAudit = harness.temporary.database.select()
      .from(toolRuns).all();
    const serializedAudit = JSON.stringify({ audits, persistedAudit });

    assert.equal(serializedAudit.includes(harness.templateName), false);
    assert.equal(serializedAudit.includes(harness.exerciseName), false);
    assert.equal(serializedAudit.includes("private-progression-operation"), false);
    assert.equal(serializedAudit.includes("targetSets"), false);
    assert.equal(serializedAudit.includes("plannedTarget"), false);

    const instructionsSource = readFileSync(
      new URL("../src/luna/instructions.ts", import.meta.url),
      "utf8",
    );
    const serverSource = readFileSync(
      new URL("../src/tools/progressionTools.ts", import.meta.url),
      "utf8",
    );
    const combined = `${serverSource}\n${readFileSync(
      new URL("../src/fitness/progressionService.ts", import.meta.url),
      "utf8",
    )}`;

    assert.ok(instructionsSource.includes('"Did I earn 75?"'));
    assert.ok(instructionsSource.includes('"Why has incline stalled?"'));
    assert.ok(instructionsSource.includes("evaluate_template_progression"));
    assert.ok(instructionsSource.includes("apply_template_progression"));
    assert.equal(/openai|responses\.create|runDeepAnalysis/i.test(combined), false);
  } finally {
    harness.temporary.close();
  }
});
