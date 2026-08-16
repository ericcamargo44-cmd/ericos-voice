import {
  applyTemplateProgression,
  applyTemplateProgressionInputSchema,
  evaluateTemplateProgression,
  evaluateTemplateProgressionInputSchema,
  evaluateWholeTemplateProgression,
  evaluateWholeTemplateProgressionInputSchema,
  ProgressionError,
  setTemplateProgressionPolicy,
  setTemplateProgressionPolicyInputSchema,
} from "../fitness/index.js";
import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import type { ToolDefinition } from "./registry.js";

type ProgressionToolDependencies = {
  database?: EricOSDatabase;
  now?: () => Date;
};

function progressionAuditInput(input: unknown) {
  const value = input as Record<string, unknown>;
  const expected = value.expectedRecommendation as
    | Record<string, unknown>
    | undefined;

  return {
    hasOperationId: typeof value.operationId === "string",
    hasTemplateName: typeof value.templateName === "string",
    hasExerciseName: typeof value.exerciseName === "string",
    hasPolicy: typeof value.progressionPolicy === "object" &&
      value.progressionPolicy !== null,
    clearsPolicy: value.progressionPolicy === null || undefined,
    hasExpectedRecommendation: expected !== undefined,
    expectedDecision: typeof expected?.decision === "string"
      ? expected.decision
      : undefined,
    historyLimit: typeof value.historyLimit === "number"
      ? value.historyLimit
      : undefined,
    exerciseLimit: typeof value.limit === "number"
      ? value.limit
      : undefined,
  };
}

function progressionAuditOutput(output: unknown) {
  const value = output as Record<string, unknown>;
  const recommendations = Array.isArray(value.recommendations)
    ? value.recommendations as Array<Record<string, unknown>>
    : [];
  const decisionCounts = recommendations.reduce<Record<string, number>>(
    (counts, recommendation) => {
      const decision = recommendation.decision;

      if (typeof decision === "string") {
        counts[decision] = (counts[decision] ?? 0) + 1;
      }

      return counts;
    },
    {},
  );

  return {
    ok: value.ok === true,
    code: typeof value.code === "string" ? value.code : undefined,
    action: typeof value.action === "string" ? value.action : undefined,
    decision: typeof value.decision === "string"
      ? value.decision
      : undefined,
    duplicate: value.duplicate === true,
    changed: typeof value.changed === "boolean"
      ? value.changed
      : undefined,
    evaluatedCount: typeof value.evaluatedCount === "number"
      ? value.evaluatedCount
      : undefined,
    truncated: value.truncated === true || undefined,
    decisionCounts: Object.keys(decisionCounts).length > 0
      ? decisionCounts
      : undefined,
  };
}

function runProgressionOperation<Result>(operation: () => Result) {
  try {
    return operation();
  } catch (error) {
    if (error instanceof ProgressionError) {
      return {
        ok: false as const,
        code: error.code,
        message: error.message,
      };
    }

    throw error;
  }
}

export function createProgressionToolDefinitions(
  dependencies: ProgressionToolDependencies = {},
): Record<string, ToolDefinition> {
  const database = dependencies.database ?? getDatabase();
  const now = dependencies.now ?? (() => new Date());

  return {
    set_template_progression_policy: {
      name: "set_template_progression_policy",
      description:
        "Configure or clear one explicit local double-progression increment for a template exercise.",
      access: "write",
      approvalRequired: false,
      inputSchema: setTemplateProgressionPolicyInputSchema,
      auditInput: progressionAuditInput,
      auditOutput: progressionAuditOutput,
      execute: (input) => runProgressionOperation(() =>
        setTemplateProgressionPolicy(
          setTemplateProgressionPolicyInputSchema.parse(input),
          database,
          now(),
        )),
    },
    evaluate_template_progression: {
      name: "evaluate_template_progression",
      description:
        "Read one deterministic local double-progression recommendation without changing the template.",
      access: "read",
      approvalRequired: false,
      inputSchema: evaluateTemplateProgressionInputSchema,
      auditInput: progressionAuditInput,
      auditOutput: progressionAuditOutput,
      execute: (input) => runProgressionOperation(() => ({
        ok: true,
        ...evaluateTemplateProgression(
          evaluateTemplateProgressionInputSchema.parse(input),
          database,
        ),
      })),
    },
    evaluate_workout_template_progression: {
      name: "evaluate_workout_template_progression",
      description:
        "Read bounded deterministic progression recommendations for exercises in one local workout template.",
      access: "read",
      approvalRequired: false,
      inputSchema: evaluateWholeTemplateProgressionInputSchema,
      auditInput: progressionAuditInput,
      auditOutput: progressionAuditOutput,
      execute: (input) => runProgressionOperation(() => ({
        ok: true,
        ...evaluateWholeTemplateProgression(
          evaluateWholeTemplateProgressionInputSchema.parse(input),
          database,
        ),
      })),
    },
    apply_template_progression: {
      name: "apply_template_progression",
      description:
        "Explicitly apply one still-current local INCREASE recommendation to a template exercise.",
      access: "write",
      approvalRequired: false,
      inputSchema: applyTemplateProgressionInputSchema,
      auditInput: progressionAuditInput,
      auditOutput: progressionAuditOutput,
      execute: (input) => runProgressionOperation(() =>
        applyTemplateProgression(
          applyTemplateProgressionInputSchema.parse(input),
          database,
          now(),
        )),
    },
  };
}
