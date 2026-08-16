import {
  createHash,
  randomUUID,
} from "node:crypto";

import {
  and,
  asc,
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
  workoutTemplateExercises,
  workoutTemplateOperations,
  workoutTemplates,
} from "../db/schema.js";
import {
  compactWorkout,
  FitnessOperationError,
} from "./activeWorkout.js";
import {
  createExerciseIdentity,
  getWorkoutSession,
  resolveExerciseIdentity,
} from "./repository.js";
import {
  progressionPolicySchema,
} from "./progressionContracts.js";
import {
  addTemplateExerciseInputSchema,
  archiveWorkoutTemplateInputSchema,
  createWorkoutTemplateInputSchema,
  getWorkoutTemplateInputSchema,
  listWorkoutTemplatesInputSchema,
  normalizeWorkoutTemplateName,
  removeTemplateExerciseInputSchema,
  reorderTemplateExercisesInputSchema,
  startWorkoutFromTemplateInputSchema,
  templatePlannedTargetSchema,
  updateTemplateExerciseInputSchema,
  updateWorkoutTemplateInputSchema,
  type AddTemplateExerciseInput,
  type ArchiveWorkoutTemplateInput,
  type CreateWorkoutTemplateInput,
  type RemoveTemplateExerciseInput,
  type ReorderTemplateExercisesInput,
  type StartWorkoutFromTemplateInput,
  type UpdateTemplateExerciseInput,
  type UpdateWorkoutTemplateInput,
} from "./templateContracts.js";

export type WorkoutTemplateErrorCode =
  | "WORKOUT_TEMPLATE_NOT_FOUND"
  | "WORKOUT_TEMPLATE_ALREADY_EXISTS"
  | "WORKOUT_TEMPLATE_ARCHIVED"
  | "WORKOUT_TEMPLATE_EMPTY"
  | "WORKOUT_TEMPLATE_EXERCISE_NOT_FOUND"
  | "WORKOUT_TEMPLATE_EXERCISE_EXISTS"
  | "WORKOUT_TEMPLATE_EXERCISE_UNMATCHED"
  | "WORKOUT_TEMPLATE_ORDER_INVALID"
  | "WORKOUT_TEMPLATE_OPERATION_CONFLICT";

export class WorkoutTemplateError extends Error {
  readonly code: WorkoutTemplateErrorCode;

  constructor(code: WorkoutTemplateErrorCode, message: string) {
    super(message);
    this.name = "WorkoutTemplateError";
    this.code = code;
  }
}

type DatabaseReader = Pick<EricOSDatabase, "select">;

function operationHash(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex");
}

function childOperationId(
  operationId: string,
  exerciseOrder: number,
) {
  const digest = createHash("sha256")
    .update(`${operationId}:template-exercise:${exerciseOrder}`)
    .digest("hex")
    .slice(0, 48);

  return `template-start:exercise:${digest}`;
}

function findTemplateRowByName(
  name: string,
  database: DatabaseReader,
) {
  return database
    .select()
    .from(workoutTemplates)
    .where(eq(
      workoutTemplates.normalizedName,
      normalizeWorkoutTemplateName(name),
    ))
    .limit(1)
    .all()[0];
}

function findTemplateRowById(
  templateId: string,
  database: DatabaseReader,
) {
  return database
    .select()
    .from(workoutTemplates)
    .where(eq(workoutTemplates.id, templateId))
    .limit(1)
    .all()[0];
}

function requireTemplateRow(
  name: string,
  database: DatabaseReader,
) {
  const template = findTemplateRowByName(name, database);

  if (!template) {
    throw new WorkoutTemplateError(
      "WORKOUT_TEMPLATE_NOT_FOUND",
      "The workout template was not found.",
    );
  }

  return template;
}

function assertActiveTemplate(
  template: typeof workoutTemplates.$inferSelect,
) {
  if (template.status === "archived") {
    throw new WorkoutTemplateError(
      "WORKOUT_TEMPLATE_ARCHIVED",
      "Archived workout templates cannot be started or edited.",
    );
  }
}

function readTemplateById(
  templateId: string,
  database: DatabaseReader,
) {
  const template = findTemplateRowById(templateId, database);

  if (!template) {
    throw new WorkoutTemplateError(
      "WORKOUT_TEMPLATE_NOT_FOUND",
      "The workout template was not found.",
    );
  }

  const exercises = database
    .select({
      exerciseOrder: workoutTemplateExercises.exerciseOrder,
      canonicalName: exerciseCatalog.canonicalName,
      plannedTarget: workoutTemplateExercises.plannedTarget,
      progressionPolicy: workoutTemplateExercises.progressionPolicy,
      notes: workoutTemplateExercises.notes,
    })
    .from(workoutTemplateExercises)
    .innerJoin(
      exerciseCatalog,
      eq(workoutTemplateExercises.exerciseId, exerciseCatalog.id),
    )
    .where(eq(workoutTemplateExercises.templateId, template.id))
    .orderBy(asc(workoutTemplateExercises.exerciseOrder))
    .all()
    .map((exercise) => ({
      exerciseOrder: exercise.exerciseOrder,
      exerciseName: exercise.canonicalName,
      plannedTarget: templatePlannedTargetSchema.parse(
        exercise.plannedTarget,
      ),
      progressionPolicy: exercise.progressionPolicy === null
        ? null
        : progressionPolicySchema.parse(exercise.progressionPolicy),
      notes: exercise.notes,
    }));

  return {
    name: template.name,
    workoutType: template.workoutType,
    status: template.status,
    notes: template.notes,
    exerciseCount: exercises.length,
    exercises,
  };
}

function findOperation(
  operationId: string,
  database: DatabaseReader,
) {
  return database
    .select()
    .from(workoutTemplateOperations)
    .where(eq(workoutTemplateOperations.operationId, operationId))
    .limit(1)
    .all()[0];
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
    throw new WorkoutTemplateError(
      "WORKOUT_TEMPLATE_OPERATION_CONFLICT",
      "The workout-template operation ID was already used for different input.",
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

function templateExerciseRows(
  templateId: string,
  database: DatabaseReader,
) {
  return database
    .select()
    .from(workoutTemplateExercises)
    .where(eq(workoutTemplateExercises.templateId, templateId))
    .orderBy(asc(workoutTemplateExercises.exerciseOrder))
    .all();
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

  return database
    .select()
    .from(workoutTemplateExercises)
    .where(and(
      eq(workoutTemplateExercises.templateId, templateId),
      eq(workoutTemplateExercises.exerciseId, identity.id),
    ))
    .limit(1)
    .all()[0] ?? null;
}

function replaceExerciseOrder(
  templateId: string,
  rows: Array<typeof workoutTemplateExercises.$inferSelect>,
  database: EricOSDatabase,
  now: Date,
) {
  database.delete(workoutTemplateExercises)
    .where(eq(workoutTemplateExercises.templateId, templateId))
    .run();

  if (rows.length === 0) {
    return;
  }

  database.insert(workoutTemplateExercises).values(
    rows.map((row, index) => ({
      ...row,
      exerciseOrder: index + 1,
      updatedAt: now,
    })),
  ).run();
}

export function createWorkoutTemplate(
  input: CreateWorkoutTemplateInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = createWorkoutTemplateInputSchema.parse(input);
  const requestHash = operationHash(parsed);
  const result = database.transaction((transaction) => {
    const transactionalDatabase = transaction as unknown as EricOSDatabase;
    const prior = existingOperation(
      parsed.operationId,
      "create_template",
      requestHash,
      transaction,
    );

    if (prior) {
      return { templateId: prior.templateId, duplicate: true };
    }

    if (findTemplateRowByName(parsed.name, transaction)) {
      throw new WorkoutTemplateError(
        "WORKOUT_TEMPLATE_ALREADY_EXISTS",
        "A workout template with that name already exists.",
      );
    }

    const templateId = randomUUID();

    transaction.insert(workoutTemplates).values({
      id: templateId,
      name: parsed.name,
      normalizedName: normalizeWorkoutTemplateName(parsed.name),
      workoutType: parsed.workoutType ?? null,
      status: "active",
      notes: parsed.notes ?? null,
      createdAt: now,
      updatedAt: now,
    }).run();
    recordOperation({
      operationId: parsed.operationId,
      operationType: "create_template",
      requestHash,
      templateId,
    }, transactionalDatabase, now);

    return { templateId, duplicate: false };
  }, { behavior: "immediate" });

  return {
    duplicate: result.duplicate,
    template: readTemplateById(result.templateId, database),
  };
}

export function updateWorkoutTemplate(
  input: UpdateWorkoutTemplateInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = updateWorkoutTemplateInputSchema.parse(input);
  const requestHash = operationHash(parsed);
  const result = database.transaction((transaction) => {
    const transactionalDatabase = transaction as unknown as EricOSDatabase;
    const prior = existingOperation(
      parsed.operationId,
      "update_template",
      requestHash,
      transaction,
    );

    if (prior) {
      return { templateId: prior.templateId, duplicate: true };
    }

    const template = requireTemplateRow(parsed.templateName, transaction);
    assertActiveTemplate(template);

    if (parsed.name &&
        normalizeWorkoutTemplateName(parsed.name) !==
          template.normalizedName &&
        findTemplateRowByName(parsed.name, transaction)) {
      throw new WorkoutTemplateError(
        "WORKOUT_TEMPLATE_ALREADY_EXISTS",
        "A workout template with that name already exists.",
      );
    }

    transaction.update(workoutTemplates).set({
      name: parsed.name ?? template.name,
      normalizedName: parsed.name
        ? normalizeWorkoutTemplateName(parsed.name)
        : template.normalizedName,
      workoutType: parsed.workoutType === undefined
        ? template.workoutType
        : parsed.workoutType,
      notes: parsed.notes === undefined ? template.notes : parsed.notes,
      updatedAt: now,
    }).where(eq(workoutTemplates.id, template.id)).run();
    recordOperation({
      operationId: parsed.operationId,
      operationType: "update_template",
      requestHash,
      templateId: template.id,
    }, transactionalDatabase, now);

    return { templateId: template.id, duplicate: false };
  }, { behavior: "immediate" });

  return {
    duplicate: result.duplicate,
    template: readTemplateById(result.templateId, database),
  };
}

export function addTemplateExercise(
  input: AddTemplateExerciseInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = addTemplateExerciseInputSchema.parse(input);
  const requestHash = operationHash(parsed);
  const result = database.transaction((transaction) => {
    const transactionalDatabase = transaction as unknown as EricOSDatabase;
    const prior = existingOperation(
      parsed.operationId,
      "add_template_exercise",
      requestHash,
      transaction,
    );

    if (prior) {
      return { templateId: prior.templateId, duplicate: true };
    }

    const template = requireTemplateRow(parsed.templateName, transaction);
    assertActiveTemplate(template);
    const resolved = resolveExerciseIdentity(
      parsed.exerciseName,
      transactionalDatabase,
    );

    if (!resolved && !parsed.confirmExerciseCreation) {
      throw new WorkoutTemplateError(
        "WORKOUT_TEMPLATE_EXERCISE_UNMATCHED",
        "The exercise is not in the catalog and requires explicit creation confirmation.",
      );
    }

    const identity = resolved ?? createExerciseIdentity({
      canonicalName: parsed.exerciseName,
    }, transactionalDatabase, now).exercise;
    const existingExercise = transaction
      .select({ id: workoutTemplateExercises.id })
      .from(workoutTemplateExercises)
      .where(and(
        eq(workoutTemplateExercises.templateId, template.id),
        eq(workoutTemplateExercises.exerciseId, identity.id),
      ))
      .limit(1)
      .all()[0];

    if (existingExercise) {
      throw new WorkoutTemplateError(
        "WORKOUT_TEMPLATE_EXERCISE_EXISTS",
        "That exercise is already in the workout template.",
      );
    }

    const rows = templateExerciseRows(template.id, transaction);

    if (rows.length >= 100) {
      throw new WorkoutTemplateError(
        "WORKOUT_TEMPLATE_ORDER_INVALID",
        "A workout template may not exceed 100 exercises.",
      );
    }

    transaction.insert(workoutTemplateExercises).values({
      id: randomUUID(),
      templateId: template.id,
      exerciseId: identity.id,
      exerciseOrder: rows.length + 1,
      plannedTarget: {
        ...parsed.plannedTarget,
        setType: parsed.plannedTarget.setType ?? "working",
      },
      notes: parsed.notes ?? null,
      createdAt: now,
      updatedAt: now,
    }).run();
    recordOperation({
      operationId: parsed.operationId,
      operationType: "add_template_exercise",
      requestHash,
      templateId: template.id,
    }, transactionalDatabase, now);

    return { templateId: template.id, duplicate: false };
  }, { behavior: "immediate" });

  return {
    duplicate: result.duplicate,
    template: readTemplateById(result.templateId, database),
  };
}

export function updateTemplateExercise(
  input: UpdateTemplateExerciseInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = updateTemplateExerciseInputSchema.parse(input);
  const requestHash = operationHash(parsed);
  const result = database.transaction((transaction) => {
    const transactionalDatabase = transaction as unknown as EricOSDatabase;
    const prior = existingOperation(
      parsed.operationId,
      "update_template_exercise",
      requestHash,
      transaction,
    );

    if (prior) {
      return { templateId: prior.templateId, duplicate: true };
    }

    const template = requireTemplateRow(parsed.templateName, transaction);
    assertActiveTemplate(template);
    const exercise = findTemplateExercise(
      template.id,
      parsed.exerciseName,
      transactionalDatabase,
    );

    if (!exercise) {
      throw new WorkoutTemplateError(
        "WORKOUT_TEMPLATE_EXERCISE_NOT_FOUND",
        "The exercise is not in that workout template.",
      );
    }

    transaction.update(workoutTemplateExercises).set({
      plannedTarget: parsed.plannedTarget
        ? {
            ...parsed.plannedTarget,
            setType: parsed.plannedTarget.setType ?? "working",
          }
        : exercise.plannedTarget,
      notes: parsed.notes === undefined ? exercise.notes : parsed.notes,
      updatedAt: now,
    }).where(eq(workoutTemplateExercises.id, exercise.id)).run();
    recordOperation({
      operationId: parsed.operationId,
      operationType: "update_template_exercise",
      requestHash,
      templateId: template.id,
    }, transactionalDatabase, now);

    return { templateId: template.id, duplicate: false };
  }, { behavior: "immediate" });

  return {
    duplicate: result.duplicate,
    template: readTemplateById(result.templateId, database),
  };
}

export function removeTemplateExercise(
  input: RemoveTemplateExerciseInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = removeTemplateExerciseInputSchema.parse(input);
  const requestHash = operationHash(parsed);
  const result = database.transaction((transaction) => {
    const transactionalDatabase = transaction as unknown as EricOSDatabase;
    const prior = existingOperation(
      parsed.operationId,
      "remove_template_exercise",
      requestHash,
      transaction,
    );

    if (prior) {
      return { templateId: prior.templateId, duplicate: true };
    }

    const template = requireTemplateRow(parsed.templateName, transaction);
    assertActiveTemplate(template);
    const exercise = findTemplateExercise(
      template.id,
      parsed.exerciseName,
      transactionalDatabase,
    );

    if (!exercise) {
      throw new WorkoutTemplateError(
        "WORKOUT_TEMPLATE_EXERCISE_NOT_FOUND",
        "The exercise is not in that workout template.",
      );
    }

    const remaining = templateExerciseRows(template.id, transaction)
      .filter((row) => row.id !== exercise.id);
    replaceExerciseOrder(
      template.id,
      remaining,
      transactionalDatabase,
      now,
    );
    recordOperation({
      operationId: parsed.operationId,
      operationType: "remove_template_exercise",
      requestHash,
      templateId: template.id,
    }, transactionalDatabase, now);

    return { templateId: template.id, duplicate: false };
  }, { behavior: "immediate" });

  return {
    duplicate: result.duplicate,
    template: readTemplateById(result.templateId, database),
  };
}

export function reorderTemplateExercises(
  input: ReorderTemplateExercisesInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = reorderTemplateExercisesInputSchema.parse(input);
  const requestHash = operationHash(parsed);
  const result = database.transaction((transaction) => {
    const transactionalDatabase = transaction as unknown as EricOSDatabase;
    const prior = existingOperation(
      parsed.operationId,
      "reorder_template_exercises",
      requestHash,
      transaction,
    );

    if (prior) {
      return { templateId: prior.templateId, duplicate: true };
    }

    const template = requireTemplateRow(parsed.templateName, transaction);
    assertActiveTemplate(template);
    const rows = templateExerciseRows(template.id, transaction);
    const ordered = parsed.orderedExerciseNames.map((name) => {
      const identity = resolveExerciseIdentity(name, transactionalDatabase);
      return identity
        ? rows.find((row) => row.exerciseId === identity.id)
        : undefined;
    });

    if (ordered.length !== rows.length || ordered.some((row) => !row)) {
      throw new WorkoutTemplateError(
        "WORKOUT_TEMPLATE_ORDER_INVALID",
        "Reordering must include every template exercise exactly once.",
      );
    }

    replaceExerciseOrder(
      template.id,
      ordered as Array<typeof workoutTemplateExercises.$inferSelect>,
      transactionalDatabase,
      now,
    );
    recordOperation({
      operationId: parsed.operationId,
      operationType: "reorder_template_exercises",
      requestHash,
      templateId: template.id,
    }, transactionalDatabase, now);

    return { templateId: template.id, duplicate: false };
  }, { behavior: "immediate" });

  return {
    duplicate: result.duplicate,
    template: readTemplateById(result.templateId, database),
  };
}

export function archiveWorkoutTemplate(
  input: ArchiveWorkoutTemplateInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = archiveWorkoutTemplateInputSchema.parse(input);
  const requestHash = operationHash(parsed);
  const result = database.transaction((transaction) => {
    const transactionalDatabase = transaction as unknown as EricOSDatabase;
    const prior = existingOperation(
      parsed.operationId,
      "archive_template",
      requestHash,
      transaction,
    );

    if (prior) {
      return { templateId: prior.templateId, duplicate: true };
    }

    const template = requireTemplateRow(parsed.templateName, transaction);

    transaction.update(workoutTemplates).set({
      status: "archived",
      updatedAt: now,
    }).where(eq(workoutTemplates.id, template.id)).run();
    recordOperation({
      operationId: parsed.operationId,
      operationType: "archive_template",
      requestHash,
      templateId: template.id,
    }, transactionalDatabase, now);

    return { templateId: template.id, duplicate: false };
  }, { behavior: "immediate" });

  return {
    duplicate: result.duplicate,
    template: readTemplateById(result.templateId, database),
  };
}

export function listWorkoutTemplates(
  input: unknown = {},
  database: EricOSDatabase = getDatabase(),
) {
  const parsed = listWorkoutTemplatesInputSchema.parse(input);
  const query = database
    .select({ id: workoutTemplates.id })
    .from(workoutTemplates)
    .orderBy(asc(workoutTemplates.normalizedName))
    .limit(parsed.limit);
  const rows = parsed.includeArchived
    ? query.all()
    : query.where(eq(workoutTemplates.status, "active")).all();

  return rows.map(({ id }) => readTemplateById(id, database));
}

export function getWorkoutTemplate(
  input: unknown,
  database: EricOSDatabase = getDatabase(),
) {
  const parsed = getWorkoutTemplateInputSchema.parse(input);
  const template = findTemplateRowByName(parsed.templateName, database);

  return template ? readTemplateById(template.id, database) : null;
}

export function startWorkoutFromTemplate(
  input: StartWorkoutFromTemplateInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = startWorkoutFromTemplateInputSchema.parse(input);
  const requestHash = operationHash(parsed);
  const result = database.transaction((transaction) => {
    const transactionalDatabase = transaction as unknown as EricOSDatabase;
    const prior = existingOperation(
      parsed.operationId,
      "start_from_template",
      requestHash,
      transaction,
    );

    if (prior) {
      const existingSession = transaction
        .select({ id: workoutSessions.id })
        .from(workoutSessions)
        .where(eq(workoutSessions.operationId, parsed.operationId))
        .limit(1)
        .all()[0];

      if (!existingSession) {
        throw new WorkoutTemplateError(
          "WORKOUT_TEMPLATE_OPERATION_CONFLICT",
          "The prior template start no longer has a workout session.",
        );
      }

      return {
        templateId: prior.templateId,
        sessionId: existingSession.id,
        duplicate: true,
      };
    }

    const template = requireTemplateRow(parsed.templateName, transaction);
    assertActiveTemplate(template);
    const templateExercises = templateExerciseRows(template.id, transaction);

    if (templateExercises.length === 0) {
      throw new WorkoutTemplateError(
        "WORKOUT_TEMPLATE_EMPTY",
        "Add at least one exercise before starting this workout template.",
      );
    }

    const active = transaction
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(eq(workoutSessions.status, "in_progress"))
      .limit(1)
      .all()[0];

    if (active) {
      const current = getWorkoutSession(active.id, transactionalDatabase);
      throw new FitnessOperationError(
        "WORKOUT_ALREADY_ACTIVE",
        "A workout is already active.",
        current ? compactWorkout(current) : undefined,
      );
    }

    const sessionId = randomUUID();

    transaction.insert(workoutSessions).values({
      id: sessionId,
      operationId: parsed.operationId,
      sourceTemplateId: template.id,
      performedAt: parsed.performedAt ? new Date(parsed.performedAt) : now,
      workoutType: template.workoutType ?? "other",
      sessionName: template.name,
      status: "in_progress",
      readiness: parsed.readiness ?? null,
      energyBefore: parsed.energyBefore ?? null,
      sorenessLevel: parsed.sorenessLevel ?? null,
      painLevel: parsed.painLevel ?? null,
      sleepQuality: parsed.sleepQuality ?? null,
      sorenessNotes: parsed.sorenessNotes ?? null,
      painNotes: parsed.painNotes ?? null,
      recoveryNotes: parsed.recoveryNotes ?? null,
      notes: template.notes,
      source: "template",
      createdAt: now,
      updatedAt: now,
    }).run();

    for (const exercise of templateExercises) {
      const identity = transaction
        .select({ canonicalName: exerciseCatalog.canonicalName })
        .from(exerciseCatalog)
        .where(eq(exerciseCatalog.id, exercise.exerciseId))
        .limit(1)
        .all()[0];

      if (!identity) {
        throw new WorkoutTemplateError(
          "WORKOUT_TEMPLATE_EXERCISE_NOT_FOUND",
          "A template exercise identity could not be copied.",
        );
      }

      transaction.insert(workoutSessionExercises).values({
        id: randomUUID(),
        operationId: childOperationId(
          parsed.operationId,
          exercise.exerciseOrder,
        ),
        workoutSessionId: sessionId,
        exerciseId: exercise.exerciseId,
        displayName: identity.canonicalName,
        exerciseOrder: exercise.exerciseOrder,
        plannedTarget: templatePlannedTargetSchema.parse(
          exercise.plannedTarget,
        ),
        notes: exercise.notes,
        createdAt: now,
        updatedAt: now,
      }).run();
    }

    recordOperation({
      operationId: parsed.operationId,
      operationType: "start_from_template",
      requestHash,
      templateId: template.id,
    }, transactionalDatabase, now);

    return {
      templateId: template.id,
      sessionId,
      duplicate: false,
    };
  }, { behavior: "immediate" });
  const session = getWorkoutSession(result.sessionId, database);

  if (!session) {
    throw new WorkoutTemplateError(
      "WORKOUT_TEMPLATE_OPERATION_CONFLICT",
      "The template workout could not be read after it started.",
    );
  }

  return {
    duplicate: result.duplicate,
    templateName: readTemplateById(result.templateId, database).name,
    session,
  };
}
