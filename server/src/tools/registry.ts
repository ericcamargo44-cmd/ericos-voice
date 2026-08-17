import { z } from "zod";

import {
    getActiveProjects,
    getRecentProjects,
    getRecentWorkouts,
    saveProject,
    saveWorkout,
  } from "../db/repository.js";
import {
  createAnalysisToolDefinitions,
} from "./analysisTools.js";
import {
  createFitnessToolDefinitions,
} from "./fitnessTools.js";
import {
  createFitnessCoachToolDefinitions,
} from "./fitnessCoachTools.js";
import {
  createProgressionToolDefinitions,
} from "./progressionTools.js";
import {
  createRecoveryToolDefinitions,
} from "./recoveryTools.js";
import {
  createWorkoutImportToolDefinitions,
} from "./workoutImportTools.js";
import {
  createTemplateToolDefinitions,
} from "./templateTools.js";

export type ToolAccess = "read" | "write";

export type ToolDefinition = {
  name: string;
  description: string;
  access: ToolAccess;
  approvalRequired: boolean;
  inputSchema: z.ZodType;
  execute: (
    input: unknown,
  ) => unknown | Promise<unknown>;
  auditInput?: (input: unknown) => unknown;
  auditOutput?: (output: unknown) => unknown;
};

const emptyInputSchema = z.object({}).strict();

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
  
  const workoutExerciseSchema = z.object({
    name: z.string().trim().min(1).max(200),
  
    sets: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional(),
  
    reps: z
      .string()
      .trim()
      .min(1)
      .max(50)
      .optional(),
  
    weight: z
      .number()
      .min(0)
      .max(2000)
      .optional(),
  
    weightUnit: z
      .enum(["lb", "kg"])
      .optional(),
  
    notes: z
      .string()
      .trim()
      .max(500)
      .optional(),
  });
  
  const workoutInputSchema = z.object({
    workoutType: workoutTypeSchema.default("other"),
  
    durationMinutes: z
      .number()
      .int()
      .min(1)
      .max(600)
      .optional(),
  
    basketballMinutes: z
      .number()
      .int()
      .min(1)
      .max(600)
      .optional(),
  
    exercises: z
      .array(workoutExerciseSchema)
      .max(50)
      .default([]),
  
    energyBefore: z
      .number()
      .int()
      .min(1)
      .max(10)
      .optional(),
  
    energyAfter: z
      .number()
      .int()
      .min(1)
      .max(10)
      .optional(),
  
    sorenessNotes: z
      .string()
      .trim()
      .max(2000)
      .optional(),
  
    painNotes: z
      .string()
      .trim()
      .max(2000)
      .optional(),
  
    summary: z
      .string()
      .trim()
      .min(1)
      .max(3000),
  
    rawTranscript: z
      .string()
      .trim()
      .max(6000)
      .optional(),
  });
  const projectStatusSchema = z.enum([
    "captured",
    "active",
    "paused",
    "completed",
    "archived",
  ]);
  const projectInputSchema = z.object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(200),
  
    objective: z
      .string()
      .trim()
      .min(1)
      .max(3000),
  
    status: projectStatusSchema
      .default("captured"),
  
    currentMilestone: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .optional(),
  
    nextAction: z
      .string()
      .trim()
      .min(1)
      .max(1000),
  
    rawTranscript: z
      .string()
      .trim()
      .max(6000)
      .optional(),
  
    operationId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional(),
  });

const recentRecordsInputSchema = z.object({
  limit: z.number().int().min(1).max(100).default(20),
});

function legacyWriteAuditInput(input: unknown) {
  const value = input as Record<string, unknown>;
  return {
    hasOperationId: typeof value.operationId === "string",
    fields: Object.keys(value)
      .filter((field) => field !== "operationId")
      .filter((field) => value[field] !== undefined)
      .sort(),
  };
}

function legacyRecordAuditOutput(output: unknown) {
  const value = output as Record<string, unknown>;
  return {
    created: typeof value.id === "string",
    status: typeof value.status === "string" ? value.status : undefined,
  };
}

function legacyListAuditOutput(output: unknown) {
  return {
    recordCount: Array.isArray(output) ? output.length : 0,
  };
}

const toolRegistry: Record<string, ToolDefinition> = {
  get_today_context: {
    name: "get_today_context",

    description:
      "Get today's date and temporary EricOS priorities.",

    access: "read",

    approvalRequired: false,

    inputSchema: emptyInputSchema,

    auditInput: () => ({}),

    auditOutput: (output) => ({
      hasDate: typeof (output as { date?: unknown }).date === "string",
      priorityCount: Array.isArray(
        (output as { priorities?: unknown }).priorities,
      )
        ? (output as { priorities: unknown[] }).priorities.length
        : 0,
    }),

    execute: () => {
      const formattedDate = new Intl.DateTimeFormat(
        "en-US",
        {
          timeZone: "America/New_York",
          weekday: "long",
          month: "long",
          day: "numeric",
          year: "numeric",
        },
      ).format(new Date());

      return {
        date: formattedDate,

        calendarConnected: false,

        priorities: [
          "Handle your most important work responsibility.",
          "Choose either your planned workout or a recovery session.",
          "Move EricOS forward by one defined milestone.",
        ],

        note:
          "Google Calendar is not connected yet, so calendar events are not included.",
      };
    },
  },
  get_active_projects: {
    name: "get_active_projects",
  
    description:
      "Retrieve projects whose status is captured or active.",
  
    access: "read",
  
    approvalRequired: false,
  
    inputSchema: recentRecordsInputSchema,

    auditInput: (input) => ({
      limit: (input as { limit?: unknown }).limit,
    }),

    auditOutput: legacyListAuditOutput,
  
    execute: (input) => {
      const parsedInput =
        recentRecordsInputSchema.parse(input);
  
      return getActiveProjects(parsedInput.limit);
    },
  },
  save_workout: {
    name: "save_workout",

    description:
      "Save one workout check-in to the local EricOS database.",

    access: "write",

    approvalRequired: false,

    inputSchema: workoutInputSchema,

    auditInput: legacyWriteAuditInput,

    auditOutput: legacyRecordAuditOutput,

    execute: (input) => {
      const parsedInput = workoutInputSchema.parse(input);

      return saveWorkout(parsedInput);
    },
  },

  get_recent_workouts: {
    name: "get_recent_workouts",

    description:
      "Retrieve the most recently recorded workouts.",

    access: "read",

    approvalRequired: false,

    inputSchema: recentRecordsInputSchema,

    auditInput: (input) => ({
      limit: (input as { limit?: unknown }).limit,
    }),

    auditOutput: legacyListAuditOutput,

    execute: (input) => {
      const parsedInput =
        recentRecordsInputSchema.parse(input);

      return getRecentWorkouts(parsedInput.limit);
    },
  },

  create_project: {
    name: "create_project",

    description:
      "Create one local EricOS project record.",

    access: "write",

    approvalRequired: false,

    inputSchema: projectInputSchema,

    auditInput: legacyWriteAuditInput,

    auditOutput: legacyRecordAuditOutput,

    execute: (input) => {
      const parsedInput = projectInputSchema.parse(input);

      return saveProject(parsedInput);
    },
  },

  get_recent_projects: {
    name: "get_recent_projects",

    description:
      "Retrieve the most recently created projects.",

    access: "read",

    approvalRequired: false,

    inputSchema: recentRecordsInputSchema,

    auditInput: (input) => ({
      limit: (input as { limit?: unknown }).limit,
    }),

    auditOutput: legacyListAuditOutput,

    execute: (input) => {
      const parsedInput =
        recentRecordsInputSchema.parse(input);

      return getRecentProjects(parsedInput.limit);
    },
  },
  ...createFitnessToolDefinitions(),
  ...createFitnessCoachToolDefinitions(),
  ...createTemplateToolDefinitions(),
  ...createProgressionToolDefinitions(),
  ...createRecoveryToolDefinitions(),
  ...createWorkoutImportToolDefinitions(),
  ...createAnalysisToolDefinitions(),
};

export function getRegisteredTool(
  toolName: string,
): ToolDefinition | undefined {
  return toolRegistry[toolName];
}

export function listRegisteredTools() {
  return Object.values(toolRegistry).map((definition) => ({
    name: definition.name,
    description: definition.description,
    access: definition.access,
    approvalRequired: definition.approvalRequired,
  }));
}

export function listRegisteredToolDefinitions(): ToolDefinition[] {
  return Object.values(toolRegistry);
}
