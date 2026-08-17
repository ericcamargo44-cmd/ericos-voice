import { z } from "zod";

import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import {
  activeWorkoutExerciseInputSchema,
  activeWorkoutSetInputSchema,
  cancelActiveWorkout,
  cancelActiveWorkoutInputSchema,
  compactWorkout,
  completeActiveWorkout,
  completeActiveWorkoutInputSchema,
  correctActiveWorkoutSetInputSchema,
  correctSetInActiveWorkout,
  FitnessOperationError,
  getCurrentWorkout,
  getFitnessConfiguration,
  listRecentWorkoutSessions,
  getPreviousPerformanceForExercise,
  logSetInActiveWorkout,
  previousExercisePerformanceQuerySchema,
  skipActiveWorkoutSetInputSchema,
  skipSetInActiveWorkout,
  startActiveWorkout,
  appendExerciseToActiveWorkout,
  createWorkoutSessionInputSchema,
  type FitnessConfiguration,
} from "../fitness/index.js";
import type { ToolDefinition } from "./registry.js";

const emptyInputSchema = z.object({}).strict();

type FitnessToolDependencies = {
  database?: EricOSDatabase;
  now?: () => Date;
  configuration?: FitnessConfiguration;
};

const normalizedHistoryInputSchema = z.object({
  limit: z.number().int().min(1).max(20).default(12),
}).strict();

function toFitnessFailure(error: FitnessOperationError) {
  return {
    ok: false as const,
    code: error.code,
    message: error.message,
    currentWorkout: error.currentWorkout,
  };
}

function runFitnessOperation<Result>(
  operation: () => Result,
) {
  try {
    return operation();
  } catch (error) {
    if (error instanceof FitnessOperationError) {
      return toFitnessFailure(error);
    }

    throw error;
  }
}

function writeAuditInput(input: unknown) {
  const value = input as Record<string, unknown>;
  const fields = Object.keys(value)
    .filter((field) => field !== "operationId")
    .filter((field) => value[field] !== undefined)
    .sort();

  return {
    hasOperationId: typeof value.operationId === "string",
    fields,
  };
}

function readAuditInput(input: unknown) {
  const value = input as Record<string, unknown>;

  return {
    limit: typeof value.limit === "number"
      ? value.limit
      : undefined,
    hasExerciseName: typeof value.exerciseName === "string",
  };
}

function fitnessAuditOutput(output: unknown) {
  const value = output as Record<string, unknown>;
  const workout = value.workout as
    | { status?: unknown; exercises?: unknown[] }
    | undefined;
  const currentWorkout = value.currentWorkout as
    | { status?: unknown; exercises?: unknown[] }
    | undefined;
  const performances = Array.isArray(value.performances)
    ? value.performances
    : [];

  return {
    ok: value.ok === true,
    code: typeof value.code === "string" ? value.code : undefined,
    action: typeof value.action === "string"
      ? value.action
      : undefined,
    duplicate: value.duplicate === true,
    active: typeof value.active === "boolean"
      ? value.active
      : undefined,
    workoutStatus:
      typeof workout?.status === "string"
        ? workout.status
        : typeof currentWorkout?.status === "string"
          ? currentWorkout.status
          : typeof value.workoutStatus === "string"
            ? value.workoutStatus
            : typeof value.status === "string"
              ? value.status
              : undefined,
    exerciseCount: Array.isArray(workout?.exercises)
      ? workout.exercises.length
      : typeof value.exerciseCount === "number"
        ? value.exerciseCount
        : undefined,
    performanceCount: performances.length || undefined,
    completedSetCount: typeof value.completedSetCount === "number"
      ? value.completedSetCount
      : undefined,
    skippedSetCount: typeof value.skippedSetCount === "number"
      ? value.skippedSetCount
      : undefined,
  };
}

export function createFitnessToolDefinitions(
  dependencies: FitnessToolDependencies = {},
): Record<string, ToolDefinition> {
  const database = dependencies.database ?? getDatabase();
  const now = dependencies.now ?? (() => new Date());
  const configuration = dependencies.configuration ??
    getFitnessConfiguration();

  return {
    start_workout_session: {
      name: "start_workout_session",
      description:
        "Start one persisted normalized workout when no workout is active.",
      access: "write",
      approvalRequired: false,
      inputSchema: createWorkoutSessionInputSchema,
      auditInput: writeAuditInput,
      auditOutput: fitnessAuditOutput,
      execute: (input) => runFitnessOperation(() => {
        const result = startActiveWorkout(
          createWorkoutSessionInputSchema.parse(input),
          database,
          now(),
        );

        return {
          ok: true,
          action: result.created ? "started" : "already_started",
          duplicate: !result.created,
          workout: compactWorkout(result.session),
        };
      }),
    },
    add_workout_exercise: {
      name: "add_workout_exercise",
      description:
        "Resolve or create an exercise and append it to the active workout.",
      access: "write",
      approvalRequired: false,
      inputSchema: activeWorkoutExerciseInputSchema,
      auditInput: writeAuditInput,
      auditOutput: fitnessAuditOutput,
      execute: (input) => runFitnessOperation(() => {
        const result = appendExerciseToActiveWorkout(
          activeWorkoutExerciseInputSchema.parse(input),
          database,
          now(),
        );

        return {
          ok: true,
          action: result.created ? "exercise_added" : "already_added",
          duplicate: !result.created,
          exerciseName: result.exercise.exercise.canonicalName,
          exerciseOrder: result.exercise.exerciseOrder,
          workoutStatus: result.session.status,
        };
      }),
    },
    log_workout_set: {
      name: "log_workout_set",
      description:
        "Append one individual completed set to an exercise in the active workout.",
      access: "write",
      approvalRequired: false,
      inputSchema: activeWorkoutSetInputSchema,
      auditInput: writeAuditInput,
      auditOutput: fitnessAuditOutput,
      execute: (input) => runFitnessOperation(() => {
        const result = logSetInActiveWorkout(
          activeWorkoutSetInputSchema.parse(input), {
          database,
          now: now(),
          defaultWeightUnit: configuration.defaultWeightUnit,
        });

        return {
          ok: true,
          action: result.created ? "set_logged" : "already_logged",
          duplicate: !result.created,
          exerciseName: result.exerciseName,
          set: result.set,
        };
      }),
    },
    correct_workout_set: {
      name: "correct_workout_set",
      description:
        "Correct the latest or explicitly ordered set for an exercise in the active workout.",
      access: "write",
      approvalRequired: false,
      inputSchema: correctActiveWorkoutSetInputSchema,
      auditInput: writeAuditInput,
      auditOutput: fitnessAuditOutput,
      execute: (input) => runFitnessOperation(() => {
        const result = correctSetInActiveWorkout(
          correctActiveWorkoutSetInputSchema.parse(input), {
          database,
          now: now(),
          defaultWeightUnit: configuration.defaultWeightUnit,
        });

        return {
          ok: true,
          action: "set_corrected",
          exerciseName: result.exerciseName,
          set: result.set,
        };
      }),
    },
    skip_workout_set: {
      name: "skip_workout_set",
      description:
        "Append one skipped set without fabricated performance metrics.",
      access: "write",
      approvalRequired: false,
      inputSchema: skipActiveWorkoutSetInputSchema,
      auditInput: writeAuditInput,
      auditOutput: fitnessAuditOutput,
      execute: (input) => runFitnessOperation(() => {
        const result = skipSetInActiveWorkout(
          skipActiveWorkoutSetInputSchema.parse(input),
          database,
          now(),
        );

        return {
          ok: true,
          action: result.created ? "set_skipped" : "already_skipped",
          duplicate: !result.created,
          exerciseName: result.exerciseName,
          set: result.set,
        };
      }),
    },
    get_current_workout: {
      name: "get_current_workout",
      description:
        "Return a compact bounded projection of the active normalized workout.",
      access: "read",
      approvalRequired: false,
      inputSchema: emptyInputSchema,
      auditInput: () => ({}),
      auditOutput: fitnessAuditOutput,
      execute: () => runFitnessOperation(() => {
        const current = getCurrentWorkout(database);

        return current
          ? {
              ok: true,
              active: true,
              workout: compactWorkout(current),
            }
          : {
              ok: true,
              active: false,
              workout: null,
            };
      }),
    },
    get_previous_exercise_performance: {
      name: "get_previous_exercise_performance",
      description:
        "Return one to five prior completed performances for an exercise.",
      access: "read",
      approvalRequired: false,
      inputSchema: previousExercisePerformanceQuerySchema,
      auditInput: readAuditInput,
      auditOutput: fitnessAuditOutput,
      execute: (input) => runFitnessOperation(() => {
        const previous = getPreviousPerformanceForExercise(
          previousExercisePerformanceQuerySchema.parse(input),
          database,
        );

        return previous
          ? {
              ok: true,
              found: true,
              ...previous,
            }
          : {
              ok: true,
              found: false,
              performances: [],
            };
      }),
    },
    get_normalized_workout_history: {
      name: "get_normalized_workout_history",
      description:
        "Return newest-first terminal normalized workout history using a bounded presentation-safe projection.",
      access: "read",
      approvalRequired: false,
      inputSchema: normalizedHistoryInputSchema,
      auditInput: readAuditInput,
      auditOutput: (output) => ({
        ok: (output as { ok?: unknown }).ok === true,
        workoutCount: Array.isArray((output as { workouts?: unknown }).workouts)
          ? (output as { workouts: unknown[] }).workouts.length
          : 0,
      }),
      execute: (input) => {
        const { limit } = normalizedHistoryInputSchema.parse(input);
        const workouts = listRecentWorkoutSessions(limit, database)
          .filter((session) => session.status !== "in_progress")
          .map(compactWorkout);
        return { ok: true, workouts, workoutCount: workouts.length };
      },
    },
    complete_workout_session: {
      name: "complete_workout_session",
      description:
        "Complete the active workout and return a compact persisted summary.",
      access: "write",
      approvalRequired: false,
      inputSchema: completeActiveWorkoutInputSchema,
      auditInput: writeAuditInput,
      auditOutput: fitnessAuditOutput,
      execute: (input) => runFitnessOperation(() => ({
        ok: true,
        action: "workout_completed",
        ...completeActiveWorkout(
          completeActiveWorkoutInputSchema.parse(input),
          database,
          now(),
        ),
      })),
    },
    cancel_workout_session: {
      name: "cancel_workout_session",
      description:
        "Cancel the active workout without deleting its recorded history.",
      access: "write",
      approvalRequired: false,
      inputSchema: cancelActiveWorkoutInputSchema,
      auditInput: writeAuditInput,
      auditOutput: fitnessAuditOutput,
      execute: (input) => runFitnessOperation(() => ({
        ok: true,
        action: "workout_cancelled",
        ...cancelActiveWorkout(
          cancelActiveWorkoutInputSchema.parse(input),
          database,
          now(),
        ),
      })),
    },
  };
}
