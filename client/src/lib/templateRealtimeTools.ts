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
const plannedTargetSchema = z.object({
  setType: setTypeSchema.optional(),
  sets: z.number().int().min(1).max(100).optional(),
  repsMin: z.number().int().min(1).max(1_000).optional(),
  repsMax: z.number().int().min(1).max(1_000).optional(),
  weight: z.number().min(0).max(5_000).optional(),
  weightUnit: z.enum(["lb", "kg"]).optional(),
  targetRpe: z.number().min(1).max(10).optional(),
  targetRir: z.number().min(0).max(10).optional(),
  durationSeconds: z.number().int().min(1).max(86_400).optional(),
  distance: z.number().positive().max(1_000_000).optional(),
  distanceUnit: z.enum(["m", "km", "ft", "mi"]).optional(),
  notes: z.string().min(1).max(500).optional(),
}).strict();

type TemplateRealtimeToolDependencies = {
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

export function createTemplateRealtimeTools(
  dependencies: TemplateRealtimeToolDependencies,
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

  const createWorkoutTemplateTool = tool({
    name: "create_workout_template",
    description:
      "Create a reusable local workout template. This does not start a workout.",
    parameters: z.object({
      name: z.string().min(1).max(200),
      workoutType: workoutTypeSchema.optional(),
      notes: z.string().min(1).max(2_000).optional(),
    }).strict(),
    execute: (input) => write("create_workout_template", input),
  });

  const updateWorkoutTemplateTool = tool({
    name: "update_workout_template",
    description:
      "Rename or update bounded metadata for an active workout template.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
      name: z.string().min(1).max(200).optional(),
      workoutType: workoutTypeSchema.nullable().optional(),
      notes: z.string().min(1).max(2_000).nullable().optional(),
    }).strict(),
    execute: (input) => write("update_workout_template", input),
  });

  const addTemplateExerciseTool = tool({
    name: "add_template_exercise",
    description:
      "Append one exercise and planned target to an active workout template. Set confirmExerciseCreation only after Eric explicitly confirms an unmatched exercise should be created.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
      exerciseName: z.string().min(1).max(200),
      plannedTarget: plannedTargetSchema,
      notes: z.string().min(1).max(1_000).optional(),
      confirmExerciseCreation: z.boolean().optional(),
    }).strict(),
    execute: (input) => write("add_template_exercise", input),
  });

  const updateTemplateExerciseTool = tool({
    name: "update_template_exercise",
    description:
      "Update one template exercise's planned target or note without changing started workouts.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
      exerciseName: z.string().min(1).max(200),
      plannedTarget: plannedTargetSchema.optional(),
      notes: z.string().min(1).max(1_000).nullable().optional(),
    }).strict(),
    execute: (input) => write("update_template_exercise", input),
  });

  const removeTemplateExerciseTool = tool({
    name: "remove_template_exercise",
    description:
      "Remove one exercise from a reusable template without changing workout history.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
      exerciseName: z.string().min(1).max(200),
    }).strict(),
    execute: (input) => write("remove_template_exercise", input),
  });

  const reorderTemplateExercisesTool = tool({
    name: "reorder_template_exercises",
    description:
      "Reorder a template by supplying every current exercise exactly once in the new order.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
      orderedExerciseNames: z.array(
        z.string().min(1).max(200),
      ).min(1).max(100),
    }).strict(),
    execute: (input) => write("reorder_template_exercises", input),
  });

  const listWorkoutTemplatesTool = tool({
    name: "list_workout_templates",
    description:
      "List reusable local workout templates, active templates by default.",
    parameters: z.object({
      includeArchived: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }).strict(),
    execute: (input) => read("list_workout_templates", input),
  });

  const getWorkoutTemplateTool = tool({
    name: "get_workout_template",
    description:
      "Read one local workout template and its ordered planned exercise targets.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
    }).strict(),
    execute: (input) => read("get_workout_template", input),
  });

  const archiveWorkoutTemplateTool = tool({
    name: "archive_workout_template",
    description:
      "Archive a reusable template without deleting historical workouts.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
    }).strict(),
    execute: (input) => write("archive_workout_template", input),
  });

  const startWorkoutFromTemplateTool = tool({
    name: "start_workout_from_template",
    description:
      "Start one active workout from a named template and snapshot its planned targets.",
    parameters: z.object({
      templateName: z.string().min(1).max(200),
      performedAt: z.string().datetime({ offset: true }).optional(),
      readiness: z.number().int().min(1).max(10).optional(),
      energyBefore: z.number().int().min(1).max(10).optional(),
      sorenessLevel: z.number().int().min(0).max(10).optional(),
      painLevel: z.number().int().min(0).max(10).optional(),
      sleepQuality: z.number().int().min(1).max(10).optional(),
      sorenessNotes: z.string().min(1).max(2_000).optional(),
      painNotes: z.string().min(1).max(2_000).optional(),
      recoveryNotes: z.string().min(1).max(2_000).optional(),
    }).strict(),
    execute: (input) => write("start_workout_from_template", input),
  });

  return {
    createWorkoutTemplateTool,
    updateWorkoutTemplateTool,
    addTemplateExerciseTool,
    updateTemplateExerciseTool,
    removeTemplateExerciseTool,
    reorderTemplateExercisesTool,
    listWorkoutTemplatesTool,
    getWorkoutTemplateTool,
    archiveWorkoutTemplateTool,
    startWorkoutFromTemplateTool,
  };
}
