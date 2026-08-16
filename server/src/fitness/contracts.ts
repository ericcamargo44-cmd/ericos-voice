import { z } from "zod";

export const fitnessOperationIdSchema = z.string()
  .trim()
  .min(1)
  .max(128)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/,
    "Operation IDs may contain only letters, numbers, periods, underscores, colons, and hyphens.",
  );

export const fitnessWorkoutTypeSchema = z.enum([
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

export const workoutSessionStatusSchema = z.enum([
  "planned",
  "in_progress",
  "completed",
  "cancelled",
]);

export const workoutSetTypeSchema = z.enum([
  "warmup",
  "working",
  "backoff",
  "drop",
  "failure",
  "timed",
  "other",
]);

export const workoutSetStatusSchema = z.enum([
  "completed",
  "skipped",
]);

export const workoutTemplateStatusSchema = z.enum([
  "active",
  "archived",
]);

export const weightUnitSchema = z.enum(["lb", "kg"]);
export const distanceUnitSchema = z.enum([
  "m",
  "km",
  "ft",
  "mi",
]);

const boundedNameSchema = z.string().trim().min(1).max(200);
const boundedNoteSchema = z.string().trim().min(1).max(2_000);
const optionalIsoDateTimeSchema = z.string()
  .datetime({ offset: true })
  .optional();

export function normalizeExerciseName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export const exerciseCatalogInputSchema = z.object({
  canonicalName: boundedNameSchema,
  aliases: z.array(boundedNameSchema).max(20).default([]),
  category: z.string().trim().min(1).max(100).optional(),
  muscleGroups: z.array(
    z.string().trim().min(1).max(100),
  ).max(20).default([]),
  equipment: z.string().trim().min(1).max(100).optional(),
}).strict().superRefine((value, context) => {
  const normalizedNames = [
    normalizeExerciseName(value.canonicalName),
    ...value.aliases.map(normalizeExerciseName),
  ];

  if (normalizedNames.some((name) => name.length === 0)) {
    context.addIssue({
      code: "custom",
      path: ["canonicalName"],
      message: "Exercise names must contain letters or numbers.",
    });
  }

  if (new Set(normalizedNames).size !== normalizedNames.length) {
    context.addIssue({
      code: "custom",
      path: ["aliases"],
      message: "Exercise canonical names and aliases must be unique after normalization.",
    });
  }
});

export const plannedExerciseTargetSchema = z.object({
  setType: workoutSetTypeSchema.optional(),
  sets: z.number().int().min(1).max(100).optional(),
  repsMin: z.number().int().min(1).max(1_000).optional(),
  repsMax: z.number().int().min(1).max(1_000).optional(),
  weight: z.number().finite().min(0).max(5_000).optional(),
  weightUnit: weightUnitSchema.optional(),
  targetRpe: z.number().finite().min(1).max(10).optional(),
  targetRir: z.number().finite().min(0).max(10).optional(),
  durationSeconds: z.number().int().min(1).max(86_400).optional(),
  distance: z.number().finite().positive().max(1_000_000).optional(),
  distanceUnit: distanceUnitSchema.optional(),
  notes: z.string().trim().min(1).max(500).optional(),
}).strict().superRefine((value, context) => {
  if ((value.weight === undefined) !==
      (value.weightUnit === undefined)) {
    context.addIssue({
      code: "custom",
      path: ["weightUnit"],
      message: "Planned weight and weight unit must be provided together.",
    });
  }

  if (value.repsMin !== undefined &&
      value.repsMax !== undefined &&
      value.repsMin > value.repsMax) {
    context.addIssue({
      code: "custom",
      path: ["repsMax"],
      message: "Maximum planned reps must be at least the minimum.",
    });
  }

  if ((value.distance === undefined) !==
      (value.distanceUnit === undefined)) {
    context.addIssue({
      code: "custom",
      path: ["distanceUnit"],
      message: "Planned distance and distance unit must be provided together.",
    });
  }
});

export const createWorkoutSessionInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  performedAt: optionalIsoDateTimeSchema,
  workoutType: fitnessWorkoutTypeSchema.default("other"),
  sessionName: z.string().trim().min(1).max(200).optional(),
  durationMinutes: z.number().int().min(1).max(600).optional(),
  basketballMinutes: z.number().int().min(1).max(600).optional(),
  readiness: z.number().int().min(1).max(10).optional(),
  energyBefore: z.number().int().min(1).max(10).optional(),
  energyAfter: z.number().int().min(1).max(10).optional(),
  sorenessLevel: z.number().int().min(0).max(10).optional(),
  painLevel: z.number().int().min(0).max(10).optional(),
  sleepQuality: z.number().int().min(1).max(10).optional(),
  sorenessNotes: boundedNoteSchema.optional(),
  painNotes: boundedNoteSchema.optional(),
  recoveryNotes: boundedNoteSchema.optional(),
  notes: boundedNoteSchema.optional(),
}).strict();

export const addWorkoutExerciseInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  workoutSessionId: z.string().uuid(),
  exerciseName: boundedNameSchema,
  displayName: boundedNameSchema.optional(),
  exerciseOrder: z.number().int().min(1).max(1_000),
  plannedTarget: plannedExerciseTargetSchema.optional(),
  notes: boundedNoteSchema.optional(),
}).strict();

const workoutSetValuesSchema = z.object({
  setOrder: z.number().int().min(1).max(1_000),
  setType: workoutSetTypeSchema.default("working"),
  status: workoutSetStatusSchema.default("completed"),
  reps: z.number().int().min(1).max(1_000).optional(),
  weight: z.number().finite().min(0).max(5_000).optional(),
  weightUnit: weightUnitSchema.optional(),
  rpe: z.number().finite().min(1).max(10).optional(),
  rir: z.number().finite().min(0).max(10).optional(),
  durationSeconds: z.number().int().min(1).max(86_400).optional(),
  distance: z.number().finite().positive().max(1_000_000).optional(),
  distanceUnit: distanceUnitSchema.optional(),
  performedAt: optionalIsoDateTimeSchema,
  notes: z.string().trim().min(1).max(1_000).optional(),
}).strict().superRefine((value, context) => {
  if ((value.weight === undefined) !==
      (value.weightUnit === undefined)) {
    context.addIssue({
      code: "custom",
      path: ["weightUnit"],
      message: "Weight and weight unit must be provided together.",
    });
  }

  if ((value.distance === undefined) !==
      (value.distanceUnit === undefined)) {
    context.addIssue({
      code: "custom",
      path: ["distanceUnit"],
      message: "Distance and distance unit must be provided together.",
    });
  }

  if (value.status === "completed" &&
      value.reps === undefined &&
      value.durationSeconds === undefined &&
      value.distance === undefined) {
    context.addIssue({
      code: "custom",
      path: ["reps"],
      message: "A completed set requires reps, duration, or distance.",
    });
  }
});

export const addWorkoutSetInputSchema = workoutSetValuesSchema.extend({
  operationId: fitnessOperationIdSchema,
  workoutExerciseId: z.string().uuid(),
}).strict();

export const correctWorkoutSetInputSchema = z.object({
  setId: z.string().uuid(),
  setOrder: z.number().int().min(1).max(1_000).optional(),
  setType: workoutSetTypeSchema.optional(),
  status: workoutSetStatusSchema.optional(),
  reps: z.number().int().min(1).max(1_000).nullable().optional(),
  weight: z.number().finite().min(0).max(5_000).nullable().optional(),
  weightUnit: weightUnitSchema.nullable().optional(),
  rpe: z.number().finite().min(1).max(10).nullable().optional(),
  rir: z.number().finite().min(0).max(10).nullable().optional(),
  durationSeconds: z.number().int().min(1).max(86_400)
    .nullable().optional(),
  distance: z.number().finite().positive().max(1_000_000)
    .nullable().optional(),
  distanceUnit: distanceUnitSchema.nullable().optional(),
  performedAt: z.string().datetime({ offset: true })
    .nullable().optional(),
  notes: z.string().trim().min(1).max(1_000).nullable().optional(),
}).strict().refine(
  (value) => Object.keys(value).some((key) => key !== "setId"),
  "At least one set correction is required.",
);

export const completeWorkoutSessionInputSchema = z.object({
  workoutSessionId: z.string().uuid(),
  completedAt: optionalIsoDateTimeSchema,
}).strict();

export const previousExercisePerformanceQuerySchema = z.object({
  exerciseName: boundedNameSchema,
  limit: z.number().int().min(1).max(5).default(3),
}).strict();

export const recentWorkoutSessionLimitSchema = z.number()
  .int()
  .min(1)
  .max(100);

export const activeWorkoutExerciseInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  exerciseName: boundedNameSchema,
  plannedTarget: plannedExerciseTargetSchema.optional(),
}).strict();

export const activeWorkoutSetInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  exerciseName: boundedNameSchema.optional(),
  setType: workoutSetTypeSchema.default("working"),
  reps: z.number().int().min(1).max(1_000).optional(),
  weight: z.number().finite().min(0).max(5_000).optional(),
  weightUnit: weightUnitSchema.optional(),
  rpe: z.number().finite().min(1).max(10).optional(),
  rir: z.number().finite().min(0).max(10).optional(),
  durationSeconds: z.number().int().min(1).max(86_400).optional(),
  distance: z.number().finite().positive().max(1_000_000).optional(),
  distanceUnit: distanceUnitSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.weight === undefined && value.weightUnit !== undefined) {
    context.addIssue({
      code: "custom",
      path: ["weightUnit"],
      message: "A weight unit requires a weight.",
    });
  }

  if ((value.distance === undefined) !==
      (value.distanceUnit === undefined)) {
    context.addIssue({
      code: "custom",
      path: ["distanceUnit"],
      message: "Distance and distance unit must be provided together.",
    });
  }

  if (value.reps === undefined &&
      value.durationSeconds === undefined &&
      value.distance === undefined) {
    context.addIssue({
      code: "custom",
      path: ["reps"],
      message: "A logged set requires reps, duration, or distance.",
    });
  }
});

export const correctActiveWorkoutSetInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  exerciseName: boundedNameSchema.optional(),
  setOrder: z.number().int().min(1).max(1_000).optional(),
  setType: workoutSetTypeSchema.optional(),
  reps: z.number().int().min(1).max(1_000).nullable().optional(),
  weight: z.number().finite().min(0).max(5_000).nullable().optional(),
  weightUnit: weightUnitSchema.nullable().optional(),
  rpe: z.number().finite().min(1).max(10).nullable().optional(),
  rir: z.number().finite().min(0).max(10).nullable().optional(),
  durationSeconds: z.number().int().min(1).max(86_400)
    .nullable().optional(),
  distance: z.number().finite().positive().max(1_000_000)
    .nullable().optional(),
  distanceUnit: distanceUnitSchema.nullable().optional(),
}).strict().superRefine((value, context) => {
  const correctionFields = [
    "setType",
    "reps",
    "weight",
    "weightUnit",
    "rpe",
    "rir",
    "durationSeconds",
    "distance",
    "distanceUnit",
  ] as const;

  if (!correctionFields.some((field) => value[field] !== undefined)) {
    context.addIssue({
      code: "custom",
      path: [],
      message: "At least one set correction is required.",
    });
  }

});

export const skipActiveWorkoutSetInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  exerciseName: boundedNameSchema.optional(),
  setType: workoutSetTypeSchema.default("working"),
}).strict();

const workoutCompletionFields = {
  durationMinutes: z.number().int().min(1).max(600).optional(),
  energyAfter: z.number().int().min(1).max(10).optional(),
  sorenessLevel: z.number().int().min(0).max(10).optional(),
  painLevel: z.number().int().min(0).max(10).optional(),
  sorenessNotes: boundedNoteSchema.optional(),
  painNotes: boundedNoteSchema.optional(),
  recoveryNotes: boundedNoteSchema.optional(),
};

export const completeActiveWorkoutInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  ...workoutCompletionFields,
}).strict();

export const cancelActiveWorkoutInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
}).strict();

export type ExerciseCatalogInput = z.input<
  typeof exerciseCatalogInputSchema
>;
export type PlannedExerciseTarget = z.infer<
  typeof plannedExerciseTargetSchema
>;
export type CreateWorkoutSessionInput = z.input<
  typeof createWorkoutSessionInputSchema
>;
export type AddWorkoutExerciseInput = z.input<
  typeof addWorkoutExerciseInputSchema
>;
export type AddWorkoutSetInput = z.input<
  typeof addWorkoutSetInputSchema
>;
export type CorrectWorkoutSetInput = z.input<
  typeof correctWorkoutSetInputSchema
>;
export type CompleteWorkoutSessionInput = z.input<
  typeof completeWorkoutSessionInputSchema
>;
export type ActiveWorkoutExerciseInput = z.input<
  typeof activeWorkoutExerciseInputSchema
>;
export type ActiveWorkoutSetInput = z.input<
  typeof activeWorkoutSetInputSchema
>;
export type CorrectActiveWorkoutSetInput = z.input<
  typeof correctActiveWorkoutSetInputSchema
>;
export type SkipActiveWorkoutSetInput = z.input<
  typeof skipActiveWorkoutSetInputSchema
>;
export type CompleteActiveWorkoutInput = z.input<
  typeof completeActiveWorkoutInputSchema
>;
export type CancelActiveWorkoutInput = z.input<
  typeof cancelActiveWorkoutInputSchema
>;
export type WorkoutSessionStatus = z.infer<
  typeof workoutSessionStatusSchema
>;
export type WorkoutSetType = z.infer<typeof workoutSetTypeSchema>;
export type WorkoutSetStatus = z.infer<typeof workoutSetStatusSchema>;
export type WorkoutTemplateStatus = z.infer<
  typeof workoutTemplateStatusSchema
>;
export type WeightUnit = z.infer<typeof weightUnitSchema>;
export type DistanceUnit = z.infer<typeof distanceUnitSchema>;
