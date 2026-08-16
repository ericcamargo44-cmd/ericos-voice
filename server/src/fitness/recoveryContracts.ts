import { z } from "zod";

import {
  fitnessOperationIdSchema,
} from "./contracts.js";
import {
  workoutTemplateNameSchema,
} from "./templateContracts.js";

export const recoveryDecisionSchema = z.enum([
  "PROCEED",
  "CAUTION",
  "REVIEW_REQUIRED",
  "INSUFFICIENT_DATA",
]);

export const recoveryReasonSchema = z.enum([
  "WITHIN_NORMAL_THRESHOLDS",
  "MISSING_READINESS",
  "MISSING_PAIN",
  "LOW_READINESS",
  "VERY_LOW_READINESS",
  "LOW_ENERGY",
  "VERY_LOW_ENERGY",
  "LOW_SLEEP",
  "VERY_LOW_SLEEP",
  "ELEVATED_SORENESS",
  "HIGH_SORENESS",
  "ELEVATED_PAIN",
  "HIGH_PAIN",
]);

export const recoverySignalSchema = z.object({
  readiness: z.number().int().min(1).max(10).nullable(),
  energyBefore: z.number().int().min(1).max(10).nullable(),
  sleepQuality: z.number().int().min(1).max(10).nullable(),
  sorenessLevel: z.number().int().min(0).max(10).nullable(),
  painLevel: z.number().int().min(0).max(10).nullable(),
}).strict();

export const recoveryPolicySchema = z.object({
  requiredSignals: z.tuple([
    z.literal("readiness"),
    z.literal("painLevel"),
  ]),
  minimumReadinessForProceed: z.number().int().min(1).max(10),
  readinessReviewAtOrBelow: z.number().int().min(1).max(10),
  minimumEnergyForProceed: z.number().int().min(1).max(10),
  energyReviewAtOrBelow: z.number().int().min(1).max(10),
  minimumSleepForProceed: z.number().int().min(1).max(10),
  sleepReviewAtOrBelow: z.number().int().min(1).max(10),
  maximumSorenessForProceed: z.number().int().min(0).max(10),
  sorenessReviewAtOrAbove: z.number().int().min(0).max(10),
  maximumPainForProceed: z.number().int().min(0).max(10),
  painReviewAtOrAbove: z.number().int().min(0).max(10),
}).strict().superRefine((policy, context) => {
  const minimumPairs = [
    [
      policy.readinessReviewAtOrBelow,
      policy.minimumReadinessForProceed,
      "readinessReviewAtOrBelow",
    ],
    [
      policy.energyReviewAtOrBelow,
      policy.minimumEnergyForProceed,
      "energyReviewAtOrBelow",
    ],
    [
      policy.sleepReviewAtOrBelow,
      policy.minimumSleepForProceed,
      "sleepReviewAtOrBelow",
    ],
  ] as const;
  const maximumPairs = [
    [
      policy.maximumSorenessForProceed,
      policy.sorenessReviewAtOrAbove,
      "sorenessReviewAtOrAbove",
    ],
    [
      policy.maximumPainForProceed,
      policy.painReviewAtOrAbove,
      "painReviewAtOrAbove",
    ],
  ] as const;

  for (const [review, proceed, field] of minimumPairs) {
    if (review >= proceed) {
      context.addIssue({
        code: "custom",
        path: [field],
        message: "A low-signal review threshold must be below the proceed threshold.",
      });
    }
  }

  for (const [proceed, review, field] of maximumPairs) {
    if (review <= proceed) {
      context.addIssue({
        code: "custom",
        path: [field],
        message: "A high-signal review threshold must be above the proceed threshold.",
      });
    }
  }
});

export const defaultRecoveryPolicy = recoveryPolicySchema.parse({
  requiredSignals: ["readiness", "painLevel"],
  minimumReadinessForProceed: 6,
  readinessReviewAtOrBelow: 2,
  minimumEnergyForProceed: 6,
  energyReviewAtOrBelow: 2,
  minimumSleepForProceed: 6,
  sleepReviewAtOrBelow: 2,
  maximumSorenessForProceed: 4,
  sorenessReviewAtOrAbove: 8,
  maximumPainForProceed: 2,
  painReviewAtOrAbove: 5,
});

const recoveryUpdateFields = {
  readiness: z.number().int().min(1).max(10).optional(),
  energyBefore: z.number().int().min(1).max(10).optional(),
  sleepQuality: z.number().int().min(1).max(10).optional(),
  sorenessLevel: z.number().int().min(0).max(10).optional(),
  painLevel: z.number().int().min(0).max(10).optional(),
  sorenessNotes: z.string().trim().min(1).max(2_000).optional(),
  painNotes: z.string().trim().min(1).max(2_000).optional(),
  recoveryNotes: z.string().trim().min(1).max(2_000).optional(),
};

export const updateWorkoutRecoveryCheckinInputSchema = z.object({
  operationId: fitnessOperationIdSchema,
  ...recoveryUpdateFields,
}).strict().refine(
  (value) => Object.keys(value).some((key) => key !== "operationId"),
  "At least one explicit recovery field is required.",
);

export const evaluateWorkoutReadinessInputSchema = z.object({}).strict();

export const evaluateRecoveryAwareProgressionInputSchema = z.object({
  templateName: workoutTemplateNameSchema,
  exerciseName: workoutTemplateNameSchema,
  historyLimit: z.number().int().min(1).max(10).default(10),
}).strict();

export const recoveryCombinedDecisionSchema = z.enum([
  "PROGRESSION_AVAILABLE",
  "PROGRESSION_AVAILABLE_BUT_CAUTION",
  "RECOVERY_REVIEW_REQUIRED",
  "RECOVERY_DATA_REQUIRED",
  "NO_ACTIVE_WORKOUT",
  "HOLD",
  "REVIEW_REQUIRED",
  "AWAITING_ATTEMPT_AT_CURRENT_TARGET",
  "INSUFFICIENT_HISTORY",
  "PROGRESSION_NOT_CONFIGURED",
  "UNSUPPORTED_TARGET",
]);

export type RecoveryDecision = z.infer<typeof recoveryDecisionSchema>;
export type RecoveryReason = z.infer<typeof recoveryReasonSchema>;
export type RecoverySignals = z.infer<typeof recoverySignalSchema>;
export type RecoveryPolicy = z.infer<typeof recoveryPolicySchema>;
export type UpdateWorkoutRecoveryCheckinInput = z.input<
  typeof updateWorkoutRecoveryCheckinInputSchema
>;
export type EvaluateRecoveryAwareProgressionInput = z.input<
  typeof evaluateRecoveryAwareProgressionInputSchema
>;
export type RecoveryCombinedDecision = z.infer<
  typeof recoveryCombinedDecisionSchema
>;
