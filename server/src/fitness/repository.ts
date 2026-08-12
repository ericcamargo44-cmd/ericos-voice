import { randomUUID } from "node:crypto";

import {
  and,
  desc,
  eq,
} from "drizzle-orm";

import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import {
  exerciseAliases,
  exerciseCatalog,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
} from "../db/schema.js";
import {
  addWorkoutExerciseInputSchema,
  addWorkoutSetInputSchema,
  completeWorkoutSessionInputSchema,
  correctWorkoutSetInputSchema,
  createWorkoutSessionInputSchema,
  exerciseCatalogInputSchema,
  normalizeExerciseName,
  plannedExerciseTargetSchema,
  previousExercisePerformanceQuerySchema,
  recentWorkoutSessionLimitSchema,
  type AddWorkoutExerciseInput,
  type AddWorkoutSetInput,
  type CompleteWorkoutSessionInput,
  type CorrectWorkoutSetInput,
  type CreateWorkoutSessionInput,
  type ExerciseCatalogInput,
} from "./contracts.js";

type ExerciseCatalogRow = typeof exerciseCatalog.$inferSelect;
type WorkoutSessionRow = typeof workoutSessions.$inferSelect;
type WorkoutExerciseRow = typeof workoutSessionExercises.$inferSelect;
type WorkoutSetRow = typeof workoutSets.$inferSelect;

export type ExerciseIdentity = {
  id: string;
  canonicalName: string;
  normalizedName: string;
  aliases: string[];
  category: string | null;
  muscleGroups: string[];
  equipment: string | null;
};

export type WorkoutSetRead = Omit<
  WorkoutSetRow,
  "operationId"
>;

export type WorkoutExerciseRead = Omit<
  WorkoutExerciseRow,
  "operationId" | "plannedTarget"
> & {
  exercise: ExerciseIdentity;
  plannedTarget: ReturnType<
    typeof plannedExerciseTargetSchema.parse
  > | null;
  sets: WorkoutSetRead[];
};

export type WorkoutSessionRead = Omit<
  WorkoutSessionRow,
  "operationId" | "legacyWorkoutId"
> & {
  exercises: WorkoutExerciseRead[];
};

export type PreviousExercisePerformance = {
  exercise: ExerciseIdentity;
  performances: Array<{
    sessionId: string;
    performedAt: Date;
    workoutType: WorkoutSessionRow["workoutType"];
    sessionName: string | null;
    readiness: number | null;
    sorenessLevel: number | null;
    painLevel: number | null;
    sets: WorkoutSetRead[];
  }>;
};

type FitnessReadDatabase = Pick<
  EricOSDatabase,
  "select"
>;

function getAliasesForExercise(
  exerciseId: string,
  database: FitnessReadDatabase,
) {
  return database
    .select({ alias: exerciseAliases.alias })
    .from(exerciseAliases)
    .where(eq(exerciseAliases.exerciseId, exerciseId))
    .orderBy(exerciseAliases.normalizedAlias)
    .all()
    .map((row) => row.alias);
}

function toExerciseIdentity(
  row: ExerciseCatalogRow,
  database: FitnessReadDatabase,
): ExerciseIdentity {
  return {
    id: row.id,
    canonicalName: row.canonicalName,
    normalizedName: row.normalizedName,
    aliases: getAliasesForExercise(row.id, database),
    category: row.category,
    muscleGroups: row.muscleGroups,
    equipment: row.equipment,
  };
}

function findExerciseRow(
  name: string,
  database: FitnessReadDatabase,
) {
  const normalizedName = normalizeExerciseName(name);
  const canonical = database
    .select()
    .from(exerciseCatalog)
    .where(eq(exerciseCatalog.normalizedName, normalizedName))
    .limit(1)
    .all()[0];

  if (canonical) {
    return canonical;
  }

  return database
    .select({ exercise: exerciseCatalog })
    .from(exerciseAliases)
    .innerJoin(
      exerciseCatalog,
      eq(exerciseAliases.exerciseId, exerciseCatalog.id),
    )
    .where(eq(exerciseAliases.normalizedAlias, normalizedName))
    .limit(1)
    .all()[0]?.exercise;
}

export function resolveExerciseIdentity(
  name: string,
  database: EricOSDatabase = getDatabase(),
) {
  const parsedName = zExerciseName(name);
  const row = findExerciseRow(parsedName, database);

  return row ? toExerciseIdentity(row, database) : null;
}

function zExerciseName(name: string) {
  return exerciseCatalogInputSchema.shape.canonicalName.parse(name);
}

export function createExerciseIdentity(
  input: ExerciseCatalogInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = exerciseCatalogInputSchema.parse(input);
  const normalizedName = normalizeExerciseName(parsed.canonicalName);

  return database.transaction((transaction) => {
    const existing = findExerciseRow(
      parsed.canonicalName,
      transaction,
    );

    if (existing) {
      return {
        created: false,
        exercise: toExerciseIdentity(existing, transaction),
      };
    }

    for (const alias of parsed.aliases) {
      const aliasOwner = findExerciseRow(alias, transaction);

      if (aliasOwner) {
        throw new Error(
          `Exercise alias is already assigned to ${aliasOwner.canonicalName}.`,
        );
      }
    }

    const id = randomUUID();

    transaction.insert(exerciseCatalog).values({
      id,
      canonicalName: parsed.canonicalName,
      normalizedName,
      category: parsed.category ?? null,
      muscleGroups: parsed.muscleGroups,
      equipment: parsed.equipment ?? null,
      createdAt: now,
      updatedAt: now,
    }).run();

    if (parsed.aliases.length > 0) {
      transaction.insert(exerciseAliases).values(
        parsed.aliases.map((alias) => ({
          id: randomUUID(),
          exerciseId: id,
          alias,
          normalizedAlias: normalizeExerciseName(alias),
          createdAt: now,
        })),
      ).run();
    }

    const created = findExerciseRow(
      parsed.canonicalName,
      transaction,
    );

    if (!created) {
      throw new Error("The exercise identity was not persisted.");
    }

    return {
      created: true,
      exercise: toExerciseIdentity(created, transaction),
    };
  }, { behavior: "immediate" });
}

function toSessionSummary(row: WorkoutSessionRow) {
  const {
    operationId: _operationId,
    legacyWorkoutId: _legacyWorkoutId,
    ...safe
  } = row;

  return safe;
}

function toSetRead(row: WorkoutSetRow): WorkoutSetRead {
  const { operationId: _operationId, ...safe } = row;
  return safe;
}

function findSessionByOperationId(
  operationId: string,
  database: EricOSDatabase,
) {
  return database
    .select()
    .from(workoutSessions)
    .where(eq(workoutSessions.operationId, operationId))
    .limit(1)
    .all()[0];
}

export function createWorkoutSession(
  input: CreateWorkoutSessionInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = createWorkoutSessionInputSchema.parse(input);
  const existing = findSessionByOperationId(
    parsed.operationId,
    database,
  );

  if (existing) {
    return { created: false, session: toSessionSummary(existing) };
  }

  const id = randomUUID();

  try {
    database.insert(workoutSessions).values({
      id,
      operationId: parsed.operationId,
      performedAt: parsed.performedAt
        ? new Date(parsed.performedAt)
        : now,
      workoutType: parsed.workoutType,
      sessionName: parsed.sessionName ?? null,
      status: "in_progress",
      durationMinutes: parsed.durationMinutes ?? null,
      basketballMinutes: parsed.basketballMinutes ?? null,
      readiness: parsed.readiness ?? null,
      energyBefore: parsed.energyBefore ?? null,
      energyAfter: parsed.energyAfter ?? null,
      sorenessLevel: parsed.sorenessLevel ?? null,
      painLevel: parsed.painLevel ?? null,
      sleepQuality: parsed.sleepQuality ?? null,
      sorenessNotes: parsed.sorenessNotes ?? null,
      painNotes: parsed.painNotes ?? null,
      recoveryNotes: parsed.recoveryNotes ?? null,
      notes: parsed.notes ?? null,
      source: "voice",
      createdAt: now,
      updatedAt: now,
    }).run();
  } catch (error) {
    const concurrent = findSessionByOperationId(
      parsed.operationId,
      database,
    );

    if (concurrent) {
      return { created: false, session: toSessionSummary(concurrent) };
    }

    throw error;
  }

  const created = database
    .select()
    .from(workoutSessions)
    .where(eq(workoutSessions.id, id))
    .limit(1)
    .all()[0];

  if (!created) {
    throw new Error("The workout session was not persisted.");
  }

  return { created: true, session: toSessionSummary(created) };
}

function findWorkoutExerciseByOperationId(
  operationId: string,
  database: EricOSDatabase,
) {
  return database
    .select()
    .from(workoutSessionExercises)
    .where(eq(workoutSessionExercises.operationId, operationId))
    .limit(1)
    .all()[0];
}

function readWorkoutExercise(
  row: WorkoutExerciseRow,
  database: EricOSDatabase,
): WorkoutExerciseRead {
  const exercise = database
    .select()
    .from(exerciseCatalog)
    .where(eq(exerciseCatalog.id, row.exerciseId))
    .limit(1)
    .all()[0];

  if (!exercise) {
    throw new Error("The workout exercise has no exercise identity.");
  }

  const {
    operationId: _operationId,
    plannedTarget,
    ...safe
  } = row;

  return {
    ...safe,
    plannedTarget: plannedTarget
      ? plannedExerciseTargetSchema.parse(plannedTarget)
      : null,
    exercise: toExerciseIdentity(exercise, database),
    sets: database
      .select()
      .from(workoutSets)
      .where(eq(workoutSets.workoutExerciseId, row.id))
      .orderBy(workoutSets.setOrder)
      .all()
      .map(toSetRead),
  };
}

export function addWorkoutExercise(
  input: AddWorkoutExerciseInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = addWorkoutExerciseInputSchema.parse(input);
  const existing = findWorkoutExerciseByOperationId(
    parsed.operationId,
    database,
  );

  if (existing) {
    return {
      created: false,
      exercise: readWorkoutExercise(existing, database),
    };
  }

  const session = database
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .where(eq(workoutSessions.id, parsed.workoutSessionId))
    .limit(1)
    .all()[0];

  if (!session) {
    throw new Error("The workout session does not exist.");
  }

  const identity = resolveExerciseIdentity(
    parsed.exerciseName,
    database,
  ) ?? createExerciseIdentity(
    { canonicalName: parsed.exerciseName },
    database,
    now,
  ).exercise;
  const id = randomUUID();

  try {
    database.insert(workoutSessionExercises).values({
      id,
      operationId: parsed.operationId,
      workoutSessionId: parsed.workoutSessionId,
      exerciseId: identity.id,
      displayName: parsed.displayName ?? identity.canonicalName,
      exerciseOrder: parsed.exerciseOrder,
      plannedTarget: parsed.plannedTarget ?? null,
      notes: parsed.notes ?? null,
      createdAt: now,
      updatedAt: now,
    }).run();
  } catch (error) {
    const concurrent = findWorkoutExerciseByOperationId(
      parsed.operationId,
      database,
    );

    if (concurrent) {
      return {
        created: false,
        exercise: readWorkoutExercise(concurrent, database),
      };
    }

    throw error;
  }

  const created = findWorkoutExerciseByOperationId(
    parsed.operationId,
    database,
  );

  if (!created) {
    throw new Error("The workout exercise was not persisted.");
  }

  return {
    created: true,
    exercise: readWorkoutExercise(created, database),
  };
}

function findWorkoutSetByOperationId(
  operationId: string,
  database: EricOSDatabase,
) {
  return database
    .select()
    .from(workoutSets)
    .where(eq(workoutSets.operationId, operationId))
    .limit(1)
    .all()[0];
}

export function addWorkoutSet(
  input: AddWorkoutSetInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = addWorkoutSetInputSchema.parse(input);
  const existing = findWorkoutSetByOperationId(
    parsed.operationId,
    database,
  );

  if (existing) {
    return { created: false, set: toSetRead(existing) };
  }

  const exercise = database
    .select({ id: workoutSessionExercises.id })
    .from(workoutSessionExercises)
    .where(eq(workoutSessionExercises.id, parsed.workoutExerciseId))
    .limit(1)
    .all()[0];

  if (!exercise) {
    throw new Error("The workout exercise does not exist.");
  }

  const id = randomUUID();

  try {
    database.insert(workoutSets).values({
      id,
      operationId: parsed.operationId,
      workoutExerciseId: parsed.workoutExerciseId,
      setOrder: parsed.setOrder,
      setType: parsed.setType,
      status: parsed.status,
      reps: parsed.reps ?? null,
      weight: parsed.weight ?? null,
      weightUnit: parsed.weightUnit ?? null,
      rpe: parsed.rpe ?? null,
      rir: parsed.rir ?? null,
      durationSeconds: parsed.durationSeconds ?? null,
      distance: parsed.distance ?? null,
      distanceUnit: parsed.distanceUnit ?? null,
      performedAt: parsed.performedAt
        ? new Date(parsed.performedAt)
        : now,
      notes: parsed.notes ?? null,
      createdAt: now,
      updatedAt: now,
    }).run();
  } catch (error) {
    const concurrent = findWorkoutSetByOperationId(
      parsed.operationId,
      database,
    );

    if (concurrent) {
      return { created: false, set: toSetRead(concurrent) };
    }

    throw error;
  }

  const created = findWorkoutSetByOperationId(
    parsed.operationId,
    database,
  );

  if (!created) {
    throw new Error("The workout set was not persisted.");
  }

  return { created: true, set: toSetRead(created) };
}

export function correctWorkoutSet(
  input: CorrectWorkoutSetInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const patch = correctWorkoutSetInputSchema.parse(input);
  const existing = database
    .select()
    .from(workoutSets)
    .where(eq(workoutSets.id, patch.setId))
    .limit(1)
    .all()[0];

  if (!existing) {
    throw new Error("The workout set does not exist.");
  }

  const merged = addWorkoutSetInputSchema.parse({
    operationId: existing.operationId,
    workoutExerciseId: existing.workoutExerciseId,
    setOrder: patch.setOrder ?? existing.setOrder,
    setType: patch.setType ?? existing.setType,
    status: patch.status ?? existing.status,
    reps: patch.reps === undefined
      ? existing.reps ?? undefined
      : patch.reps ?? undefined,
    weight: patch.weight === undefined
      ? existing.weight ?? undefined
      : patch.weight ?? undefined,
    weightUnit: patch.weightUnit === undefined
      ? existing.weightUnit ?? undefined
      : patch.weightUnit ?? undefined,
    rpe: patch.rpe === undefined
      ? existing.rpe ?? undefined
      : patch.rpe ?? undefined,
    rir: patch.rir === undefined
      ? existing.rir ?? undefined
      : patch.rir ?? undefined,
    durationSeconds: patch.durationSeconds === undefined
      ? existing.durationSeconds ?? undefined
      : patch.durationSeconds ?? undefined,
    distance: patch.distance === undefined
      ? existing.distance ?? undefined
      : patch.distance ?? undefined,
    distanceUnit: patch.distanceUnit === undefined
      ? existing.distanceUnit ?? undefined
      : patch.distanceUnit ?? undefined,
    performedAt: patch.performedAt === undefined
      ? existing.performedAt?.toISOString()
      : patch.performedAt ?? undefined,
    notes: patch.notes === undefined
      ? existing.notes ?? undefined
      : patch.notes ?? undefined,
  });

  database.update(workoutSets).set({
    setOrder: merged.setOrder,
    setType: merged.setType,
    status: merged.status,
    reps: merged.reps ?? null,
    weight: merged.weight ?? null,
    weightUnit: merged.weightUnit ?? null,
    rpe: merged.rpe ?? null,
    rir: merged.rir ?? null,
    durationSeconds: merged.durationSeconds ?? null,
    distance: merged.distance ?? null,
    distanceUnit: merged.distanceUnit ?? null,
    performedAt: merged.performedAt
      ? new Date(merged.performedAt)
      : null,
    notes: merged.notes ?? null,
    updatedAt: now,
  }).where(eq(workoutSets.id, existing.id)).run();

  const corrected = database
    .select()
    .from(workoutSets)
    .where(eq(workoutSets.id, existing.id))
    .limit(1)
    .all()[0];

  if (!corrected) {
    throw new Error("The corrected workout set could not be read.");
  }

  return toSetRead(corrected);
}

export function completeWorkoutSession(
  input: CompleteWorkoutSessionInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = completeWorkoutSessionInputSchema.parse(input);
  const existing = database
    .select()
    .from(workoutSessions)
    .where(eq(workoutSessions.id, parsed.workoutSessionId))
    .limit(1)
    .all()[0];

  if (!existing) {
    throw new Error("The workout session does not exist.");
  }

  if (existing.status !== "completed") {
    const completedAt = parsed.completedAt
      ? new Date(parsed.completedAt)
      : now;

    database.update(workoutSessions).set({
      status: "completed",
      completedAt,
      updatedAt: completedAt,
    }).where(eq(workoutSessions.id, existing.id)).run();
  }

  const completed = getWorkoutSession(existing.id, database);

  if (!completed) {
    throw new Error("The completed workout session could not be read.");
  }

  return completed;
}

export function getWorkoutSession(
  sessionId: string,
  database: EricOSDatabase = getDatabase(),
): WorkoutSessionRead | null {
  const parsedId = zUuid(sessionId);
  const session = database
    .select()
    .from(workoutSessions)
    .where(eq(workoutSessions.id, parsedId))
    .limit(1)
    .all()[0];

  if (!session) {
    return null;
  }

  return {
    ...toSessionSummary(session),
    exercises: database
      .select()
      .from(workoutSessionExercises)
      .where(eq(workoutSessionExercises.workoutSessionId, session.id))
      .orderBy(workoutSessionExercises.exerciseOrder)
      .all()
      .map((exercise) => readWorkoutExercise(exercise, database)),
  };
}

function zUuid(value: string) {
  return addWorkoutSetInputSchema.shape.workoutExerciseId.parse(value);
}

export function listRecentWorkoutSessions(
  limit = 5,
  database: EricOSDatabase = getDatabase(),
) {
  const parsedLimit = recentWorkoutSessionLimitSchema.parse(limit);
  const ids = database
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .orderBy(desc(workoutSessions.performedAt), desc(workoutSessions.id))
    .limit(parsedLimit)
    .all();

  return ids.flatMap(({ id }) => {
    const session = getWorkoutSession(id, database);
    return session ? [session] : [];
  });
}

export function getPreviousExercisePerformance(
  input: {
    exerciseName: string;
    limit?: number;
  },
  database: EricOSDatabase = getDatabase(),
): PreviousExercisePerformance | null {
  const parsed = previousExercisePerformanceQuerySchema.parse(input);
  const exercise = findExerciseRow(parsed.exerciseName, database);

  if (!exercise) {
    return null;
  }

  const rows = database
    .select({
      session: workoutSessions,
      workoutExercise: workoutSessionExercises,
    })
    .from(workoutSessionExercises)
    .innerJoin(
      workoutSessions,
      eq(
        workoutSessionExercises.workoutSessionId,
        workoutSessions.id,
      ),
    )
    .where(and(
      eq(workoutSessionExercises.exerciseId, exercise.id),
      eq(workoutSessions.status, "completed"),
    ))
    .orderBy(
      desc(workoutSessions.performedAt),
      desc(workoutSessions.id),
    )
    .limit(parsed.limit)
    .all();

  return {
    exercise: toExerciseIdentity(exercise, database),
    performances: rows.map(({ session, workoutExercise }) => ({
      sessionId: session.id,
      performedAt: session.performedAt,
      workoutType: session.workoutType,
      sessionName: session.sessionName,
      readiness: session.readiness,
      sorenessLevel: session.sorenessLevel,
      painLevel: session.painLevel,
      sets: database
        .select()
        .from(workoutSets)
        .where(eq(workoutSets.workoutExerciseId, workoutExercise.id))
        .orderBy(workoutSets.setOrder)
        .all()
        .map(toSetRead),
    })),
  };
}

export function getRecentNormalizedWorkoutsForContext(
  limit: number,
  database: EricOSDatabase = getDatabase(),
) {
  try {
    return listRecentWorkoutSessions(limit, database);
  } catch (error) {
    let current: unknown = error;

    while (current instanceof Error) {
      if (/no such table:\s*workout_sessions/i.test(current.message)) {
        // The production migration is separately authorized. Until then,
        // the Context Assembler must continue serving legacy workouts.
        return [];
      }

      current = current.cause;
    }

    throw error;
  }
}
