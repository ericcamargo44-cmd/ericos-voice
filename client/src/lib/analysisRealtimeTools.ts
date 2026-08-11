import { tool } from "@openai/agents/realtime";
import { z } from "zod";

import type {
  AnalysisResult,
  AnalysisSummary,
  AnalysisToolInput,
  DeepAnalysisToolResult,
} from "../types/analysis";
import {
  analysisToolParametersSchema,
} from "./analysis";

export type AnalysisRealtimeToolOptions = {
  canStartAnalysis: () => boolean;
  getOperationId: (input: AnalysisToolInput) => string;
  beginAnalysis: (input: AnalysisToolInput) => void;
  finishAnalysis: () => void;
  runAnalysis: (
    input: AnalysisToolInput,
    operationId: string,
  ) => Promise<DeepAnalysisToolResult>;
  loadAnalysis: (
    analysisId: string,
  ) => Promise<AnalysisResult>;
  preserveAnalysis: (analysis: AnalysisResult) => void;
  setAnalysisError: (message: string) => void;
  normalizeError: (error: unknown) => string;
  recordReadActivity: () => void;
  getRecentAnalyses: (
    limit: number,
  ) => Promise<{ analyses: AnalysisSummary[] }>;
  getAnalysis: (
    analysisId: string,
  ) => Promise<{
    found: boolean;
    analysis?: AnalysisSummary;
  }>;
};

const requiredResearchFailureMessage =
  "That current-source research failed, so I don't want to give you an answer that might be outdated. I can try the research again, or I can give you a clearly labeled non-current overview if you ask.";

function requiredResearchFailureDirective(
  input: AnalysisToolInput,
) {
  return input.webMode === "required"
    ? {
        message: requiredResearchFailureMessage,
        requiredResearchFailed: true as const,
        doNotAnswerFromGeneralKnowledge: true as const,
        terminalFailure: true as const,
        responseMode: "failure_only" as const,
      }
    : {};
}

export function createAnalysisRealtimeTools(
  options: AnalysisRealtimeToolOptions,
) {
  const runDeepAnalysisTool = tool({
    name: "run_deep_analysis",
    description:
      "Your first response action must be this tool call: emit no speech or text before invoking it. Use only for substantial analysis, planning, comparison, personalized recommendations, pattern detection, or explicit current web research. Keep webMode off for local EricOS reasoning. If responseMode is failure_only, speak only message and stop with no examples, facts, questions, or elaboration.",
    parameters: analysisToolParametersSchema,
    async execute(input) {
      const toolInput = input as AnalysisToolInput;

      if (!options.canStartAnalysis()) {
        return JSON.stringify({
          ok: false,
          analysisId: null,
          status: "rejected",
          errorCode: "TERRA_SESSION_TIME_REMAINING",
          message:
            "There is not enough time left in this voice session to safely start a deep analysis. Start a new conversation and try again.",
          usedWeb: false,
          sourceCount: 0,
          duplicate: false,
          ...requiredResearchFailureDirective(toolInput),
        } satisfies DeepAnalysisToolResult);
      }

      const operationId = options.getOperationId(toolInput);
      options.beginAnalysis(toolInput);

      try {
        const result = await options.runAnalysis(
          toolInput,
          operationId,
        );

        if (result.ok && result.analysisId) {
          try {
            await loadCompletedAnalysisOnce(
              result.analysisId,
              options.loadAnalysis,
              options.preserveAnalysis,
            );
          } catch (error) {
            console.error(
              "Unable to preserve the completed analysis for display:",
              error,
            );
            options.setAnalysisError(
              "The analysis completed, but its written result could not be loaded.",
            );
          }
        } else {
          options.setAnalysisError(
            result.message ??
              "The deeper analysis did not complete.",
          );
        }

        return JSON.stringify(result);
      } catch (error) {
        const message = options.normalizeError(error);
        options.setAnalysisError(message);

        return JSON.stringify({
          ok: false,
          analysisId: null,
          status: "failed",
          errorCode: "TERRA_TOOL_REQUEST_FAILED",
          message,
          usedWeb: false,
          sourceCount: 0,
          duplicate: false,
          ...requiredResearchFailureDirective(toolInput),
        } satisfies DeepAnalysisToolResult);
      } finally {
        options.finishAnalysis();
      }
    },
  });

  const getRecentAnalysesTool = tool({
    name: "get_recent_analyses",
    description:
      "Use when Eric asks what a previous or latest saved analysis concluded. This retrieves existing summaries and never starts Terra.",
    parameters: z.object({
      limit: z.number().int().min(1).max(5).optional(),
    }),
    async execute({ limit }) {
      options.recordReadActivity();
      return JSON.stringify(
        await options.getRecentAnalyses(limit ?? 3),
      );
    },
  });

  const getAnalysisTool = tool({
    name: "get_analysis",
    description:
      "Retrieve one existing compact analysis summary by analysis ID. Never use this to start a new analysis.",
    parameters: z.object({
      analysisId: z.string().min(1).max(200),
    }),
    async execute({ analysisId }) {
      options.recordReadActivity();
      return JSON.stringify(
        await options.getAnalysis(analysisId),
      );
    },
  });

  return {
    runDeepAnalysisTool,
    getRecentAnalysesTool,
    getAnalysisTool,
  };
}

export async function loadCompletedAnalysisOnce(
  analysisId: string,
  loadAnalysis: (analysisId: string) => Promise<AnalysisResult>,
  preserveAnalysis: (analysis: AnalysisResult) => void,
) {
  const analysis = await loadAnalysis(analysisId);
  preserveAnalysis(analysis);

  return analysis;
}
