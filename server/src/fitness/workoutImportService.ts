import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";

import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import {
  workoutSessions,
} from "../db/schema.js";
import {
  addWorkoutExercise,
  addWorkoutSet,
  completeWorkoutSession,
  createWorkoutSession,
  getWorkoutSession,
} from "./repository.js";
import {
  confirmWorkoutImportInputSchema,
  type ConfirmWorkoutImportInput,
} from "./importContracts.js";
import {
  parseWorkoutImport,
} from "./workoutImportParser.js";
import type {
  FitnessConfiguration,
} from "./config.js";

export type WorkoutImportErrorCode =
  | "WORKOUT_IMPORT_UNRESOLVED"
  | "WORKOUT_IMPORT_UNMATCHED_EXERCISE"
  | "WORKOUT_IMPORT_ACTIVE_CONFLICT"
  | "WORKOUT_IMPORT_OPERATION_CONFLICT";

export class WorkoutImportError extends Error {
  readonly code: WorkoutImportErrorCode;

  constructor(code: WorkoutImportErrorCode, message: string) {
    super(message);
    this.name = "WorkoutImportError";
    this.code = code;
  }
}

type ConfirmWorkoutImportOptions = {
  database?: EricOSDatabase;
  configuration: FitnessConfiguration;
  now?: Date;
};

function childOperationId(
  importOperationId: string,
  kind: "exercise" | "set",
  exerciseOrder: number,
  setOrder?: number,
) {
  const digest = createHash("sha256")
    .update([
      importOperationId,
      kind,
      exerciseOrder,
      setOrder ?? 0,
    ].join(":"))
    .digest("hex")
    .slice(0, 48);

  return `workout-import:${kind}:${digest}`;
}

function summarizeImportedSession(
  sessionId: string,
  database: EricOSDatabase,
  duplicate: boolean,
) {
  const session = getWorkoutSession(sessionId, database);

  if (!session) {
    throw new WorkoutImportError(
      "WORKOUT_IMPORT_OPERATION_CONFLICT",
      "The imported workout could not be read after confirmation.",
    );
  }

  return {
    duplicate,
    status: session.status,
    workoutType: session.workoutType,
    sessionName: session.sessionName,
    performedAt: session.performedAt.toISOString(),
    exerciseCount: session.exercises.length,
    setCount: session.exercises.reduce(
      (count, exercise) => count + exercise.sets.length,
      0,
    ),
  };
}

export function confirmWorkoutImport(
  input: ConfirmWorkoutImportInput,
  options: ConfirmWorkoutImportOptions,
) {
  const parsed = confirmWorkoutImportInputSchema.parse(input);
  const database = options.database ?? getDatabase();
  const now = options.now ?? new Date();
  const preview = parseWorkoutImport({
    rawNote: parsed.rawNote,
    performedAt: parsed.performedAt,
    workoutTypeOverride: parsed.workoutTypeOverride,
  }, {
    database,
    defaultWeightUnit: options.configuration.defaultWeightUnit,
    now,
  });

  if (!preview.canConfirm || preview.session.workoutType === null) {
    throw new WorkoutImportError(
      "WORKOUT_IMPORT_UNRESOLVED",
      "The workout import still contains unresolved items.",
    );
  }

  const workoutType = preview.session.workoutType;

  if (preview.unmatchedExerciseCount > 0 &&
      !parsed.confirmUnmatchedExercises) {
    throw new WorkoutImportError(
      "WORKOUT_IMPORT_UNMATCHED_EXERCISE",
      "Unmatched exercises require explicit creation confirmation.",
    );
  }

  const result = database.transaction((transaction) => {
    const transactionalDatabase = transaction as unknown as EricOSDatabase;
    const existing = transaction
      .select({
        id: workoutSessions.id,
        status: workoutSessions.status,
      })
      .from(workoutSessions)
      .where(eq(workoutSessions.operationId, parsed.operationId))
      .limit(1)
      .all()[0];

    if (existing) {
      if (existing.status !== "completed") {
        throw new WorkoutImportError(
          "WORKOUT_IMPORT_OPERATION_CONFLICT",
          "The import operation is reserved by an incomplete workout.",
        );
      }

      return { sessionId: existing.id, duplicate: true };
    }

    const active = transaction
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(eq(workoutSessions.status, "in_progress"))
      .limit(1)
      .all()[0];

    if (active) {
      throw new WorkoutImportError(
        "WORKOUT_IMPORT_ACTIVE_CONFLICT",
        "Finish or cancel the active workout before importing a separate completed workout.",
      );
    }

    const createdSession = createWorkoutSession({
      operationId: parsed.operationId,
      performedAt: preview.session.performedAt,
      workoutType,
      sessionName: preview.session.sessionName ?? undefined,
      readiness: preview.session.readiness ?? undefined,
      energyBefore: preview.session.energyBefore ?? undefined,
      energyAfter: preview.session.energyAfter ?? undefined,
      sorenessLevel: preview.session.sorenessLevel ?? undefined,
      painLevel: preview.session.painLevel ?? undefined,
      sleepQuality: preview.session.sleepQuality ?? undefined,
      painNotes: preview.session.painNotes ?? undefined,
    }, transactionalDatabase, now);

    if (!createdSession.created) {
      throw new WorkoutImportError(
        "WORKOUT_IMPORT_OPERATION_CONFLICT",
        "The import operation could not reserve a new workout.",
      );
    }

    for (const exercise of preview.exercises) {
      const addedExercise = addWorkoutExercise({
        operationId: childOperationId(
          parsed.operationId,
          "exercise",
          exercise.exerciseOrder,
        ),
        workoutSessionId: createdSession.session.id,
        exerciseName: exercise.canonicalName ?? exercise.sourceName,
        displayName: exercise.canonicalName ?? exercise.sourceName,
        exerciseOrder: exercise.exerciseOrder,
      }, transactionalDatabase, now);

      for (const set of exercise.sets) {
        addWorkoutSet({
          operationId: childOperationId(
            parsed.operationId,
            "set",
            exercise.exerciseOrder,
            set.setOrder,
          ),
          workoutExerciseId: addedExercise.exercise.id,
          setOrder: set.setOrder,
          setType: set.setType,
          status: "completed",
          reps: set.reps ?? undefined,
          weight: set.weight ?? undefined,
          weightUnit: set.weightUnit ?? undefined,
          rpe: set.rpe ?? undefined,
          rir: set.rir ?? undefined,
          durationSeconds: set.durationSeconds ?? undefined,
          distance: set.distance ?? undefined,
          distanceUnit: set.distanceUnit ?? undefined,
          performedAt: preview.session.performedAt,
        }, transactionalDatabase, now);
      }
    }

    completeWorkoutSession({
      workoutSessionId: createdSession.session.id,
      completedAt: now.toISOString(),
    }, transactionalDatabase, now);

    return {
      sessionId: createdSession.session.id,
      duplicate: false,
    };
  }, { behavior: "immediate" });

  return summarizeImportedSession(
    result.sessionId,
    database,
    result.duplicate,
  );
}
