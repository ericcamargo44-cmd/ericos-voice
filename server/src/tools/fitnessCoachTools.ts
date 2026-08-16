import {
  createDefaultFitnessCoachService,
  fitnessCoachRequestSchema,
  type FitnessCoachRequest,
} from "../fitness/index.js";
import type {
  TerraAnalysisOutcome,
} from "../ai/terra/index.js";
import {
  normalizeTerraError,
} from "../ai/terra/index.js";
import type {
  ToolDefinition,
} from "./registry.js";

export type FitnessCoachToolDependencies = {
  runFitnessCoachAnalysis: (
    input: FitnessCoachRequest,
  ) => Promise<TerraAnalysisOutcome>;
};

let defaultFitnessCoachService: ReturnType<
  typeof createDefaultFitnessCoachService
> | null = null;

function getDefaultDependencies(): FitnessCoachToolDependencies {
  return {
    runFitnessCoachAnalysis: (input) => {
      defaultFitnessCoachService ??=
        createDefaultFitnessCoachService();
      return defaultFitnessCoachService
        .runFitnessCoachAnalysis(input);
    },
  };
}

function failureOnly(
  outcome: Extract<
    TerraAnalysisOutcome,
    { state: "failed" | "in_progress" | "rejected" }
  >,
) {
  return {
    ok: false as const,
    analysisId: outcome.analysis?.id ?? null,
    status: outcome.state,
    errorCode: outcome.error.code,
    message: outcome.error.message,
    usedWeb: false,
    sourceCount: 0,
    duplicate: outcome.duplicate,
    terminalFailure: true as const,
    doNotAnswerFromGeneralKnowledge: true as const,
    responseMode: "failure_only" as const,
  };
}

function auditInput(input: unknown) {
  const request = fitnessCoachRequestSchema.parse(input);

  return {
    mode: request.mode,
    hasTemplateTarget: Boolean(request.templateName),
    hasExerciseTarget: Boolean(request.exerciseName),
    historyLimit: request.historyLimit ?? null,
  };
}

function auditOutput(output: unknown) {
  const result = output as {
    ok?: boolean;
    analysisId?: string | null;
    status?: string;
    duplicate?: boolean;
    errorCode?: string;
    responseMode?: string;
  };

  return {
    ok: result.ok === true,
    analysisId: result.analysisId ?? null,
    status: result.status ?? "unknown",
    duplicate: result.duplicate === true,
    ...(result.errorCode ? { errorCode: result.errorCode } : {}),
    ...(result.responseMode === "failure_only"
      ? { responseMode: "failure_only" }
      : {}),
  };
}

export function createFitnessCoachToolDefinitions(
  dependencies: FitnessCoachToolDependencies =
    getDefaultDependencies(),
): Record<string, ToolDefinition> {
  return {
    run_fitness_coach_analysis: {
      name: "run_fitness_coach_analysis",
      description:
        "Run one bounded, personalized Fitness Coach analysis over trusted local workout facts. Use for plateau, program, recovery-pattern, progress, or active-session reasoning—not deterministic reads or current web research. Failure-only results must not be replaced with generic advice.",
      access: "read",
      approvalRequired: false,
      inputSchema: fitnessCoachRequestSchema,
      auditInput,
      auditOutput,
      async execute(input) {
        const request = fitnessCoachRequestSchema.parse(input);

        try {
          const outcome = await dependencies
            .runFitnessCoachAnalysis(request);

          if (outcome.state !== "succeeded") {
            return failureOnly(outcome);
          }

          return {
            ok: true as const,
            analysisId: outcome.analysis.id,
            status: "succeeded" as const,
            title: outcome.analysis.title ?? "Fitness Coach analysis",
            spokenSummary: outcome.analysis.spokenSummary ??
              "The Fitness Coach analysis completed.",
            mode: request.mode,
            usedWeb: false,
            sourceCount: 0,
            duplicate: outcome.duplicate,
          };
        } catch (error) {
          const terraError = normalizeTerraError(error);

          return {
            ok: false as const,
            analysisId: null,
            status: "failed" as const,
            errorCode: terraError.code,
            message: terraError.publicMessage,
            usedWeb: false,
            sourceCount: 0,
            duplicate: false,
            terminalFailure: true as const,
            doNotAnswerFromGeneralKnowledge: true as const,
            responseMode: "failure_only" as const,
          };
        }
      },
    },
  };
}
