import {
  evaluateCurrentWorkoutReadiness,
  evaluateRecoveryAwareProgression,
  evaluateRecoveryAwareProgressionInputSchema,
  evaluateWorkoutReadinessInputSchema,
  RecoveryError,
  updateWorkoutRecoveryCheckin,
  updateWorkoutRecoveryCheckinInputSchema,
} from "../fitness/index.js";
import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import type { ToolDefinition } from "./registry.js";

type RecoveryToolDependencies = {
  database?: EricOSDatabase;
  now?: () => Date;
};

function recoveryAuditInput(input: unknown) {
  const value = input as Record<string, unknown>;
  const fields = [
    "readiness",
    "energyBefore",
    "sleepQuality",
    "sorenessLevel",
    "painLevel",
    "sorenessNotes",
    "painNotes",
    "recoveryNotes",
  ].filter((field) => value[field] !== undefined);

  return {
    hasOperationId: typeof value.operationId === "string",
    hasTemplateName: typeof value.templateName === "string",
    hasExerciseName: typeof value.exerciseName === "string",
    fieldsUpdated: fields,
    fieldCount: fields.length,
    historyLimit: typeof value.historyLimit === "number"
      ? value.historyLimit
      : undefined,
  };
}

function recoveryAuditOutput(output: unknown) {
  const value = output as Record<string, unknown>;
  const directEvaluation = value.evaluation as
    | { decision?: unknown; reasonCodes?: unknown[] }
    | null
    | undefined;
  const recovery = value.recovery as
    | {
        evaluation?: {
          decision?: unknown;
          reasonCodes?: unknown[];
        } | null;
      }
    | undefined;
  const evaluation = directEvaluation ?? recovery?.evaluation;

  return {
    ok: value.ok === true,
    code: typeof value.code === "string" ? value.code : undefined,
    action: typeof value.action === "string" ? value.action : undefined,
    active: typeof value.active === "boolean" ? value.active : undefined,
    state: typeof value.state === "string" ? value.state : undefined,
    decision: typeof evaluation?.decision === "string"
      ? evaluation.decision
      : undefined,
    combinedDecision: typeof value.combinedDecision === "string"
      ? value.combinedDecision
      : undefined,
    reasonCount: Array.isArray(evaluation?.reasonCodes)
      ? evaluation.reasonCodes.length
      : undefined,
    duplicate: value.duplicate === true,
    changed: typeof value.changed === "boolean"
      ? value.changed
      : undefined,
    fieldsUpdatedCount: Array.isArray(value.fieldsUpdated)
      ? value.fieldsUpdated.length
      : undefined,
  };
}

function runRecoveryOperation<Result>(operation: () => Result) {
  try {
    return operation();
  } catch (error) {
    if (error instanceof RecoveryError) {
      return {
        ok: false as const,
        code: error.code,
        message: error.message,
      };
    }

    throw error;
  }
}

export function createRecoveryToolDefinitions(
  dependencies: RecoveryToolDependencies = {},
): Record<string, ToolDefinition> {
  const database = dependencies.database ?? getDatabase();
  const now = dependencies.now ?? (() => new Date());

  return {
    update_workout_recovery_checkin: {
      name: "update_workout_recovery_checkin",
      description:
        "Update explicit numeric recovery signals or bounded recovery notes on the active local workout.",
      access: "write",
      approvalRequired: false,
      inputSchema: updateWorkoutRecoveryCheckinInputSchema,
      auditInput: recoveryAuditInput,
      auditOutput: recoveryAuditOutput,
      execute: (input) => runRecoveryOperation(() =>
        updateWorkoutRecoveryCheckin(
          updateWorkoutRecoveryCheckinInputSchema.parse(input),
          database,
          now(),
        )),
    },
    evaluate_workout_readiness: {
      name: "evaluate_workout_readiness",
      description:
        "Evaluate explicit recovery signals on the active workout using transparent local thresholds without changing data.",
      access: "read",
      approvalRequired: false,
      inputSchema: evaluateWorkoutReadinessInputSchema,
      auditInput: recoveryAuditInput,
      auditOutput: recoveryAuditOutput,
      execute: (input) => runRecoveryOperation(() => {
        evaluateWorkoutReadinessInputSchema.parse(input);
        return {
          ok: true as const,
          ...evaluateCurrentWorkoutReadiness(database),
        };
      }),
    },
    evaluate_recovery_aware_progression: {
      name: "evaluate_recovery_aware_progression",
      description:
        "Overlay the active workout's local recovery decision on one deterministic progression recommendation without mutating either layer.",
      access: "read",
      approvalRequired: false,
      inputSchema: evaluateRecoveryAwareProgressionInputSchema,
      auditInput: recoveryAuditInput,
      auditOutput: recoveryAuditOutput,
      execute: (input) => runRecoveryOperation(() => ({
        ok: true as const,
        ...evaluateRecoveryAwareProgression(
          evaluateRecoveryAwareProgressionInputSchema.parse(input),
          database,
        ),
      })),
    },
  };
}
