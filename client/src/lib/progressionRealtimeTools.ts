import { tool } from "@openai/agents/realtime";
import { z } from "zod";

const setTypeSchema = z.enum([
  "warmup",
  "working",
  "backoff",
  "drop",
  "failure",
  "timed",
  "other",
]);
const progressionPolicySchema = z.object({
  strategy: z.literal("double_progression"),
  loadIncrement: z.number().positive().max(5_000),
}).strict();
const progressionTargetSchema = z.object({
  setType: setTypeSchema,
  sets: z.number().int().min(1).max(100),
  repsMin: z.number().int().min(1).max(1_000),
  repsMax: z.number().int().min(1).max(1_000),
  weight: z.number().min(0).max(5_000),
  weightUnit: z.enum(["lb", "kg"]),
}).strict();
const progressionAttemptSchema = z.object({
  performedAt: z.string().datetime({ offset: true }),
  targetSets: z.array(z.object({
    setOrder: z.number().int().min(1).max(1_000),
    setType: setTypeSchema,
    status: z.enum(["completed", "skipped"]),
    reps: z.number().int().min(0).max(10_000).nullable(),
    weight: z.number().min(0).max(5_000).nullable(),
    weightUnit: z.enum(["lb", "kg"]).nullable(),
    rpe: z.number().min(1).max(10).nullable(),
    rir: z.number().min(0).max(10).nullable(),
  }).strict()).max(101),
}).strict();
const increaseRecommendationSchema = z.object({
  decision: z.literal("INCREASE"),
  reasonCode: z.literal("all_target_sets_reached_rep_ceiling"),
  currentTarget: progressionTargetSchema,
  policy: progressionPolicySchema,
  proposedTarget: progressionTargetSchema,
  latestAttempt: progressionAttemptSchema,
}).strict();

type ProgressionRealtimeToolDependencies = {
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

export function createProgressionRealtimeTools(
  dependencies: ProgressionRealtimeToolDependencies,
) {
  async function write(
    action: string,
    input: Record<string, unknown>,
  ) {
    dependencies.activateWorkout();
    dependencies.recordActivity();

    return compactResult(await dependencies.callTool(action, {
      ...input,
      operationId: dependencies.getOperationId(action, input),
    }));
  }

  async function read(
    action: string,
    input: Record<string, unknown>,
  ) {
    dependencies.activateWorkout();
    dependencies.recordActivity();

    return compactResult(await dependencies.callTool(action, input));
  }

  const setTemplateProgressionPolicyTool = tool({
    name: "set_template_progression_policy",
    description:
      "Configure or clear an explicit per-exercise double-progression load increment on a local workout template.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
      exerciseName: z.string().min(1).max(200),
      progressionPolicy: progressionPolicySchema.nullable(),
    }).strict(),
    execute: (input) => write("set_template_progression_policy", input),
  });

  const evaluateTemplateProgressionTool = tool({
    name: "evaluate_template_progression",
    description:
      "Evaluate one exercise's local deterministic progression status without changing its template target.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
      exerciseName: z.string().min(1).max(200),
      historyLimit: z.number().int().min(1).max(10).optional(),
      includeArchived: z.boolean().optional(),
    }).strict(),
    execute: (input) => read("evaluate_template_progression", input),
  });

  const evaluateWorkoutTemplateProgressionTool = tool({
    name: "evaluate_workout_template_progression",
    description:
      "Evaluate bounded exercise-by-exercise deterministic progression for one local workout template without changing it.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
      historyLimit: z.number().int().min(1).max(10).optional(),
      limit: z.number().int().min(1).max(50).optional(),
      includeArchived: z.boolean().optional(),
    }).strict(),
    execute: (input) => read(
      "evaluate_workout_template_progression",
      input,
    ),
  });

  const applyTemplateProgressionTool = tool({
    name: "apply_template_progression",
    description:
      "Apply exactly one previously returned, still-current INCREASE recommendation after Eric explicitly asks to apply it.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
      exerciseName: z.string().min(1).max(200),
      expectedRecommendation: increaseRecommendationSchema,
    }).strict(),
    execute: (input) => write("apply_template_progression", input),
  });

  return {
    setTemplateProgressionPolicyTool,
    evaluateTemplateProgressionTool,
    evaluateWorkoutTemplateProgressionTool,
    applyTemplateProgressionTool,
  };
}
