import { tool } from "@openai/agents/realtime";
import { z } from "zod";

type RecoveryRealtimeToolDependencies = {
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

export function createRecoveryRealtimeTools(
  dependencies: RecoveryRealtimeToolDependencies,
) {
  async function read(
    action: string,
    input: Record<string, unknown>,
  ) {
    dependencies.activateWorkout();
    dependencies.recordActivity();
    return compactResult(await dependencies.callTool(action, input));
  }

  const updateWorkoutRecoveryCheckinTool = tool({
    name: "update_workout_recovery_checkin",
    description:
      "Store only recovery values Eric explicitly reports on the active local workout; never infer numeric values from prose.",
    parameters: z.object({
      readiness: z.number().int().min(1).max(10).optional(),
      energyBefore: z.number().int().min(1).max(10).optional(),
      sleepQuality: z.number().int().min(1).max(10).optional(),
      sorenessLevel: z.number().int().min(0).max(10).optional(),
      painLevel: z.number().int().min(0).max(10).optional(),
      sorenessNotes: z.string().trim().min(1).max(2_000).optional(),
      painNotes: z.string().trim().min(1).max(2_000).optional(),
      recoveryNotes: z.string().trim().min(1).max(2_000).optional(),
    }).strict().refine(
      (value) => Object.keys(value).length > 0,
      "At least one explicit recovery field is required.",
    ),
    async execute(input) {
      dependencies.activateWorkout();
      dependencies.recordActivity();
      return compactResult(await dependencies.callTool(
        "update_workout_recovery_checkin",
        {
          ...input,
          operationId: dependencies.getOperationId(
            "update_workout_recovery_checkin",
            input,
          ),
        },
      ));
    },
  });

  const evaluateWorkoutReadinessTool = tool({
    name: "evaluate_workout_readiness",
    description:
      "Evaluate today's explicit active-workout recovery check-in locally without changing it or calling Terra.",
    parameters: z.object({}).strict(),
    execute: (input) => read("evaluate_workout_readiness", input),
  });

  const evaluateRecoveryAwareProgressionTool = tool({
    name: "evaluate_recovery_aware_progression",
    description:
      "Return separate deterministic performance and current-session recovery decisions for one template exercise without mutation.",
    parameters: z.object({
      templateName: z.string().trim().min(1).max(200),
      exerciseName: z.string().trim().min(1).max(200),
      historyLimit: z.number().int().min(1).max(10).optional(),
    }).strict(),
    execute: (input) => read(
      "evaluate_recovery_aware_progression",
      input,
    ),
  });

  return {
    updateWorkoutRecoveryCheckinTool,
    evaluateWorkoutReadinessTool,
    evaluateRecoveryAwareProgressionTool,
  };
}
