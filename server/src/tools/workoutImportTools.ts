import { Buffer } from "node:buffer";

import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import {
  confirmWorkoutImport,
  confirmWorkoutImportInputSchema,
  getFitnessConfiguration,
  parseWorkoutImport,
  parseWorkoutImportInputSchema,
  WorkoutImportError,
  type FitnessConfiguration,
} from "../fitness/index.js";
import type { ToolDefinition } from "./registry.js";

type WorkoutImportToolDependencies = {
  database?: EricOSDatabase;
  configuration?: FitnessConfiguration;
  now?: () => Date;
};

function importAuditInput(input: unknown) {
  const value = input as Record<string, unknown>;
  const rawNote = typeof value.rawNote === "string" ? value.rawNote : "";

  return {
    noteBytes: Buffer.byteLength(rawNote, "utf8"),
    hasPerformedAt: typeof value.performedAt === "string",
    hasWorkoutTypeOverride:
      typeof value.workoutTypeOverride === "string",
    hasOperationId: typeof value.operationId === "string",
    confirmUnmatchedExercises:
      value.confirmUnmatchedExercises === true || undefined,
  };
}

function importAuditOutput(output: unknown) {
  const value = output as Record<string, unknown>;
  const preview = value.preview as Record<string, unknown> | undefined;

  return {
    ok: value.ok === true,
    code: typeof value.code === "string" ? value.code : undefined,
    status: typeof value.status === "string" ? value.status : undefined,
    duplicate: value.duplicate === true,
    exerciseCount: typeof value.exerciseCount === "number"
      ? value.exerciseCount
      : typeof preview?.exerciseCount === "number"
        ? preview.exerciseCount
        : undefined,
    setCount: typeof value.setCount === "number"
      ? value.setCount
      : typeof preview?.setCount === "number"
        ? preview.setCount
        : undefined,
    warningCount: typeof preview?.warningCount === "number"
      ? preview.warningCount
      : undefined,
    unresolvedCount: typeof preview?.unresolvedCount === "number"
      ? preview.unresolvedCount
      : undefined,
    unmatchedExerciseCount:
      typeof preview?.unmatchedExerciseCount === "number"
        ? preview.unmatchedExerciseCount
        : undefined,
  };
}

export function createWorkoutImportToolDefinitions(
  dependencies: WorkoutImportToolDependencies = {},
): Record<string, ToolDefinition> {
  const database = dependencies.database ?? getDatabase();
  const configuration = dependencies.configuration ??
    getFitnessConfiguration();
  const now = dependencies.now ?? (() => new Date());

  return {
    parse_workout_import: {
      name: "parse_workout_import",
      description:
        "Parse one bounded workout scratchpad locally into a side-effect-free preview.",
      access: "read",
      approvalRequired: false,
      inputSchema: parseWorkoutImportInputSchema,
      auditInput: importAuditInput,
      auditOutput: importAuditOutput,
      execute: (input) => ({
        ok: true,
        preview: parseWorkoutImport(
          parseWorkoutImportInputSchema.parse(input),
          {
            database,
            defaultWeightUnit: configuration.defaultWeightUnit,
            now: now(),
          },
        ),
      }),
    },
    confirm_workout_import: {
      name: "confirm_workout_import",
      description:
        "Reparse and atomically persist one explicitly confirmed completed workout import.",
      access: "write",
      approvalRequired: true,
      inputSchema: confirmWorkoutImportInputSchema,
      auditInput: importAuditInput,
      auditOutput: importAuditOutput,
      execute: (input) => {
        try {
          return {
            ok: true,
            ...confirmWorkoutImport(
              confirmWorkoutImportInputSchema.parse(input),
              {
                database,
                configuration,
                now: now(),
              },
            ),
          };
        } catch (error) {
          if (error instanceof WorkoutImportError) {
            return {
              ok: false,
              code: error.code,
              message: error.message,
            };
          }

          return {
            ok: false,
            code: "WORKOUT_IMPORT_FAILED",
            message: "The workout import could not be completed safely.",
          };
        }
      },
    },
  };
}
