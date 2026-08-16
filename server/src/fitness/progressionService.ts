import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  and,
  asc,
  desc,
  eq,
} from "drizzle-orm";

import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import {
  exerciseCatalog,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
  workoutTemplateExercises,
  workoutTemplateOperations,
  workoutTemplates,
} from "../db/schema.js";
import {
  plannedExerciseTargetSchema,
} from "./contracts.js";
import {
  evaluateProgression,
  progressionTargetsMatch,
  type ProgressionEvaluation,
} from "./progressionEngine.js";
import {
  applyTemplateProgressionInputSchema,
  evaluateTemplateProgressionInputSchema,
  evaluateWholeTemplateProgressionInputSchema,
  increaseRecommendationSchema,
  progressionAttemptSchema,
  progressionPolicySchema,
  setTemplateProgressionPolicyInputSchema,
  type ApplyTemplateProgressionInput,
  type EvaluateTemplateProgressionInput,
  type EvaluateWholeTemplateProgressionInput,
  type IncreaseRecommendation,
  type SetTemplateProgressionPolicyInput,
} from "./progressionContracts.js";
import {
  resolveExerciseIdentity,
} from "./repository.js";
import {
  normalizeWorkoutTemplateName,
} from "./templateContracts.js";

export type ProgressionErrorCode =
  | "PROGRESSION_TEMPLATE_NOT_FOUND"
  | "PROGRESSION_TEMPLATE_ARCHIVED"
  | "PROGRESSION_EXERCISE_NOT_FOUND"
  | "PROGRESSION_OPERATION_CONFLICT"
  | "PROGRESSION_STALE";

export class ProgressionError extends Error {
  readonly code: ProgressionErrorCode;

  constructor(code: ProgressionErrorCode, message: string) {
    super(message);
    this.name = "ProgressionError";
    this.code = code;
  }
}

type DatabaseReader = Pick<EricOSDatabase, "select">;

function operationHash(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex");
}

function findOperation(operationId: string, database: DatabaseReader) {
  return database.select()
    .from(workoutTemplateOperations)
    .where(eq(workoutTemplateOperations.operationId, operationId))
    .limit(1)
    .all()[0] ?? null;
}

function existingOperation(
  operationId: string,
  operationType: string,
  requestHash: string,
  database: DatabaseReader,
) {
  const existing = findOperation(operationId, database);

  if (!existing) {
    return null;
  }

  if (existing.operationType !== operationType ||
      existing.requestHash !== requestHash) {
    throw new ProgressionError(
      "PROGRESSION_OPERATION_CONFLICT",
      "The progression operation ID was already used for different input.",
    );
  }

  return existing;
}

function recordOperation(
  input: {
    operationId: string;
    operationType: string;
    requestHash: string;
    templateId: string;
  },
  database: EricOSDatabase,
  now: Date,
) {
  database.insert(workoutTemplateOperations).values({
    ...input,
    createdAt: now,
  }).run();
}

function findTemplateByName(name: string, database: DatabaseReader) {
  return database.select()
    .from(workoutTemplates)
    .where(eq(
      workoutTemplates.normalizedName,
      normalizeWorkoutTemplateName(name),
    ))
    .limit(1)
    .all()[0] ?? null;
}

function requireTemplate(
  name: string,
  includeArchived: boolean,
  database: DatabaseReader,
) {
  const template = findTemplateByName(name, database);

  if (!template) {
    throw new ProgressionError(
      "PROGRESSION_TEMPLATE_NOT_FOUND",
      "The workout template was not found.",
    );
  }

  if (template.status === "archived" && !includeArchived) {
    throw new ProgressionError(
      "PROGRESSION_TEMPLATE_ARCHIVED",
      "Archived workout templates cannot receive normal progression actions.",
    );
  }

  return template;
}

function findTemplateExercise(
  templateId: string,
  exerciseName: string,
  database: EricOSDatabase,
) {
  const identity = resolveExerciseIdentity(exerciseName, database);

  if (!identity) {
    return null;
  }

  return database.select({
    id: workoutTemplateExercises.id,
    exerciseId: workoutTemplateExercises.exerciseId,
    canonicalName: exerciseCatalog.canonicalName,
    plannedTarget: workoutTemplateExercises.plannedTarget,
    progressionPolicy: workoutTemplateExercises.progressionPolicy,
  })
    .from(workoutTemplateExercises)
    .innerJoin(
      exerciseCatalog,
      eq(workoutTemplateExercises.exerciseId, exerciseCatalog.id),
    )
    .where(and(
      eq(workoutTemplateExercises.templateId, templateId),
      eq(workoutTemplateExercises.exerciseId, identity.id),
    ))
    .limit(1)
    .all()[0] ?? null;
}

function requireTemplateExercise(
  templateId: string,
  exerciseName: string,
  database: EricOSDatabase,
) {
  const exercise = findTemplateExercise(templateId, exerciseName, database);

  if (!exercise) {
    throw new ProgressionError(
      "PROGRESSION_EXERCISE_NOT_FOUND",
      "The exercise is not in that workout template.",
    );
  }

  return exercise;
}

function loadLatestMatchingAttempt(
  input: {
    templateId: string;
    exerciseId: string;
    currentTarget: ReturnType<typeof plannedExerciseTargetSchema.parse>;
    historyLimit: number;
  },
  database: EricOSDatabase,
) {
  const history = database.select({
    workoutExerciseId: workoutSessionExercises.id,
    performedAt: workoutSessions.performedAt,
    plannedTarget: workoutSessionExercises.plannedTarget,
  })
    .from(workoutSessionExercises)
    .innerJoin(
      workoutSessions,
      eq(workoutSessionExercises.workoutSessionId, workoutSessions.id),
    )
    .where(and(
      eq(workoutSessions.sourceTemplateId, input.templateId),
      eq(workoutSessions.status, "completed"),
      eq(workoutSessionExercises.exerciseId, input.exerciseId),
    ))
    .orderBy(
      desc(workoutSessions.performedAt),
      desc(workoutSessions.completedAt),
      desc(workoutSessions.createdAt),
    )
    .limit(input.historyLimit)
    .all();
  const matching = history.find((row) => progressionTargetsMatch(
    plannedExerciseTargetSchema.nullable().parse(row.plannedTarget),
    input.currentTarget,
  ));

  if (!matching) {
    return {
      completedLineageSessionCount: history.length,
      latestMatchingAttempt: undefined,
    };
  }

  const setType = input.currentTarget.setType ?? "working";
  const targetSetLimit = Math.min((input.currentTarget.sets ?? 100) + 1, 101);
  const targetSets = database.select({
    setOrder: workoutSets.setOrder,
    setType: workoutSets.setType,
    status: workoutSets.status,
    reps: workoutSets.reps,
    weight: workoutSets.weight,
    weightUnit: workoutSets.weightUnit,
    rpe: workoutSets.rpe,
    rir: workoutSets.rir,
  })
    .from(workoutSets)
    .where(and(
      eq(workoutSets.workoutExerciseId, matching.workoutExerciseId),
      eq(workoutSets.setType, setType),
    ))
    .orderBy(asc(workoutSets.setOrder))
    .limit(targetSetLimit)
    .all();

  return {
    completedLineageSessionCount: history.length,
    latestMatchingAttempt: progressionAttemptSchema.parse({
      performedAt: matching.performedAt.toISOString(),
      targetSets,
    }),
  };
}

function evaluateResolvedExercise(
  input: {
    templateId: string;
    exercise: ReturnType<typeof requireTemplateExercise>;
    historyLimit: number;
  },
  database: EricOSDatabase,
) {
  const currentTarget = plannedExerciseTargetSchema.parse(
    input.exercise.plannedTarget,
  );
  const progressionPolicy = input.exercise.progressionPolicy === null
    ? null
    : progressionPolicySchema.parse(input.exercise.progressionPolicy);
  const history = loadLatestMatchingAttempt({
    templateId: input.templateId,
    exerciseId: input.exercise.exerciseId,
    currentTarget,
    historyLimit: input.historyLimit,
  }, database);

  return evaluateProgression({
    currentTarget,
    progressionPolicy,
    ...history,
  });
}

export type TemplateProgressionRecommendation = ProgressionEvaluation & {
  templateName: string;
  exerciseName: string;
};

export function evaluateTemplateProgression(
  input: EvaluateTemplateProgressionInput,
  database: EricOSDatabase = getDatabase(),
): TemplateProgressionRecommendation {
  const parsed = evaluateTemplateProgressionInputSchema.parse(input);
  const template = requireTemplate(
    parsed.templateName,
    parsed.includeArchived,
    database,
  );
  const exercise = requireTemplateExercise(
    template.id,
    parsed.exerciseName,
    database,
  );

  return {
    templateName: template.name,
    exerciseName: exercise.canonicalName,
    ...evaluateResolvedExercise({
      templateId: template.id,
      exercise,
      historyLimit: parsed.historyLimit,
    }, database),
  };
}

export function evaluateWholeTemplateProgression(
  input: EvaluateWholeTemplateProgressionInput,
  database: EricOSDatabase = getDatabase(),
) {
  const parsed = evaluateWholeTemplateProgressionInputSchema.parse(input);
  const template = requireTemplate(
    parsed.templateName,
    parsed.includeArchived,
    database,
  );
  const exercises = database.select({
    canonicalName: exerciseCatalog.canonicalName,
  })
    .from(workoutTemplateExercises)
    .innerJoin(
      exerciseCatalog,
      eq(workoutTemplateExercises.exerciseId, exerciseCatalog.id),
    )
    .where(eq(workoutTemplateExercises.templateId, template.id))
    .orderBy(asc(workoutTemplateExercises.exerciseOrder))
    .limit(parsed.limit + 1)
    .all();
  const selected = exercises.slice(0, parsed.limit);

  return {
    templateName: template.name,
    templateStatus: template.status,
    evaluatedCount: selected.length,
    truncated: exercises.length > selected.length,
    recommendations: selected.map((exercise) =>
      evaluateTemplateProgression({
        templateName: template.name,
        exerciseName: exercise.canonicalName,
        historyLimit: parsed.historyLimit,
        includeArchived: parsed.includeArchived,
      }, database)),
  };
}

export function setTemplateProgressionPolicy(
  input: SetTemplateProgressionPolicyInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = setTemplateProgressionPolicyInputSchema.parse(input);
  const requestHash = operationHash(parsed);
  const result = database.transaction((transaction) => {
    const transactionalDatabase = transaction as unknown as EricOSDatabase;
    const prior = existingOperation(
      parsed.operationId,
      "set_progression_policy",
      requestHash,
      transaction,
    );

    if (prior) {
      return { duplicate: true };
    }

    const template = requireTemplate(parsed.templateName, false, transaction);
    const exercise = requireTemplateExercise(
      template.id,
      parsed.exerciseName,
      transactionalDatabase,
    );

    transaction.update(workoutTemplateExercises).set({
      progressionPolicy: parsed.progressionPolicy,
      updatedAt: now,
    }).where(eq(workoutTemplateExercises.id, exercise.id)).run();
    recordOperation({
      operationId: parsed.operationId,
      operationType: "set_progression_policy",
      requestHash,
      templateId: template.id,
    }, transactionalDatabase, now);

    return { duplicate: false };
  }, { behavior: "immediate" });

  return {
    ok: true as const,
    action: parsed.progressionPolicy === null
      ? "progression_policy_cleared"
      : "progression_policy_configured",
    duplicate: result.duplicate,
    changed: !result.duplicate,
    templateName: parsed.templateName,
    exerciseName: parsed.exerciseName,
    progressionPolicy: parsed.progressionPolicy,
  };
}

function increaseRecommendation(
  evaluation: TemplateProgressionRecommendation,
): IncreaseRecommendation | null {
  if (evaluation.decision !== "INCREASE" ||
      !evaluation.proposedTarget ||
      !evaluation.latestAttempt ||
      !evaluation.policy) {
    return null;
  }

  return increaseRecommendationSchema.parse({
    decision: evaluation.decision,
    reasonCode: evaluation.reasonCode,
    currentTarget: evaluation.currentTarget,
    policy: evaluation.policy,
    proposedTarget: evaluation.proposedTarget,
    latestAttempt: evaluation.latestAttempt,
  });
}

export function applyTemplateProgression(
  input: ApplyTemplateProgressionInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = applyTemplateProgressionInputSchema.parse(input);
  const requestHash = operationHash(parsed);
  const result = database.transaction((transaction) => {
    const transactionalDatabase = transaction as unknown as EricOSDatabase;
    const prior = existingOperation(
      parsed.operationId,
      "apply_progression",
      requestHash,
      transaction,
    );

    if (prior) {
      return { duplicate: true };
    }

    const template = requireTemplate(parsed.templateName, false, transaction);
    const exercise = requireTemplateExercise(
      template.id,
      parsed.exerciseName,
      transactionalDatabase,
    );
    const currentEvaluation: TemplateProgressionRecommendation = {
      templateName: template.name,
      exerciseName: exercise.canonicalName,
      ...evaluateResolvedExercise({
        templateId: template.id,
        exercise,
        historyLimit: 10,
      }, transactionalDatabase),
    };
    const currentIncrease = increaseRecommendation(currentEvaluation);

    if (!currentIncrease ||
        !isDeepStrictEqual(
          currentIncrease,
          parsed.expectedRecommendation,
        )) {
      throw new ProgressionError(
        "PROGRESSION_STALE",
        "The progression recommendation is stale and must be evaluated again.",
      );
    }

    const currentPlannedTarget = plannedExerciseTargetSchema.parse(
      exercise.plannedTarget,
    );

    transaction.update(workoutTemplateExercises).set({
      plannedTarget: {
        ...currentPlannedTarget,
        weight: currentIncrease.proposedTarget.weight,
      },
      updatedAt: now,
    }).where(eq(workoutTemplateExercises.id, exercise.id)).run();
    recordOperation({
      operationId: parsed.operationId,
      operationType: "apply_progression",
      requestHash,
      templateId: template.id,
    }, transactionalDatabase, now);

    return { duplicate: false };
  }, { behavior: "immediate" });

  const postApplyRecommendation = result.duplicate
    ? undefined
    : evaluateTemplateProgression({
        templateName: parsed.templateName,
        exerciseName: parsed.exerciseName,
        historyLimit: 10,
      }, database);

  return {
    ok: true as const,
    action: result.duplicate
      ? "progression_already_applied"
      : "progression_applied",
    duplicate: result.duplicate,
    changed: !result.duplicate,
    templateName: parsed.templateName,
    exerciseName: parsed.exerciseName,
    appliedTarget: parsed.expectedRecommendation.proposedTarget,
    postApplyRecommendation,
  };
}
