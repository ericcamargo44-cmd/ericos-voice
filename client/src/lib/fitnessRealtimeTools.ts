import { tool } from "@openai/agents/realtime";
import { z } from "zod";

const workoutTypeSchema = z.enum([
  "push",
  "pull",
  "legs",
  "upper",
  "lower",
  "basketball",
  "cardio",
  "recovery",
  "mobility",
  "mixed",
  "other",
]);
const setTypeSchema = z.enum([
  "warmup",
  "working",
  "backoff",
  "drop",
  "failure",
  "timed",
  "other",
]);
const weightUnitSchema = z.enum(["lb", "kg"]);
const distanceUnitSchema = z.enum(["m", "km", "ft", "mi"]);

type FitnessRealtimeToolDependencies = {
  callTool: (
    toolName: string,
    input: Record<string, unknown>,
  ) => Promise<unknown>;
  getOperationId: (
    action: string,
    input: Record<string, unknown>,
  ) => string;
  recordActivity: () => void;
  activateWorkout: () => void;
};

function compactResult(value: unknown) {
  return JSON.stringify(value);
}

export function createFitnessRealtimeTools(
  dependencies: FitnessRealtimeToolDependencies,
) {
  const startWorkoutSessionTool = tool({
    name: "start_workout_session",
    description:
      "Start a new persisted normalized workout. Do not use when one is already active.",
    parameters: z.object({
      workoutType: workoutTypeSchema,
      sessionName: z.string().max(200).optional(),
      durationMinutes: z.number().int().min(1).max(600).optional(),
      basketballMinutes: z.number().int().min(1).max(600).optional(),
      readiness: z.number().int().min(1).max(10).optional(),
      energyBefore: z.number().int().min(1).max(10).optional(),
      sorenessLevel: z.number().int().min(0).max(10).optional(),
      painLevel: z.number().int().min(0).max(10).optional(),
      sleepQuality: z.number().int().min(1).max(10).optional(),
      sorenessNotes: z.string().max(2_000).optional(),
      painNotes: z.string().max(2_000).optional(),
      recoveryNotes: z.string().max(2_000).optional(),
    }).strict(),
    async execute(input) {
      dependencies.activateWorkout();
      dependencies.recordActivity();

      return compactResult(await dependencies.callTool(
        "start_workout_session",
        {
          ...input,
          operationId: dependencies.getOperationId(
            "start_workout_session",
            input,
          ),
        },
      ));
    },
  });

  const addWorkoutExerciseTool = tool({
    name: "add_workout_exercise",
    description:
      "Resolve an exercise name and append it to the active workout.",
    parameters: z.object({
      exerciseName: z.string().min(1).max(200),
      plannedTarget: z.object({
        sets: z.number().int().min(1).max(100).optional(),
        repsMin: z.number().int().min(1).max(1_000).optional(),
        repsMax: z.number().int().min(1).max(1_000).optional(),
        weight: z.number().min(0).max(5_000).optional(),
        weightUnit: weightUnitSchema.optional(),
        targetRpe: z.number().min(1).max(10).optional(),
        targetRir: z.number().min(0).max(10).optional(),
      }).strict().optional(),
    }).strict(),
    async execute(input) {
      dependencies.activateWorkout();
      dependencies.recordActivity();

      return compactResult(await dependencies.callTool(
        "add_workout_exercise",
        {
          ...input,
          operationId: dependencies.getOperationId(
            "add_workout_exercise",
            input,
          ),
        },
      ));
    },
  });

  const logWorkoutSetTool = tool({
    name: "log_workout_set",
    description:
      "Log one completed set. Omit exerciseName only for the latest exercise in the active workout.",
    parameters: z.object({
      exerciseName: z.string().min(1).max(200).optional(),
      setType: setTypeSchema.optional(),
      reps: z.number().int().min(1).max(1_000).optional(),
      weight: z.number().min(0).max(5_000).optional(),
      weightUnit: weightUnitSchema.optional(),
      rpe: z.number().min(1).max(10).optional(),
      rir: z.number().min(0).max(10).optional(),
      durationSeconds: z.number().int().min(1).max(86_400).optional(),
      distance: z.number().positive().max(1_000_000).optional(),
      distanceUnit: distanceUnitSchema.optional(),
    }).strict(),
    async execute(input) {
      dependencies.activateWorkout();
      dependencies.recordActivity();

      return compactResult(await dependencies.callTool(
        "log_workout_set",
        {
          ...input,
          operationId: dependencies.getOperationId(
            "log_workout_set",
            input,
          ),
        },
      ));
    },
  });

  const correctWorkoutSetTool = tool({
    name: "correct_workout_set",
    description:
      "Correct the latest set, or a setOrder stated by Eric, without deleting it.",
    parameters: z.object({
      exerciseName: z.string().min(1).max(200).optional(),
      setOrder: z.number().int().min(1).max(1_000).optional(),
      setType: setTypeSchema.optional(),
      reps: z.number().int().min(1).max(1_000).nullable().optional(),
      weight: z.number().min(0).max(5_000).nullable().optional(),
      weightUnit: weightUnitSchema.nullable().optional(),
      rpe: z.number().min(1).max(10).nullable().optional(),
      rir: z.number().min(0).max(10).nullable().optional(),
      durationSeconds: z.number().int().min(1).max(86_400)
        .nullable().optional(),
      distance: z.number().positive().max(1_000_000)
        .nullable().optional(),
      distanceUnit: distanceUnitSchema.nullable().optional(),
    }).strict(),
    async execute(input) {
      dependencies.activateWorkout();
      dependencies.recordActivity();

      return compactResult(await dependencies.callTool(
        "correct_workout_set",
        {
          ...input,
          operationId: dependencies.getOperationId(
            "correct_workout_set",
            input,
          ),
        },
      ));
    },
  });

  const skipWorkoutSetTool = tool({
    name: "skip_workout_set",
    description:
      "Record one skipped set without reps, weight, duration, or distance.",
    parameters: z.object({
      exerciseName: z.string().min(1).max(200).optional(),
      setType: setTypeSchema.optional(),
    }).strict(),
    async execute(input) {
      dependencies.activateWorkout();
      dependencies.recordActivity();

      return compactResult(await dependencies.callTool(
        "skip_workout_set",
        {
          ...input,
          operationId: dependencies.getOperationId(
            "skip_workout_set",
            input,
          ),
        },
      ));
    },
  });

  const getCurrentWorkoutTool = tool({
    name: "get_current_workout",
    description:
      "Read the current persisted normalized workout and its logged sets.",
    parameters: z.object({}).strict(),
    async execute() {
      dependencies.activateWorkout();
      dependencies.recordActivity();

      return compactResult(await dependencies.callTool(
        "get_current_workout",
        {},
      ));
    },
  });

  const getPreviousExercisePerformanceTool = tool({
    name: "get_previous_exercise_performance",
    description:
      "Read bounded prior completed performance for one exercise without Terra.",
    parameters: z.object({
      exerciseName: z.string().min(1).max(200),
      limit: z.number().int().min(1).max(5).optional(),
    }).strict(),
    async execute({ exerciseName, limit }) {
      dependencies.activateWorkout();
      dependencies.recordActivity();

      return compactResult(await dependencies.callTool(
        "get_previous_exercise_performance",
        { exerciseName, limit: limit ?? 1 },
      ));
    },
  });

  const completeWorkoutSessionTool = tool({
    name: "complete_workout_session",
    description:
      "Complete the active workout and preserve every logged set.",
    parameters: z.object({
      durationMinutes: z.number().int().min(1).max(600).optional(),
      energyAfter: z.number().int().min(1).max(10).optional(),
      sorenessLevel: z.number().int().min(0).max(10).optional(),
      painLevel: z.number().int().min(0).max(10).optional(),
      sorenessNotes: z.string().max(2_000).optional(),
      painNotes: z.string().max(2_000).optional(),
      recoveryNotes: z.string().max(2_000).optional(),
    }).strict(),
    async execute(input) {
      dependencies.activateWorkout();
      dependencies.recordActivity();

      return compactResult(await dependencies.callTool(
        "complete_workout_session",
        {
          ...input,
          operationId: dependencies.getOperationId(
            "complete_workout_session",
            input,
          ),
        },
      ));
    },
  });

  const cancelWorkoutSessionTool = tool({
    name: "cancel_workout_session",
    description:
      "Cancel the active workout without deleting its logged history.",
    parameters: z.object({}).strict(),
    async execute(input) {
      dependencies.activateWorkout();
      dependencies.recordActivity();

      return compactResult(await dependencies.callTool(
        "cancel_workout_session",
        {
          operationId: dependencies.getOperationId(
            "cancel_workout_session",
            input,
          ),
        },
      ));
    },
  });

  return {
    startWorkoutSessionTool,
    addWorkoutExerciseTool,
    logWorkoutSetTool,
    correctWorkoutSetTool,
    skipWorkoutSetTool,
    getCurrentWorkoutTool,
    getPreviousExercisePerformanceTool,
    completeWorkoutSessionTool,
    cancelWorkoutSessionTool,
  };
}
