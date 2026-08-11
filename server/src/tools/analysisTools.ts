import { z } from "zod";

import {
  analysisRequestSchema,
  type AnalysisRequest,
  type PersistedAnalysisRun,
} from "../analysis/contracts.js";
import {
  toAnalysisSummary,
} from "../analysis/presentation.js";
import {
  createDefaultTerraService,
  isTerraUsageGuardErrorCode,
  normalizeTerraError,
  type TerraAnalysisOutcome,
} from "../ai/terra/index.js";
import {
  getAnalysisById,
  getRecentAnalyses,
} from "../db/analysisRepository.js";
import type {
  ToolDefinition,
} from "./registry.js";
import {
  validateAnalysisWebPolicy,
} from "./analysisPolicy.js";

export const deepAnalysisToolInputSchema =
  analysisRequestSchema;

const recentAnalysesInputSchema = z.object({
  limit: z.number().int().min(1).max(10).default(3),
}).strict();

const analysisByIdInputSchema = z.object({
  analysisId: z.string().trim().min(1).max(200),
}).strict();

export type AnalysisToolDependencies = {
  runTerraAnalysis: (
    input: AnalysisRequest,
  ) => Promise<TerraAnalysisOutcome>;
  getRecentAnalyses: (
    limit: number,
  ) => PersistedAnalysisRun[];
  getAnalysisById: (
    analysisId: string,
  ) => PersistedAnalysisRun | null;
  diagnosticLogger?: AnalysisDispatchDiagnosticLogger;
};

export type AnalysisDispatchDiagnostic = {
  event: "analysis_dispatch_failure";
  stage: "server_policy" | "terra_service_initialization";
  errorCode: string;
  analysisType: AnalysisRequest["analysisType"];
  webMode: AnalysisRequest["webMode"];
  terraServiceInvoked: boolean;
  adapterInvoked: boolean;
};

export type AnalysisDispatchDiagnosticLogger = (
  diagnostic: AnalysisDispatchDiagnostic,
) => void;

const logAnalysisDispatchDiagnostic:
AnalysisDispatchDiagnosticLogger = (diagnostic) => {
  console.error(
    "EricOS analysis diagnostic:",
    JSON.stringify(diagnostic),
  );
};

function emitAnalysisDispatchDiagnostic(
  dependencies: AnalysisToolDependencies,
  diagnostic: Omit<AnalysisDispatchDiagnostic, "event">,
) {
  try {
    dependencies.diagnosticLogger?.({
      event: "analysis_dispatch_failure",
      ...diagnostic,
    });
  } catch {
    // Diagnostics must never change tool behavior.
  }
}

let defaultTerraService: ReturnType<
  typeof createDefaultTerraService
> | null = null;

function getDefaultDependencies(): AnalysisToolDependencies {
  return {
    runTerraAnalysis: (input) => {
      defaultTerraService ??= createDefaultTerraService();
      return defaultTerraService.runTerraAnalysis(input);
    },
    getRecentAnalyses: (limit) => getRecentAnalyses(limit),
    getAnalysisById: (analysisId) =>
      getAnalysisById(analysisId),
    diagnosticLogger: logAnalysisDispatchDiagnostic,
  };
}

function compactFailure(
  outcome: Extract<
    TerraAnalysisOutcome,
    { state: "failed" | "in_progress" | "rejected" }
  >,
  request: AnalysisRequest,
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
    ...requiredResearchFailureDirective(
      request,
      outcome.error,
    ),
  };
}

const requiredResearchFailureMessage =
  "That current-source research failed, so I don't want to give you an answer that might be outdated. I can try the research again, or I can give you a clearly labeled non-current overview if you ask.";

function requiredResearchFailureDirective(
  request: Pick<AnalysisRequest, "webMode">,
  failure?: { code: string; message: string },
) {
  return request.webMode === "required"
    ? {
        message:
          failure && isTerraUsageGuardErrorCode(failure.code)
            ? failure.message
            : requiredResearchFailureMessage,
        requiredResearchFailed: true as const,
        doNotAnswerFromGeneralKnowledge: true as const,
        terminalFailure: true as const,
        responseMode: "failure_only" as const,
      }
    : {};
}

function projectAnalysisAuditInput(input: unknown) {
  const request = deepAnalysisToolInputSchema.parse(input);

  return {
    analysisType: request.analysisType,
    domains: request.domains,
    webMode: request.webMode,
    operationId: request.operationId,
  };
}

function projectAnalysisAuditOutput(output: unknown) {
  const result = output as {
    ok?: boolean;
    analysisId?: string | null;
    status?: string;
    usedWeb?: boolean;
    sourceCount?: number;
    duplicate?: boolean;
    errorCode?: string;
    requiredResearchFailed?: boolean;
    doNotAnswerFromGeneralKnowledge?: boolean;
    terminalFailure?: boolean;
    responseMode?: string;
  };

  return {
    ok: result.ok === true,
    analysisId: result.analysisId ?? null,
    status: result.status ?? "unknown",
    usedWeb: result.usedWeb === true,
    sourceCount: result.sourceCount ?? 0,
    duplicate: result.duplicate === true,
    ...(result.errorCode
      ? { errorCode: result.errorCode }
      : {}),
    ...(result.requiredResearchFailed
      ? { requiredResearchFailed: true }
      : {}),
    ...(result.doNotAnswerFromGeneralKnowledge
      ? { doNotAnswerFromGeneralKnowledge: true }
      : {}),
    ...(result.terminalFailure
      ? { terminalFailure: true }
      : {}),
    ...(result.responseMode === "failure_only"
      ? { responseMode: "failure_only" }
      : {}),
  };
}

function projectAnalysisReadOutput(output: unknown) {
  const result = output as {
    found?: boolean;
    analyses?: unknown[];
    analysis?: { analysisId?: string; status?: string };
  };

  if (Array.isArray(result.analyses)) {
    return {
      count: result.analyses.length,
      analysisIds: result.analyses.map((analysis) =>
        (analysis as { analysisId?: string }).analysisId ?? null),
    };
  }

  return {
    found: result.found === true,
    analysisId: result.analysis?.analysisId ?? null,
    status: result.analysis?.status ?? null,
  };
}

export function createAnalysisToolDefinitions(
  dependencies: AnalysisToolDependencies =
    getDefaultDependencies(),
): Record<string, ToolDefinition> {
  return {
    run_deep_analysis: {
      name: "run_deep_analysis",
      description:
        "Run one substantial Terra analysis. Use webMode=off for personal/local reasoning. Use required only for explicit current or web research. Do not use for greetings, simple explanations, or record retrieval.",
      access: "read",
      approvalRequired: false,
      inputSchema: deepAnalysisToolInputSchema,
      auditInput: projectAnalysisAuditInput,
      auditOutput: projectAnalysisAuditOutput,
      async execute(input) {
        const request = deepAnalysisToolInputSchema.parse(input);
        const policyViolation = validateAnalysisWebPolicy(request);

        if (policyViolation) {
          emitAnalysisDispatchDiagnostic(dependencies, {
            stage: "server_policy",
            errorCode: policyViolation.code,
            analysisType: request.analysisType,
            webMode: request.webMode,
            terraServiceInvoked: false,
            adapterInvoked: false,
          });

          return {
            ok: false as const,
            analysisId: null,
            status: "rejected" as const,
            errorCode: policyViolation.code,
            message: policyViolation.message,
            usedWeb: false,
            sourceCount: 0,
            duplicate: false,
            ...requiredResearchFailureDirective(request),
          };
        }

        try {
          const outcome = await dependencies.runTerraAnalysis(
            request,
          );

          if (outcome.state !== "succeeded") {
            return compactFailure(outcome, request);
          }

          return {
            ok: true as const,
            analysisId: outcome.analysis.id,
            status: "succeeded" as const,
            title: outcome.analysis.title ??
              "Completed analysis",
            spokenSummary: outcome.analysis.spokenSummary ??
              "The analysis completed successfully.",
            usedWeb: outcome.analysis.usedWeb,
            sourceCount: outcome.analysis.sources.length,
            duplicate: outcome.duplicate,
          };
        } catch (error) {
          const terraError = normalizeTerraError(error);

          if (terraError.code === "TERRA_CONFIGURATION_ERROR") {
            emitAnalysisDispatchDiagnostic(dependencies, {
              stage: "terra_service_initialization",
              errorCode: terraError.code,
              analysisType: request.analysisType,
              webMode: request.webMode,
              terraServiceInvoked: false,
              adapterInvoked: false,
            });
          }

          return {
            ok: false as const,
            analysisId: null,
            status: "failed" as const,
            errorCode: terraError.code,
            message: terraError.publicMessage,
            usedWeb: false,
            sourceCount: 0,
            duplicate: false,
            ...requiredResearchFailureDirective(request),
          };
        }
      },
    },
    get_recent_analyses: {
      name: "get_recent_analyses",
      description:
        "Retrieve bounded summaries of prior saved analyses. This never starts a new analysis.",
      access: "read",
      approvalRequired: false,
      inputSchema: recentAnalysesInputSchema,
      auditInput: (input) =>
        recentAnalysesInputSchema.parse(input),
      auditOutput: projectAnalysisReadOutput,
      execute(input) {
        const { limit } = recentAnalysesInputSchema.parse(input);

        return {
          analyses: dependencies
            .getRecentAnalyses(limit)
            .map(toAnalysisSummary),
        };
      },
    },
    get_analysis: {
      name: "get_analysis",
      description:
        "Retrieve one compact saved analysis summary by ID. This never starts a new analysis.",
      access: "read",
      approvalRequired: false,
      inputSchema: analysisByIdInputSchema,
      auditInput: (input) =>
        analysisByIdInputSchema.parse(input),
      auditOutput: projectAnalysisReadOutput,
      execute(input) {
        const { analysisId } = analysisByIdInputSchema.parse(input);
        const analysis = dependencies.getAnalysisById(analysisId);

        return analysis
          ? {
              found: true,
              analysis: toAnalysisSummary(analysis),
            }
          : {
              found: false,
              analysisId,
            };
      },
    },
  };
}
