import { randomUUID } from "node:crypto";

import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import {
  exerciseCatalog,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
} from "../db/schema.js";
import {
  activeWorkoutExerciseInputSchema,
  activeWorkoutSetInputSchema,
  cancelActiveWorkoutInputSchema,
  completeActiveWorkoutInputSchema,
  correctActiveWorkoutSetInputSchema,
  createWorkoutSessionInputSchema,
  previousExercisePerformanceQuerySchema,
  skipActiveWorkoutSetInputSchema,
  type ActiveWorkoutExerciseInput,
  type ActiveWorkoutSetInput,
  type CancelActiveWorkoutInput,
  type CompleteActiveWorkoutInput,
  type CorrectActiveWorkoutSetInput,
  type CreateWorkoutSessionInput,
  type SkipActiveWorkoutSetInput,
  type WeightUnit,
} from "./contracts.js";
import {
  addWorkoutSet,
  correctWorkoutSet,
  createExerciseIdentity,
  getPreviousExercisePerformance,
  getWorkoutSession,
  resolveExerciseIdentity,
  type WorkoutExerciseRead,
  type WorkoutSessionRead,
  type WorkoutSetRead,
} from "./repository.js";

export type FitnessOperationErrorCode =
  | "NO_ACTIVE_WORKOUT"
  | "WORKOUT_ALREADY_ACTIVE"
  | "EXERCISE_NOT_IN_WORKOUT"
  | "WORKOUT_ALREADY_COMPLETED"
  | "WORKOUT_ALREADY_CANCELLED"
  | "INVALID_SET"
  | "FITNESS_OPERATION_CONFLICT";

export class FitnessOperationError extends Error {
  readonly code: FitnessOperationErrorCode;
  readonly currentWorkout?: CompactWorkout;

  constructor(
    code: FitnessOperationErrorCode,
    message: string,
    currentWorkout?: CompactWorkout,
  ) {
    super(message);
    this.name = "FitnessOperationError";
    this.code = code;
    this.currentWorkout = currentWorkout;
  }
}

export type CompactWorkoutSet = {
  setOrder: number;
  setType: WorkoutSetRead["setType"];
  status: WorkoutSetRead["status"];
  reps: number | null;
  weight: number | null;
  weightUnit: WorkoutSetRead["weightUnit"];
  rpe: number | null;
  rir: number | null;
  durationSeconds: number | null;
  distance: number | null;
  distanceUnit: WorkoutSetRead["distanceUnit"];
};

export type CompactWorkoutExercise = {
  exerciseOrder: number;
  name: string;
  plannedTarget: WorkoutExerciseRead["plannedTarget"];
  sets: CompactWorkoutSet[];
  setsTruncated: boolean;
};

export type CompactWorkout = {
  workoutType: WorkoutSessionRead["workoutType"];
  sessionName: string | null;
  status: WorkoutSessionRead["status"];
  performedAt: string;
  durationMinutes: number | null;
  readiness: number | null;
  energyBefore: number | null;
  energyAfter: number | null;
  sorenessLevel: number | null;
  painLevel: number | null;
  sleepQuality: number | null;
  exercises: CompactWorkoutExercise[];
  exercisesTruncated: boolean;
};

const maxCurrentExercises = 50;
const maxSetsPerExercise = 100;

function compactSet(set: WorkoutSetRead): CompactWorkoutSet {
  return {
    setOrder: set.setOrder,
    setType: set.setType,
    status: set.status,
    reps: set.reps,
    weight: set.weight,
    weightUnit: set.weightUnit,
    rpe: set.rpe,
    rir: set.rir,
    durationSeconds: set.durationSeconds,
    distance: set.distance,
    distanceUnit: set.distanceUnit,
  };
}

function compactExercise(
  exercise: WorkoutExerciseRead,
): CompactWorkoutExercise {
  return {
    exerciseOrder: exercise.exerciseOrder,
    name: exercise.exercise.canonicalName,
    plannedTarget: exercise.plannedTarget,
    sets: exercise.sets
      .slice(0, maxSetsPerExercise)
      .map(compactSet),
    setsTruncated: exercise.sets.length > maxSetsPerExercise,
  };
}

export function compactWorkout(
  session: WorkoutSessionRead,
): CompactWorkout {
  return {
    workoutType: session.workoutType,
    sessionName: session.sessionName,
    status: session.status,
    performedAt: session.performedAt.toISOString(),
    durationMinutes: session.durationMinutes,
    readiness: session.readiness,
    energyBefore: session.energyBefore,
    energyAfter: session.energyAfter,
    sorenessLevel: session.sorenessLevel,
    painLevel: session.painLevel,
    sleepQuality: session.sleepQuality,
    exercises: session.exercises
      .slice(0, maxCurrentExercises)
      .map(compactExercise),
    exercisesTruncated:
      session.exercises.length > maxCurrentExercises,
  };
}

function findSessionByOperationId(
  operationId: string,
  database: Pick<EricOSDatabase, "select">,
) {
  return database
    .select()
    .from(workoutSessions)
    .where(eq(workoutSessions.operationId, operationId))
    .limit(1)
    .all()[0];
}

function getActiveRows(
  database: Pick<EricOSDatabase, "select">,
) {
  return database
    .select()
    .from(workoutSessions)
    .where(eq(workoutSessions.status, "in_progress"))
    .orderBy(desc(workoutSessions.createdAt), desc(workoutSessions.id))
    .limit(2)
    .all();
}

function assertOneActiveRow(
  database: Pick<EricOSDatabase, "select">,
) {
  const active = getActiveRows(database);

  if (active.length > 1) {
    throw new FitnessOperationError(
      "FITNESS_OPERATION_CONFLICT",
      "EricOS found more than one active workout.",
    );
  }

  return active[0] ?? null;
}

function getLatestTerminalStatus(
  database: Pick<EricOSDatabase, "select">,
) {
  return database
    .select({ status: workoutSessions.status })
    .from(workoutSessions)
    .orderBy(desc(workoutSessions.updatedAt), desc(workoutSessions.id))
    .limit(1)
    .all()[0]?.status;
}

function noActiveWorkoutError(
  database: Pick<EricOSDatabase, "select">,
) {
  const latestStatus = getLatestTerminalStatus(database);

  if (latestStatus === "completed") {
    return new FitnessOperationError(
      "WORKOUT_ALREADY_COMPLETED",
      "There is no active workout; the latest workout is already completed.",
    );
  }

  if (latestStatus === "cancelled") {
    return new FitnessOperationError(
      "WORKOUT_ALREADY_CANCELLED",
      "There is no active workout; the latest workout is cancelled.",
    );
  }

  return new FitnessOperationError(
    "NO_ACTIVE_WORKOUT",
    "There is no active workout.",
  );
}

function readRequiredSession(
  sessionId: string,
  database: EricOSDatabase,
) {
  const session = getWorkoutSession(sessionId, database);

  if (!session) {
    throw new FitnessOperationError(
      "FITNESS_OPERATION_CONFLICT",
      "The workout could not be read after it was updated.",
    );
  }

  return session;
}

export function getCurrentWorkout(
  database: EricOSDatabase = getDatabase(),
) {
  const active = assertOneActiveRow(database);

  if (!active) {
    return null;
  }

  return readRequiredSession(active.id, database);
}

export function startActiveWorkout(
  input: CreateWorkoutSessionInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = createWorkoutSessionInputSchema.parse(input);
  const result = database.transaction((transaction) => {
    const existing = findSessionByOperationId(
      parsed.operationId,
      transaction,
    );

    if (existing) {
      return { created: false, sessionId: existing.id };
    }

    const active = assertOneActiveRow(transaction);

    if (active) {
      const current = readRequiredSession(active.id, database);
      throw new FitnessOperationError(
        "WORKOUT_ALREADY_ACTIVE",
        "A workout is already active.",
        compactWorkout(current),
      );
    }

    const sessionId = randomUUID();

    transaction.insert(workoutSessions).values({
      id: sessionId,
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

    return { created: true, sessionId };
  }, { behavior: "immediate" });

  return {
    created: result.created,
    session: readRequiredSession(result.sessionId, database),
  };
}

function findExerciseByOperationId(
  operationId: string,
  database: Pick<EricOSDatabase, "select">,
) {
  return database
    .select()
    .from(workoutSessionExercises)
    .where(eq(workoutSessionExercises.operationId, operationId))
    .limit(1)
    .all()[0];
}

export function appendExerciseToActiveWorkout(
  input: ActiveWorkoutExerciseInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = activeWorkoutExerciseInputSchema.parse(input);
  const activeBeforeIdentity = assertOneActiveRow(database);

  if (!activeBeforeIdentity) {
    throw noActiveWorkoutError(database);
  }

  const identity = resolveExerciseIdentity(
    parsed.exerciseName,
    database,
  ) ?? createExerciseIdentity({
    canonicalName: parsed.exerciseName,
  }, database, now).exercise;
  const result = database.transaction((transaction) => {
    const existing = findExerciseByOperationId(
      parsed.operationId,
      transaction,
    );

    if (existing) {
      return {
        created: false,
        sessionId: existing.workoutSessionId,
        exerciseId: existing.id,
      };
    }

    const active = assertOneActiveRow(transaction);

    if (!active) {
      throw noActiveWorkoutError(transaction);
    }

    const latestExercise = transaction
      .select({ order: workoutSessionExercises.exerciseOrder })
      .from(workoutSessionExercises)
      .where(eq(
        workoutSessionExercises.workoutSessionId,
        active.id,
      ))
      .orderBy(desc(workoutSessionExercises.exerciseOrder))
      .limit(1)
      .all()[0];
    const exerciseId = randomUUID();

    transaction.insert(workoutSessionExercises).values({
      id: exerciseId,
      operationId: parsed.operationId,
      workoutSessionId: active.id,
      exerciseId: identity.id,
      displayName: identity.canonicalName,
      exerciseOrder: (latestExercise?.order ?? 0) + 1,
      plannedTarget: parsed.plannedTarget ?? null,
      notes: null,
      createdAt: now,
      updatedAt: now,
    }).run();

    return {
      created: true,
      sessionId: active.id,
      exerciseId,
    };
  }, { behavior: "immediate" });
  const session = readRequiredSession(result.sessionId, database);
  const exercise = session.exercises.find(
    (candidate) => candidate.id === result.exerciseId,
  );

  if (!exercise) {
    throw new FitnessOperationError(
      "FITNESS_OPERATION_CONFLICT",
      "The workout exercise could not be read after it was added.",
    );
  }

  return { created: result.created, exercise, session };
}

function findSetByOperationId(
  operationId: string,
  database: Pick<EricOSDatabase, "select">,
) {
  return database
    .select()
    .from(workoutSets)
    .where(eq(workoutSets.operationId, operationId))
    .limit(1)
    .all()[0];
}

function findTargetExercise(
  sessionId: string,
  exerciseName: string | undefined,
  database: EricOSDatabase,
) {
  if (!exerciseName) {
    return database
      .select()
      .from(workoutSessionExercises)
      .where(eq(workoutSessionExercises.workoutSessionId, sessionId))
      .orderBy(desc(workoutSessionExercises.exerciseOrder))
      .limit(1)
      .all()[0];
  }

  const identity = resolveExerciseIdentity(exerciseName, database);

  if (!identity) {
    return undefined;
  }

  return database
    .select()
    .from(workoutSessionExercises)
    .where(and(
      eq(workoutSessionExercises.workoutSessionId, sessionId),
      eq(workoutSessionExercises.exerciseId, identity.id),
    ))
    .orderBy(desc(workoutSessionExercises.exerciseOrder))
    .limit(1)
    .all()[0];
}

function getExerciseCanonicalName(
  exerciseId: string,
  database: Pick<EricOSDatabase, "select">,
) {
  return database
    .select({ name: exerciseCatalog.canonicalName })
    .from(exerciseCatalog)
    .where(eq(exerciseCatalog.id, exerciseId))
    .limit(1)
    .all()[0]?.name;
}

export function logSetInActiveWorkout(
  input: ActiveWorkoutSetInput,
  options: {
    database?: EricOSDatabase;
    now?: Date;
    defaultWeightUnit?: WeightUnit;
  } = {},
) {
  const parsed = activeWorkoutSetInputSchema.parse(input);
  const database = options.database ?? getDatabase();
  const now = options.now ?? new Date();
  const defaultWeightUnit = options.defaultWeightUnit ?? "lb";
  const result = database.transaction((transaction) => {
    const existing = findSetByOperationId(
      parsed.operationId,
      transaction,
    );

    if (existing) {
      const exercise = transaction
        .select()
        .from(workoutSessionExercises)
        .where(eq(
          workoutSessionExercises.id,
          existing.workoutExerciseId,
        ))
        .limit(1)
        .all()[0];

      if (!exercise) {
        throw new FitnessOperationError(
          "FITNESS_OPERATION_CONFLICT",
          "The logged set no longer has a workout exercise.",
        );
      }

      return {
        created: false,
        sessionId: exercise.workoutSessionId,
        exercise,
        set: existing,
      };
    }

    const active = assertOneActiveRow(transaction);

    if (!active) {
      throw noActiveWorkoutError(transaction);
    }

    const exercise = findTargetExercise(
      active.id,
      parsed.exerciseName,
      database,
    );

    if (!exercise) {
      throw new FitnessOperationError(
        "EXERCISE_NOT_IN_WORKOUT",
        "The requested exercise is not in the active workout.",
      );
    }

    const latestSet = transaction
      .select({ order: workoutSets.setOrder })
      .from(workoutSets)
      .where(eq(workoutSets.workoutExerciseId, exercise.id))
      .orderBy(desc(workoutSets.setOrder))
      .limit(1)
      .all()[0];
    const setResult = addWorkoutSet({
      operationId: parsed.operationId,
      workoutExerciseId: exercise.id,
      setOrder: (latestSet?.order ?? 0) + 1,
      setType: parsed.setType,
      status: "completed",
      reps: parsed.reps,
      weight: parsed.weight,
      weightUnit: parsed.weight === undefined
        ? undefined
        : parsed.weightUnit ?? defaultWeightUnit,
      rpe: parsed.rpe,
      rir: parsed.rir,
      durationSeconds: parsed.durationSeconds,
      distance: parsed.distance,
      distanceUnit: parsed.distanceUnit,
    }, database, now);

    return {
      created: setResult.created,
      sessionId: active.id,
      exercise,
      set: setResult.set,
    };
  }, { behavior: "immediate" });
  const exerciseName = getExerciseCanonicalName(
    result.exercise.exerciseId,
    database,
  );

  if (!exerciseName) {
    throw new FitnessOperationError(
      "FITNESS_OPERATION_CONFLICT",
      "The logged set exercise identity could not be read.",
    );
  }

  return {
    created: result.created,
    exerciseName,
    set: compactSet(result.set),
  };
}

export function skipSetInActiveWorkout(
  input: SkipActiveWorkoutSetInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = skipActiveWorkoutSetInputSchema.parse(input);
  const active = assertOneActiveRow(database);

  if (!active) {
    throw noActiveWorkoutError(database);
  }

  const exercise = findTargetExercise(
    active.id,
    parsed.exerciseName,
    database,
  );

  if (!exercise) {
    throw new FitnessOperationError(
      "EXERCISE_NOT_IN_WORKOUT",
      "The requested exercise is not in the active workout.",
    );
  }

  return logSkippedSetTransactionally(
    parsed,
    exercise.id,
    database,
    now,
  );
}

function logSkippedSetTransactionally(
  input: z.infer<typeof skipActiveWorkoutSetInputSchema>,
  expectedExerciseId: string,
  database: EricOSDatabase,
  now: Date,
) {
  const result = database.transaction((transaction) => {
    const existing = findSetByOperationId(input.operationId, transaction);

    if (existing) {
      const exercise = transaction
        .select()
        .from(workoutSessionExercises)
        .where(eq(
          workoutSessionExercises.id,
          existing.workoutExerciseId,
        ))
        .limit(1)
        .all()[0];

      if (!exercise) {
        throw new FitnessOperationError(
          "FITNESS_OPERATION_CONFLICT",
          "The skipped set no longer has a workout exercise.",
        );
      }

      return { created: false, exercise, set: existing };
    }

    const active = assertOneActiveRow(transaction);

    if (!active) {
      throw noActiveWorkoutError(transaction);
    }

    const exercise = transaction
      .select()
      .from(workoutSessionExercises)
      .where(and(
        eq(workoutSessionExercises.id, expectedExerciseId),
        eq(workoutSessionExercises.workoutSessionId, active.id),
      ))
      .limit(1)
      .all()[0];

    if (!exercise) {
      throw new FitnessOperationError(
        "EXERCISE_NOT_IN_WORKOUT",
        "The requested exercise is not in the active workout.",
      );
    }

    const latestSet = transaction
      .select({ order: workoutSets.setOrder })
      .from(workoutSets)
      .where(eq(workoutSets.workoutExerciseId, exercise.id))
      .orderBy(desc(workoutSets.setOrder))
      .limit(1)
      .all()[0];
    const setResult = addWorkoutSet({
      operationId: input.operationId,
      workoutExerciseId: exercise.id,
      setOrder: (latestSet?.order ?? 0) + 1,
      setType: input.setType,
      status: "skipped",
    }, database, now);

    return {
      created: setResult.created,
      exercise,
      set: setResult.set,
    };
  }, { behavior: "immediate" });
  const exerciseName = getExerciseCanonicalName(
    result.exercise.exerciseId,
    database,
  );

  if (!exerciseName) {
    throw new FitnessOperationError(
      "FITNESS_OPERATION_CONFLICT",
      "The skipped set exercise identity could not be read.",
    );
  }

  return {
    created: result.created,
    exerciseName,
    set: compactSet(result.set),
  };
}

function findTargetSet(
  sessionId: string,
  exerciseName: string | undefined,
  setOrder: number | undefined,
  database: EricOSDatabase,
) {
  const exercise = findTargetExercise(
    sessionId,
    exerciseName,
    database,
  );

  if (!exercise) {
    throw new FitnessOperationError(
      "EXERCISE_NOT_IN_WORKOUT",
      "The requested exercise is not in the active workout.",
    );
  }

  const query = database
    .select()
    .from(workoutSets)
    .where(setOrder === undefined
      ? eq(workoutSets.workoutExerciseId, exercise.id)
      : and(
          eq(workoutSets.workoutExerciseId, exercise.id),
          eq(workoutSets.setOrder, setOrder),
        ))
    .orderBy(desc(workoutSets.setOrder))
    .limit(1)
    .all()[0];

  if (!query) {
    throw new FitnessOperationError(
      "INVALID_SET",
      "The requested set does not exist in the active workout.",
    );
  }

  return { exercise, set: query };
}

export function correctSetInActiveWorkout(
  input: CorrectActiveWorkoutSetInput,
  options: {
    database?: EricOSDatabase;
    now?: Date;
    defaultWeightUnit?: WeightUnit;
  } = {},
) {
  const parsed = correctActiveWorkoutSetInputSchema.parse(input);
  const database = options.database ?? getDatabase();
  const now = options.now ?? new Date();
  const defaultWeightUnit = options.defaultWeightUnit ?? "lb";

  try {
    return database.transaction(() => {
      const active = assertOneActiveRow(database);

      if (!active) {
        throw noActiveWorkoutError(database);
      }

      const target = findTargetSet(
        active.id,
        parsed.exerciseName,
        parsed.setOrder,
        database,
      );
      const corrected = correctWorkoutSet({
        setId: target.set.id,
        setType: parsed.setType,
        reps: parsed.reps,
        weight: parsed.weight,
        weightUnit: parsed.weightUnit !== undefined
          ? parsed.weightUnit
          : parsed.weight === undefined
            ? undefined
            : parsed.weight === null
              ? null
              : target.set.weightUnit ?? defaultWeightUnit,
        rpe: parsed.rpe,
        rir: parsed.rir,
        durationSeconds: parsed.durationSeconds,
        distance: parsed.distance,
        distanceUnit: parsed.distanceUnit !== undefined
          ? parsed.distanceUnit
          : parsed.distance === undefined
            ? undefined
            : parsed.distance === null
              ? null
              : target.set.distanceUnit,
      }, database, now);
      const exerciseName = getExerciseCanonicalName(
        target.exercise.exerciseId,
        database,
      );

      if (!exerciseName) {
        throw new FitnessOperationError(
          "FITNESS_OPERATION_CONFLICT",
          "The corrected set exercise identity could not be read.",
        );
      }

      return {
        exerciseName,
        set: compactSet(corrected),
      };
    }, { behavior: "immediate" });
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new FitnessOperationError(
        "INVALID_SET",
        "The set correction is invalid.",
      );
    }

    throw error;
  }
}

function summarizeSession(session: WorkoutSessionRead) {
  const sets = session.exercises.flatMap((exercise) => exercise.sets);

  return {
    workoutType: session.workoutType,
    sessionName: session.sessionName,
    status: session.status,
    exerciseCount: session.exercises.length,
    completedSetCount: sets.filter(
      (set) => set.status === "completed",
    ).length,
    skippedSetCount: sets.filter(
      (set) => set.status === "skipped",
    ).length,
    durationMinutes: session.durationMinutes,
  };
}

export function completeActiveWorkout(
  input: CompleteActiveWorkoutInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = completeActiveWorkoutInputSchema.parse(input);
  const sessionId = database.transaction((transaction) => {
    const active = assertOneActiveRow(transaction);

    if (!active) {
      throw noActiveWorkoutError(transaction);
    }

    transaction.update(workoutSessions).set({
      status: "completed",
      durationMinutes:
        parsed.durationMinutes ?? active.durationMinutes,
      energyAfter: parsed.energyAfter ?? active.energyAfter,
      sorenessLevel:
        parsed.sorenessLevel ?? active.sorenessLevel,
      painLevel: parsed.painLevel ?? active.painLevel,
      sorenessNotes:
        parsed.sorenessNotes ?? active.sorenessNotes,
      painNotes: parsed.painNotes ?? active.painNotes,
      recoveryNotes:
        parsed.recoveryNotes ?? active.recoveryNotes,
      completedAt: now,
      updatedAt: now,
    }).where(eq(workoutSessions.id, active.id)).run();

    return active.id;
  }, { behavior: "immediate" });

  return summarizeSession(readRequiredSession(sessionId, database));
}

export function cancelActiveWorkout(
  input: CancelActiveWorkoutInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  cancelActiveWorkoutInputSchema.parse(input);
  const sessionId = database.transaction((transaction) => {
    const active = assertOneActiveRow(transaction);

    if (!active) {
      throw noActiveWorkoutError(transaction);
    }

    transaction.update(workoutSessions).set({
      status: "cancelled",
      updatedAt: now,
    }).where(eq(workoutSessions.id, active.id)).run();

    return active.id;
  }, { behavior: "immediate" });

  return summarizeSession(readRequiredSession(sessionId, database));
}

export function getPreviousPerformanceForExercise(
  input: { exerciseName: string; limit?: number },
  database: EricOSDatabase = getDatabase(),
) {
  const parsed = previousExercisePerformanceQuerySchema.parse(input);
  const previous = getPreviousExercisePerformance(parsed, database);

  if (!previous) {
    return null;
  }

  return {
    exerciseName: previous.exercise.canonicalName,
    performances: previous.performances.map((performance) => ({
      performedAt: performance.performedAt.toISOString(),
      workoutType: performance.workoutType,
      sessionName: performance.sessionName,
      readiness: performance.readiness,
      sorenessLevel: performance.sorenessLevel,
      painLevel: performance.painLevel,
      sets: performance.sets.map(compactSet),
    })),
  };
}
