import { z } from "zod";

import {
  fitnessOperationIdSchema,
  plannedExerciseTargetSchema,
  workoutSetStatusSchema,
  workoutSetTypeSchema,
} from "./contracts.js";
import {
  workoutTemplateNameSchema,
} from "./templateContracts.js";

export const progressionPolicySchema = z.object({
  strategy: z.literal("double_progression"),
  loadIncrement: z.number().finite().positive().max(5_000),
}).strict();

export const progressionDecisionSchema = z.enum([
  "INCREASE",
  "HOLD",
  "REVIEW_REQUIRED",
  "AWAITING_ATTEMPT_AT_CURRENT_TARGET",
  "INSUFFICIENT_HISTORY",
  "PROGRESSION_NOT_CONFIGURED",
  "UNSUPPORTED_TARGET",
]);

export const progressionReasonSchema = z.enum([
  "all_target_sets_reached_rep_ceiling",
  "target_sets_remain_within_rep_range",
  "target_set_count_mismatch",
  "target_set_incomplete",
  "target_set_reps_missing",
  "target_set_below_rep_floor",
  "target_set_weight_mismatch",
  "target_set_unit_mismatch",
  "current_target_not_attempted",
  "no_completed_lineage_history",
  "progression_policy_not_configured",
  "weighted_rep_range_required",
  "target_set_type_unsupported",
  "next_weight_out_of_range",
]);

export const progressionTargetSchema = z.object({
  setType: workoutSetTypeSchema,
  sets: z.number().int().min(1).max(100),
  repsMin: z.number().int().min(1).max(1_000),
  repsMax: z.number().int().min(1).max(1_000),
  weight: z.number().finite().min(0).max(5_000),
  weightUnit: z.enum(["lb", "kg"]),
}).strict().refine(
  (value) => value.repsMin <= value.repsMax,
  "Maximum planned reps must be at least the minimum.",
);

export const progressionTargetSummarySchema = z.object({
  setType: workoutSetTypeSchema.optional(),
  sets: z.number().int().min(1).max(100).optional(),
  repsMin: z.number().int().min(1).max(1_000).optional(),
  repsMax: z.number().int().min(1).max(1_000).optional(),
  weight: z.number().finite().min(0).max(5_000).optional(),
  weightUnit: z.enum(["lb", "kg"]).optional(),
  durationSeconds: z.number().int().min(1).max(86_400).optional(),
  distance: z.number().finite().positive().max(1_000_000).optional(),
  distanceUnit: z.enum(["m", "km", "ft", "mi"]).optional(),
}).strict();

export const progressionAttemptSetSchema = z.object({
  setOrder: z.number().int().min(1).max(1_000),
  setType: workoutSetTypeSchema,
  status: workoutSetStatusSchema,
  reps: z.number().int().min(0).max(10_000).nullable(),
  weight: z.number().finite().min(0).max(5_000).nullable(),
  weightUnit: z.enum(["lb", "kg"]).nullable(),
  rpe: z.number().finite().min(1).max(10).nullable(),
  rir: z.number().finite().min(0).max(10).nullable(),
}).strict();

export const progressionAttemptSchema = z.object({
  performedAt: z.string().datetime({ offset: true }),
  targetSets: z.array(progressionAttemptSetSchema).max(101),
}).strict();

export const increaseRecommendationSchema = z.object({
  decision: z.literal("INCREASE"),
  reasonCode: z.literal("all_target_sets_reached_rep_ceiling"),
  currentTarget: progressionTargetSchema,
  policy: progressionPolicySchema,
  proposedTarget: progressionTargetSchema,
  latestAttempt: progressionAttemptSchema,
}).strict();

export const setTemplateProgressionPolicyInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  templateName: workoutTemplateNameSchema,
  exerciseName: workoutTemplateNameSchema,
  progressionPolicy: progressionPolicySchema.nullable(),
}).strict();

export const evaluateTemplateProgressionInputSchema = z.object({
  templateName: workoutTemplateNameSchema,
  exerciseName: workoutTemplateNameSchema,
  historyLimit: z.number().int().min(1).max(10).default(10),
  includeArchived: z.boolean().default(false),
}).strict();

export const evaluateWholeTemplateProgressionInputSchema = z.object({
  templateName: workoutTemplateNameSchema,
  historyLimit: z.number().int().min(1).max(10).default(10),
  limit: z.number().int().min(1).max(50).default(20),
  includeArchived: z.boolean().default(false),
}).strict();

export const applyTemplateProgressionInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  templateName: workoutTemplateNameSchema,
  exerciseName: workoutTemplateNameSchema,
  expectedRecommendation: increaseRecommendationSchema,
}).strict();

export type ProgressionPolicy = z.infer<typeof progressionPolicySchema>;
export type ProgressionDecision = z.infer<typeof progressionDecisionSchema>;
export type ProgressionReason = z.infer<typeof progressionReasonSchema>;
export type ProgressionTarget = z.infer<typeof progressionTargetSchema>;
export type ProgressionTargetSummary = z.infer<
  typeof progressionTargetSummarySchema
>;
export type ProgressionAttemptSet = z.infer<
  typeof progressionAttemptSetSchema
>;
export type ProgressionAttempt = z.infer<typeof progressionAttemptSchema>;
export type IncreaseRecommendation = z.infer<
  typeof increaseRecommendationSchema
>;
export type SetTemplateProgressionPolicyInput = z.input<
  typeof setTemplateProgressionPolicyInputSchema
>;
export type EvaluateTemplateProgressionInput = z.input<
  typeof evaluateTemplateProgressionInputSchema
>;
export type EvaluateWholeTemplateProgressionInput = z.input<
  typeof evaluateWholeTemplateProgressionInputSchema
>;
export type ApplyTemplateProgressionInput = z.input<
  typeof applyTemplateProgressionInputSchema
>;

export function parseHistoricalPlannedTarget(value: unknown) {
  return plannedExerciseTargetSchema.nullable().parse(value);
}
