import { tool } from "@openai/agents/realtime";
import { z } from "zod";

import type {
  AnalysisResult,
  DeepAnalysisToolResult,
  FitnessCoachToolInput,
} from "../types/analysis";
import {
  loadCompletedAnalysisOnce,
} from "./analysisRealtimeTools";

export const fitnessCoachToolParametersSchema = z.object({
  question: z.string().trim().min(1).max(2_000),
  mode: z.enum([
    "SESSION_COACHING",
    "PLATEAU_ANALYSIS",
    "PROGRAM_REVIEW",
    "RECOVERY_ANALYSIS",
    "PROGRESS_REVIEW",
  ]),
  templateName: z.string().trim().min(1).max(200).optional(),
  exerciseName: z.string().trim().min(1).max(200).optional(),
  historyLimit: z.number().int().min(1).max(10).optional(),
}).strict();

export type FitnessCoachRealtimeToolOptions = {
  canStartAnalysis: () => boolean;
  getOperationId: (input: FitnessCoachToolInput) => string;
  beginAnalysis: (input: FitnessCoachToolInput) => void;
  finishAnalysis: () => void;
  runAnalysis: (
    input: FitnessCoachToolInput,
    operationId: string,
  ) => Promise<DeepAnalysisToolResult>;
  loadAnalysis: (analysisId: string) => Promise<AnalysisResult>;
  preserveAnalysis: (analysis: AnalysisResult) => void;
  setAnalysisError: (message: string) => void;
  normalizeError: (error: unknown) => string;
};

function failureResult(
  errorCode: string,
  message: string,
): DeepAnalysisToolResult {
  return {
    ok: false,
    analysisId: null,
    status: "failed",
    errorCode,
    message,
    usedWeb: false,
    sourceCount: 0,
    duplicate: false,
    terminalFailure: true,
    doNotAnswerFromGeneralKnowledge: true,
    responseMode: "failure_only",
  };
}

export function createFitnessCoachRealtimeTool(
  options: FitnessCoachRealtimeToolOptions,
) {
  return tool({
    name: "run_fitness_coach_analysis",
    description:
      "Your first response action must be this tool call with no spoken preamble. Use for personalized plateau, program-review, progress-review, recovery-pattern, or active-session coaching that requires reasoning across saved fitness facts. Do not use for deterministic reads, progression checks, recovery checks, writes, or web research. On failure_only, speak only message and stop.",
    parameters: fitnessCoachToolParametersSchema,
    async execute(input) {
      const toolInput = input as FitnessCoachToolInput;

      if (!options.canStartAnalysis()) {
        return JSON.stringify(failureResult(
          "TERRA_SESSION_TIME_REMAINING",
          "There is not enough time left in this voice session to safely start Fitness Coach analysis. Start a new conversation and try again.",
        ));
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
              "Unable to preserve the completed Fitness Coach analysis:",
              error,
            );
            options.setAnalysisError(
              "The Fitness Coach analysis completed, but its written result could not be loaded.",
            );
          }
        } else {
          options.setAnalysisError(
            result.message ?? "The Fitness Coach analysis did not complete.",
          );
        }

        return JSON.stringify(result);
      } catch (error) {
        const message = options.normalizeError(error);
        options.setAnalysisError(message);
        return JSON.stringify(failureResult(
          "TERRA_TOOL_REQUEST_FAILED",
          message,
        ));
      } finally {
        options.finishAnalysis();
      }
    },
  });
}
