import { z } from "zod";

import {
  confidenceSchema,
} from "../analysis/contracts.js";
import {
  fitnessOperationIdSchema,
  plannedExerciseTargetSchema,
} from "./contracts.js";
import {
  progressionDecisionSchema,
  progressionReasonSchema,
} from "./progressionContracts.js";
import {
  recoveryDecisionSchema,
  recoveryReasonSchema,
  recoverySignalSchema,
} from "./recoveryContracts.js";
import {
  workoutTemplateNameSchema,
} from "./templateContracts.js";

export const fitnessCoachModes = [
  "SESSION_COACHING",
  "PLATEAU_ANALYSIS",
  "PROGRAM_REVIEW",
  "RECOVERY_ANALYSIS",
  "PROGRESS_REVIEW",
] as const;

export const fitnessCoachModeSchema = z.enum(fitnessCoachModes);

const fitnessCoachBaseInputSchema = z.object({
  question: z.string().trim().min(1).max(2_000),
  mode: fitnessCoachModeSchema,
  templateName: workoutTemplateNameSchema.optional(),
  exerciseName: workoutTemplateNameSchema.optional(),
  historyLimit: z.number().int().min(1).max(10).optional(),
}).strict().superRefine((input, context) => {
  if (input.mode === "PLATEAU_ANALYSIS" && !input.exerciseName) {
    context.addIssue({
      code: "custom",
      path: ["exerciseName"],
      message: "Plateau analysis requires an exercise name.",
    });
  }

  if (input.mode === "PROGRAM_REVIEW" && !input.templateName) {
    context.addIssue({
      code: "custom",
      path: ["templateName"],
      message: "Program review requires a template name.",
    });
  }
});

export const fitnessCoachToolInputSchema = fitnessCoachBaseInputSchema;

export const fitnessCoachRequestSchema = z.object({
  question: z.string().trim().min(1).max(2_000),
  mode: fitnessCoachModeSchema,
  templateName: workoutTemplateNameSchema.optional(),
  exerciseName: workoutTemplateNameSchema.optional(),
  historyLimit: z.number().int().min(1).max(10).optional(),
  operationId: fitnessOperationIdSchema,
}).strict().superRefine((input, context) => {
  if (input.mode === "PLATEAU_ANALYSIS" && !input.exerciseName) {
    context.addIssue({
      code: "custom",
      path: ["exerciseName"],
      message: "Plateau analysis requires an exercise name.",
    });
  }

  if (input.mode === "PROGRAM_REVIEW" && !input.templateName) {
    context.addIssue({
      code: "custom",
      path: ["templateName"],
      message: "Program review requires a template name.",
    });
  }
});

const coachSetSchema = z.object({
  setOrder: z.number().int().positive(),
  setType: z.string().min(1),
  status: z.string().min(1),
  reps: z.number().nullable(),
  weight: z.number().nullable(),
  weightUnit: z.string().nullable(),
  rpe: z.number().nullable(),
  rir: z.number().nullable(),
  durationSeconds: z.number().nullable(),
  distance: z.number().nullable(),
  distanceUnit: z.string().nullable(),
}).strict();

const coachExerciseSchema = z.object({
  exerciseOrder: z.number().int().positive(),
  exerciseName: z.string().min(1).max(200),
  plannedTarget: plannedExerciseTargetSchema.nullable(),
  sets: z.array(coachSetSchema).max(12),
  setsTruncated: z.boolean(),
}).strict();

const numericRecoverySchema = z.object({
  readiness: z.number().nullable(),
  energyBefore: z.number().nullable(),
  energyAfter: z.number().nullable(),
  sorenessLevel: z.number().nullable(),
  painLevel: z.number().nullable(),
  sleepQuality: z.number().nullable(),
}).strict();

const coachSessionSchema = z.object({
  evidenceLabel: z.string().min(1).max(500),
  performedAt: z.string().datetime({ offset: true }),
  sessionName: z.string().nullable(),
  workoutType: z.string().min(1),
  status: z.string().min(1),
  durationMinutes: z.number().nullable(),
  recovery: numericRecoverySchema,
  exercises: z.array(coachExerciseSchema).max(20),
  exercisesTruncated: z.boolean(),
}).strict();

const coachTemplateSchema = z.object({
  evidenceLabel: z.string().min(1).max(500),
  name: z.string().min(1).max(200),
  workoutType: z.string().nullable(),
  status: z.enum(["active", "archived"]),
  exercises: z.array(z.object({
    exerciseOrder: z.number().int().positive(),
    exerciseName: z.string().min(1).max(200),
    plannedTarget: plannedExerciseTargetSchema,
    progressionPolicy: z.object({
      strategy: z.literal("double_progression"),
      loadIncrement: z.number().positive(),
    }).strict().nullable(),
  }).strict()).max(20),
  exercisesTruncated: z.boolean(),
}).strict();

const coachProgressionSchema = z.object({
  evidenceLabel: z.string().min(1).max(500),
  templateName: z.string().min(1).max(200),
  exerciseName: z.string().min(1).max(200),
  decision: progressionDecisionSchema,
  reasonCode: progressionReasonSchema,
  currentTarget: plannedExerciseTargetSchema,
  proposedTarget: plannedExerciseTargetSchema.optional(),
  completedLineageSessionCount: z.number().int().nonnegative(),
}).strict();

const coachRecoveryDecisionSchema = z.object({
  evidenceLabel: z.string().min(1).max(500),
  state: z.enum(["NO_ACTIVE_WORKOUT", "ACTIVE_WORKOUT"]),
  decision: recoveryDecisionSchema.nullable(),
  reasonCodes: z.array(recoveryReasonSchema).max(10),
  missingRequiredSignals: z.array(
    z.enum(["readiness", "painLevel"]),
  ).max(2),
  signals: recoverySignalSchema.nullable(),
}).strict();

export const fitnessCoachContextBundleSchema = z.object({
  mode: fitnessCoachModeSchema,
  userQuestion: z.string().trim().min(1).max(2_000),
  deterministicFacts: z.object({
    activeSession: coachSessionSchema.nullable(),
    template: coachTemplateSchema.nullable(),
    progression: z.array(coachProgressionSchema).max(20),
    recovery: coachRecoveryDecisionSchema.nullable(),
  }).strict(),
  historicalEvidence: z.array(coachSessionSchema).max(10),
  constraints: z.array(z.string().min(1).max(500)).min(1).max(20),
  contextTruncated: z.boolean(),
}).strict();

const fitnessFindingSchema = z.object({
  finding: z.string().trim().min(1).max(2_000),
  evidenceLabels: z.array(
    z.string().trim().min(1).max(500),
  ).max(8),
  confidence: confidenceSchema,
}).strict();

const fitnessRecommendationSchema = z.object({
  recommendation: z.string().trim().min(1).max(2_000),
  rationale: z.string().trim().min(1).max(4_000),
  priority: z.enum(["low", "medium", "high"]),
  requiresExplicitUserAction: z.literal(true),
}).strict();

export const fitnessCoachModelOutputSchema = z.object({
  mode: fitnessCoachModeSchema,
  headline: z.string().trim().min(1).max(500),
  summary: z.string().trim().min(1).max(2_000).refine(
    (summary) => !/https?:\/\/|www\./i.test(summary),
    "The spoken summary must not contain URLs.",
  ),
  findings: z.array(fitnessFindingSchema).max(12),
  recommendations: z.array(fitnessRecommendationSchema).max(10),
  cautions: z.array(z.string().trim().min(1).max(2_000)).max(10),
  unknowns: z.array(z.string().trim().min(1).max(2_000)).max(10),
  confidence: confidenceSchema,
}).strict();

export type FitnessCoachMode = z.infer<typeof fitnessCoachModeSchema>;
export type FitnessCoachToolInput = z.infer<
  typeof fitnessCoachToolInputSchema
>;
export type FitnessCoachRequest = z.infer<
  typeof fitnessCoachRequestSchema
>;
export type FitnessCoachContextBundle = z.infer<
  typeof fitnessCoachContextBundleSchema
>;
export type FitnessCoachModelOutput = z.infer<
  typeof fitnessCoachModelOutputSchema
>;
