import {
  completedAnalysisResultSchema,
  type PersistedAnalysisRun,
} from "./contracts.js";

export function toAnalysisSummary(
  analysis: PersistedAnalysisRun,
) {
  return {
    analysisId: analysis.id,
    analysisType: analysis.analysisType,
    domains: analysis.domains,
    webMode: analysis.webMode,
    status: analysis.status,
    title: analysis.title,
    spokenSummary: analysis.spokenSummary,
    usedWeb: analysis.usedWeb,
    sourceCount: analysis.sources.length,
    createdAt: analysis.createdAt.toISOString(),
  };
}

export function toCompletedAnalysisResult(
  analysis: PersistedAnalysisRun,
) {
  if (analysis.status !== "succeeded") {
    return null;
  }

  const completed = completedAnalysisResultSchema.parse({
    id: analysis.id,
    title: analysis.title,
    spokenSummary: analysis.spokenSummary,
    answerMarkdown: analysis.answerMarkdown,
    keyFindings: analysis.keyFindings,
    recommendations: analysis.recommendations,
    assumptions: analysis.assumptions,
    confidence: analysis.confidence,
    usedWeb: analysis.usedWeb,
    contextManifest: analysis.contextManifest,
    sources: analysis.sources,
    createdAt: analysis.createdAt.toISOString(),
  });

  return {
    id: completed.id,
    title: completed.title,
    spokenSummary: completed.spokenSummary,
    answerMarkdown: completed.answerMarkdown,
    keyFindings: completed.keyFindings,
    recommendations: completed.recommendations,
    assumptions: completed.assumptions,
    confidence: completed.confidence,
    usedWeb: completed.usedWeb,
    sources: completed.sources,
    createdAt: completed.createdAt,
  };
}
