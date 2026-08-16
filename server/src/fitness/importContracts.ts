import { Buffer } from "node:buffer";

import { z } from "zod";

import {
  fitnessOperationIdSchema,
  fitnessWorkoutTypeSchema,
  workoutSetTypeSchema,
  weightUnitSchema,
  distanceUnitSchema,
} from "./contracts.js";

export const workoutImportMaxBytes = 16_384;
export const workoutImportMaxLines = 500;
export const workoutImportMaxExercises = 100;
export const workoutImportMaxSets = 300;

const rawWorkoutNoteSchema = z.string()
  .trim()
  .min(1)
  .max(workoutImportMaxBytes)
  .superRefine((value, context) => {
    if (Buffer.byteLength(value, "utf8") > workoutImportMaxBytes) {
      context.addIssue({
        code: "custom",
        message: `Workout notes may not exceed ${workoutImportMaxBytes} UTF-8 bytes.`,
      });
    }
  });

const workoutImportBaseFields = {
  rawNote: rawWorkoutNoteSchema,
  performedAt: z.string().datetime({ offset: true }).optional(),
  workoutTypeOverride: fitnessWorkoutTypeSchema.optional(),
};

export const parseWorkoutImportInputSchema = z.object({
  ...workoutImportBaseFields,
}).strict();

export const confirmWorkoutImportInputSchema = z.object({
  ...workoutImportBaseFields,
  operationId: fitnessOperationIdSchema,
  confirmUnmatchedExercises: z.boolean().default(false),
}).strict();

export const workoutImportIssueSchema = z.object({
  code: z.string().trim().min(1).max(100),
  lineNumber: z.number().int().min(1).max(workoutImportMaxLines)
    .nullable(),
  fragment: z.string().max(500).nullable(),
  message: z.string().trim().min(1).max(500),
}).strict();

export const workoutImportSetPreviewSchema = z.object({
  setOrder: z.number().int().min(1).max(1_000),
  setType: workoutSetTypeSchema,
  reps: z.number().int().min(1).max(1_000).nullable(),
  weight: z.number().min(0).max(5_000).nullable(),
  weightUnit: weightUnitSchema.nullable(),
  rpe: z.number().min(1).max(10).nullable(),
  rir: z.number().min(0).max(10).nullable(),
  durationSeconds: z.number().int().min(1).max(86_400).nullable(),
  distance: z.number().positive().max(1_000_000).nullable(),
  distanceUnit: distanceUnitSchema.nullable(),
}).strict();

export const workoutImportExercisePreviewSchema = z.object({
  exerciseOrder: z.number().int().min(1).max(workoutImportMaxExercises),
  sourceName: z.string().trim().min(1).max(200),
  canonicalName: z.string().trim().min(1).max(200).nullable(),
  matched: z.boolean(),
  sets: z.array(workoutImportSetPreviewSchema)
    .max(workoutImportMaxSets),
}).strict();

export const workoutImportPreviewSchema = z.object({
  mode: z.literal("new_completed"),
  session: z.object({
    workoutType: fitnessWorkoutTypeSchema.nullable(),
    sessionName: z.string().trim().min(1).max(200).nullable(),
    performedAt: z.string().datetime({ offset: true }),
    readiness: z.number().int().min(1).max(10).nullable(),
    energyBefore: z.number().int().min(1).max(10).nullable(),
    energyAfter: z.number().int().min(1).max(10).nullable(),
    sorenessLevel: z.number().int().min(0).max(10).nullable(),
    painLevel: z.number().int().min(0).max(10).nullable(),
    sleepQuality: z.number().int().min(1).max(10).nullable(),
    painNotes: z.string().trim().min(1).max(2_000).nullable(),
  }).strict(),
  exercises: z.array(workoutImportExercisePreviewSchema)
    .max(workoutImportMaxExercises),
  warnings: z.array(workoutImportIssueSchema).max(workoutImportMaxLines),
  ambiguities: z.array(workoutImportIssueSchema).max(workoutImportMaxLines),
  validationErrors: z.array(workoutImportIssueSchema)
    .max(workoutImportMaxLines),
  exerciseCount: z.number().int().min(0).max(workoutImportMaxExercises),
  setCount: z.number().int().min(0).max(workoutImportMaxSets),
  unmatchedExerciseCount: z.number().int().min(0)
    .max(workoutImportMaxExercises),
  warningCount: z.number().int().min(0).max(workoutImportMaxLines),
  unresolvedCount: z.number().int().min(0).max(workoutImportMaxLines * 2),
  canConfirm: z.boolean(),
}).strict();

export type ParseWorkoutImportInput = z.infer<
  typeof parseWorkoutImportInputSchema
>;
export type ConfirmWorkoutImportInput = z.infer<
  typeof confirmWorkoutImportInputSchema
>;
export type WorkoutImportIssue = z.infer<
  typeof workoutImportIssueSchema
>;
export type WorkoutImportSetPreview = z.infer<
  typeof workoutImportSetPreviewSchema
>;
export type WorkoutImportExercisePreview = z.infer<
  typeof workoutImportExercisePreviewSchema
>;
export type WorkoutImportPreview = z.infer<
  typeof workoutImportPreviewSchema
>;
