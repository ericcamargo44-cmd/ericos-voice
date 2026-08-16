import {
  addTemplateExercise,
  addTemplateExerciseInputSchema,
  archiveWorkoutTemplate,
  archiveWorkoutTemplateInputSchema,
  compactWorkout,
  createWorkoutTemplate,
  createWorkoutTemplateInputSchema,
  FitnessOperationError,
  getWorkoutTemplate,
  getWorkoutTemplateInputSchema,
  listWorkoutTemplates,
  listWorkoutTemplatesInputSchema,
  removeTemplateExercise,
  removeTemplateExerciseInputSchema,
  reorderTemplateExercises,
  reorderTemplateExercisesInputSchema,
  startWorkoutFromTemplate,
  startWorkoutFromTemplateInputSchema,
  updateTemplateExercise,
  updateTemplateExerciseInputSchema,
  updateWorkoutTemplate,
  updateWorkoutTemplateInputSchema,
  WorkoutTemplateError,
} from "../fitness/index.js";
import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import type { ToolDefinition } from "./registry.js";

type TemplateToolDependencies = {
  database?: EricOSDatabase;
  now?: () => Date;
};

function templateWriteAuditInput(input: unknown) {
  const value = input as Record<string, unknown>;

  return {
    hasOperationId: typeof value.operationId === "string",
    hasTemplateName: typeof value.templateName === "string" ||
      typeof value.name === "string",
    hasExerciseName: typeof value.exerciseName === "string",
    hasPlannedTarget: typeof value.plannedTarget === "object" &&
      value.plannedTarget !== null,
    hasNotes: typeof value.notes === "string",
    confirmsExerciseCreation: value.confirmExerciseCreation === true ||
      undefined,
    orderedExerciseCount: Array.isArray(value.orderedExerciseNames)
      ? value.orderedExerciseNames.length
      : undefined,
  };
}

function templateReadAuditInput(input: unknown) {
  const value = input as Record<string, unknown>;

  return {
    hasTemplateName: typeof value.templateName === "string",
    includeArchived: value.includeArchived === true || undefined,
    limit: typeof value.limit === "number" ? value.limit : undefined,
  };
}

function templateAuditOutput(output: unknown) {
  const value = output as Record<string, unknown>;
  const template = value.template as
    | { status?: unknown; exerciseCount?: unknown }
    | undefined;
  const workout = value.workout as
    | { status?: unknown; exercises?: unknown[] }
    | undefined;

  return {
    ok: value.ok === true,
    code: typeof value.code === "string" ? value.code : undefined,
    action: typeof value.action === "string" ? value.action : undefined,
    duplicate: value.duplicate === true,
    found: typeof value.found === "boolean" ? value.found : undefined,
    templateStatus: typeof template?.status === "string"
      ? template.status
      : undefined,
    exerciseCount: typeof template?.exerciseCount === "number"
      ? template.exerciseCount
      : Array.isArray(workout?.exercises)
        ? workout.exercises.length
        : undefined,
    templateCount: typeof value.templateCount === "number"
      ? value.templateCount
      : undefined,
    workoutStatus: typeof workout?.status === "string"
      ? workout.status
      : undefined,
  };
}

function runTemplateOperation<Result>(operation: () => Result) {
  try {
    return operation();
  } catch (error) {
    if (error instanceof WorkoutTemplateError ||
        error instanceof FitnessOperationError) {
      return {
        ok: false as const,
        code: error.code,
        message: error.message,
        currentWorkout: error instanceof FitnessOperationError
          ? error.currentWorkout
          : undefined,
      };
    }

    throw error;
  }
}

export function createTemplateToolDefinitions(
  dependencies: TemplateToolDependencies = {},
): Record<string, ToolDefinition> {
  const database = dependencies.database ?? getDatabase();
  const now = dependencies.now ?? (() => new Date());

  return {
    create_workout_template: {
      name: "create_workout_template",
      description:
        "Create one reusable local workout template without starting a workout.",
      access: "write",
      approvalRequired: false,
      inputSchema: createWorkoutTemplateInputSchema,
      auditInput: templateWriteAuditInput,
      auditOutput: templateAuditOutput,
      execute: (input) => runTemplateOperation(() => {
        const result = createWorkoutTemplate(
          createWorkoutTemplateInputSchema.parse(input),
          database,
          now(),
        );

        return {
          ok: true,
          action: result.duplicate ? "already_created" : "template_created",
          ...result,
        };
      }),
    },
    update_workout_template: {
      name: "update_workout_template",
      description:
        "Update bounded metadata for an active reusable workout template.",
      access: "write",
      approvalRequired: false,
      inputSchema: updateWorkoutTemplateInputSchema,
      auditInput: templateWriteAuditInput,
      auditOutput: templateAuditOutput,
      execute: (input) => runTemplateOperation(() => {
        const result = updateWorkoutTemplate(
          updateWorkoutTemplateInputSchema.parse(input),
          database,
          now(),
        );

        return {
          ok: true,
          action: result.duplicate ? "already_updated" : "template_updated",
          ...result,
        };
      }),
    },
    add_template_exercise: {
      name: "add_template_exercise",
      description:
        "Append one catalog-resolved exercise and strict planned target to an active template.",
      access: "write",
      approvalRequired: false,
      inputSchema: addTemplateExerciseInputSchema,
      auditInput: templateWriteAuditInput,
      auditOutput: templateAuditOutput,
      execute: (input) => runTemplateOperation(() => {
        const result = addTemplateExercise(
          addTemplateExerciseInputSchema.parse(input),
          database,
          now(),
        );

        return {
          ok: true,
          action: result.duplicate ? "already_added" : "exercise_added",
          ...result,
        };
      }),
    },
    update_template_exercise: {
      name: "update_template_exercise",
      description:
        "Update the snapshottable planned target or note for one template exercise.",
      access: "write",
      approvalRequired: false,
      inputSchema: updateTemplateExerciseInputSchema,
      auditInput: templateWriteAuditInput,
      auditOutput: templateAuditOutput,
      execute: (input) => runTemplateOperation(() => {
        const result = updateTemplateExercise(
          updateTemplateExerciseInputSchema.parse(input),
          database,
          now(),
        );

        return {
          ok: true,
          action: result.duplicate ? "already_updated" : "exercise_updated",
          ...result,
        };
      }),
    },
    remove_template_exercise: {
      name: "remove_template_exercise",
      description:
        "Remove one exercise from an active template without touching workout history.",
      access: "write",
      approvalRequired: false,
      inputSchema: removeTemplateExerciseInputSchema,
      auditInput: templateWriteAuditInput,
      auditOutput: templateAuditOutput,
      execute: (input) => runTemplateOperation(() => {
        const result = removeTemplateExercise(
          removeTemplateExerciseInputSchema.parse(input),
          database,
          now(),
        );

        return {
          ok: true,
          action: result.duplicate ? "already_removed" : "exercise_removed",
          ...result,
        };
      }),
    },
    reorder_template_exercises: {
      name: "reorder_template_exercises",
      description:
        "Replace an active template's exercise order using every current exercise exactly once.",
      access: "write",
      approvalRequired: false,
      inputSchema: reorderTemplateExercisesInputSchema,
      auditInput: templateWriteAuditInput,
      auditOutput: templateAuditOutput,
      execute: (input) => runTemplateOperation(() => {
        const result = reorderTemplateExercises(
          reorderTemplateExercisesInputSchema.parse(input),
          database,
          now(),
        );

        return {
          ok: true,
          action: result.duplicate ? "already_reordered" : "exercises_reordered",
          ...result,
        };
      }),
    },
    list_workout_templates: {
      name: "list_workout_templates",
      description:
        "List bounded reusable workout templates, active templates by default.",
      access: "read",
      approvalRequired: false,
      inputSchema: listWorkoutTemplatesInputSchema,
      auditInput: templateReadAuditInput,
      auditOutput: templateAuditOutput,
      execute: (input) => runTemplateOperation(() => {
        const templates = listWorkoutTemplates(input, database);

        return {
          ok: true,
          templates,
          templateCount: templates.length,
        };
      }),
    },
    get_workout_template: {
      name: "get_workout_template",
      description:
        "Read one reusable local workout template and its ordered planned targets.",
      access: "read",
      approvalRequired: false,
      inputSchema: getWorkoutTemplateInputSchema,
      auditInput: templateReadAuditInput,
      auditOutput: templateAuditOutput,
      execute: (input) => runTemplateOperation(() => {
        const template = getWorkoutTemplate(input, database);

        return {
          ok: true,
          found: template !== null,
          template,
        };
      }),
    },
    archive_workout_template: {
      name: "archive_workout_template",
      description:
        "Archive a reusable workout template without deleting workout history.",
      access: "write",
      approvalRequired: false,
      inputSchema: archiveWorkoutTemplateInputSchema,
      auditInput: templateWriteAuditInput,
      auditOutput: templateAuditOutput,
      execute: (input) => runTemplateOperation(() => {
        const result = archiveWorkoutTemplate(
          archiveWorkoutTemplateInputSchema.parse(input),
          database,
          now(),
        );

        return {
          ok: true,
          action: result.duplicate ? "already_archived" : "template_archived",
          ...result,
        };
      }),
    },
    start_workout_from_template: {
      name: "start_workout_from_template",
      description:
        "Atomically start one workout and snapshot every planned target from an active template.",
      access: "write",
      approvalRequired: false,
      inputSchema: startWorkoutFromTemplateInputSchema,
      auditInput: templateWriteAuditInput,
      auditOutput: templateAuditOutput,
      execute: (input) => runTemplateOperation(() => {
        const result = startWorkoutFromTemplate(
          startWorkoutFromTemplateInputSchema.parse(input),
          database,
          now(),
        );

        return {
          ok: true,
          action: result.duplicate ? "already_started" : "workout_started",
          duplicate: result.duplicate,
          templateName: result.templateName,
          workout: compactWorkout(result.session),
        };
      }),
    },
  };
}
