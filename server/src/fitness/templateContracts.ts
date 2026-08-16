import { z } from "zod";

import {
  fitnessOperationIdSchema,
  fitnessWorkoutTypeSchema,
  normalizeExerciseName,
  plannedExerciseTargetSchema,
} from "./contracts.js";

export const workoutTemplateNameSchema = z.string()
  .trim()
  .min(1)
  .max(200);
const boundedTemplateNoteSchema = z.string().trim().min(1).max(2_000);
const boundedExerciseNoteSchema = z.string().trim().min(1).max(1_000);

export function normalizeWorkoutTemplateName(value: string) {
  return normalizeExerciseName(value);
}

export const templatePlannedTargetSchema = plannedExerciseTargetSchema
  .refine(
    (value) => Object.keys(value).length > 0,
    "A template exercise requires at least one planned target field.",
  );

export const createWorkoutTemplateInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  name: workoutTemplateNameSchema,
  workoutType: fitnessWorkoutTypeSchema.optional(),
  notes: boundedTemplateNoteSchema.optional(),
}).strict();

export const updateWorkoutTemplateInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  templateName: workoutTemplateNameSchema,
  name: workoutTemplateNameSchema.optional(),
  workoutType: fitnessWorkoutTypeSchema.nullable().optional(),
  notes: boundedTemplateNoteSchema.nullable().optional(),
}).strict().refine(
  (value) => value.name !== undefined ||
    value.workoutType !== undefined ||
    value.notes !== undefined,
  "At least one template update is required.",
);

export const addTemplateExerciseInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  templateName: workoutTemplateNameSchema,
  exerciseName: workoutTemplateNameSchema,
  plannedTarget: templatePlannedTargetSchema,
  notes: boundedExerciseNoteSchema.optional(),
  confirmExerciseCreation: z.boolean().default(false),
}).strict();

export const updateTemplateExerciseInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  templateName: workoutTemplateNameSchema,
  exerciseName: workoutTemplateNameSchema,
  plannedTarget: templatePlannedTargetSchema.optional(),
  notes: boundedExerciseNoteSchema.nullable().optional(),
}).strict().refine(
  (value) => value.plannedTarget !== undefined || value.notes !== undefined,
  "At least one template exercise update is required.",
);

export const removeTemplateExerciseInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  templateName: workoutTemplateNameSchema,
  exerciseName: workoutTemplateNameSchema,
}).strict();

export const reorderTemplateExercisesInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  templateName: workoutTemplateNameSchema,
  orderedExerciseNames: z.array(workoutTemplateNameSchema).min(1).max(100),
}).strict().superRefine((value, context) => {
  const normalized = value.orderedExerciseNames.map(normalizeExerciseName);

  if (new Set(normalized).size !== normalized.length) {
    context.addIssue({
      code: "custom",
      path: ["orderedExerciseNames"],
      message: "Each reordered exercise must be unique.",
    });
  }
});

export const archiveWorkoutTemplateInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  templateName: workoutTemplateNameSchema,
}).strict();

export const listWorkoutTemplatesInputSchema = z.object({
  includeArchived: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(20),
}).strict();

export const getWorkoutTemplateInputSchema = z.object({
  templateName: workoutTemplateNameSchema,
}).strict();

export const startWorkoutFromTemplateInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  templateName: workoutTemplateNameSchema,
  performedAt: z.string().datetime({ offset: true }).optional(),
  readiness: z.number().int().min(1).max(10).optional(),
  energyBefore: z.number().int().min(1).max(10).optional(),
  sorenessLevel: z.number().int().min(0).max(10).optional(),
  painLevel: z.number().int().min(0).max(10).optional(),
  sleepQuality: z.number().int().min(1).max(10).optional(),
  sorenessNotes: boundedTemplateNoteSchema.optional(),
  painNotes: boundedTemplateNoteSchema.optional(),
  recoveryNotes: boundedTemplateNoteSchema.optional(),
}).strict();

export type CreateWorkoutTemplateInput = z.input<
  typeof createWorkoutTemplateInputSchema
>;
export type UpdateWorkoutTemplateInput = z.input<
  typeof updateWorkoutTemplateInputSchema
>;
export type AddTemplateExerciseInput = z.input<
  typeof addTemplateExerciseInputSchema
>;
export type UpdateTemplateExerciseInput = z.input<
  typeof updateTemplateExerciseInputSchema
>;
export type RemoveTemplateExerciseInput = z.input<
  typeof removeTemplateExerciseInputSchema
>;
export type ReorderTemplateExercisesInput = z.input<
  typeof reorderTemplateExercisesInputSchema
>;
export type ArchiveWorkoutTemplateInput = z.input<
  typeof archiveWorkoutTemplateInputSchema
>;
export type StartWorkoutFromTemplateInput = z.input<
  typeof startWorkoutFromTemplateInputSchema
>;
