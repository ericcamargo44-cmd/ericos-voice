import type {
  AnalysisResult,
  AnalysisSummary,
} from "../types/analysis";

export const ANALYSIS_HISTORY_LIMIT = 5;

type RecentAnalysisLoader = (
  limit: number,
) => Promise<{ analyses: AnalysisSummary[] }>;

type AnalysisResultLoader = (
  analysisId: string,
) => Promise<AnalysisResult>;

export async function loadBoundedAnalysisHistory(
  loadRecent: RecentAnalysisLoader,
  limit = ANALYSIS_HISTORY_LIMIT,
) {
  const boundedLimit = Math.min(
    ANALYSIS_HISTORY_LIMIT,
    Math.max(1, Math.trunc(limit)),
  );
  const response = await loadRecent(boundedLimit);

  return response.analyses.slice(0, boundedLimit);
}

export async function loadPersistedAnalysis(
  analysisId: string,
  loadAnalysis: AnalysisResultLoader,
) {
  return loadAnalysis(analysisId);
}
