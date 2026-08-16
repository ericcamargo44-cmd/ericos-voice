import type {
  AnalysisResult,
  AnalysisSource,
  AnalysisSummary,
  AnalysisWebMode,
} from "../types/analysis";

export type AnalysisPanelState =
  | "idle"
  | "gathering_context"
  | "analyzing"
  | "researching"
  | "complete"
  | "error";

export type AnalysisPanelStatus = {
  label: string;
  detail: string;
};

export type DisplaySource = {
  title: string;
  url: string;
  hostname: string;
};

export type AnalysisPresentation = Pick<
  AnalysisResult,
  | "id"
  | "title"
  | "spokenSummary"
  | "answerMarkdown"
  | "keyFindings"
  | "recommendations"
  | "assumptions"
  | "usedWeb"
  | "createdAt"
> & {
  displayTitle: string;
  fitnessCoachMode: string | null;
  confidenceLabel: "Low" | "Medium" | "High";
  sources: DisplaySource[];
};

const fitnessCoachTitlePattern =
  /^Fitness Coach · ([A-Z_]+) · (.+)$/;

function parseFitnessCoachTitle(title: string) {
  const match = fitnessCoachTitlePattern.exec(title);

  return match
    ? {
        mode: match[1].toLowerCase().replaceAll("_", " "),
        displayTitle: match[2],
      }
    : null;
}

const statusCopy: Record<
  AnalysisPanelState,
  AnalysisPanelStatus
> = {
  idle: {
    label: "Ready for deep analysis",
    detail: "Completed analyses will appear here.",
  },
  gathering_context: {
    label: "Gathering context…",
    detail: "EricOS is loading the requested local records.",
  },
  analyzing: {
    label: "Analyzing…",
    detail: "Terra is working from the requested EricOS context.",
  },
  researching: {
    label: "Researching current sources…",
    detail: "This request explicitly requires current web research.",
  },
  complete: {
    label: "Analysis complete",
    detail: "This result is loaded from EricOS storage.",
  },
  error: {
    label: "Analysis failed",
    detail: "No partial or substitute answer was created.",
  },
};

export function getAnalysisPanelStatus(
  state: AnalysisPanelState,
) {
  return statusCopy[state];
}

export function getAnalysisPanelState(input: {
  inFlight: boolean;
  webMode: AnalysisWebMode;
  hasAnalysis: boolean;
  hasError: boolean;
}): AnalysisPanelState {
  if (input.inFlight) {
    return input.webMode === "required"
      ? "researching"
      : "analyzing";
  }

  if (input.hasError) {
    return "error";
  }

  return input.hasAnalysis ? "complete" : "idle";
}

export function getConfidenceLabel(
  confidence: AnalysisResult["confidence"],
): "Low" | "Medium" | "High" {
  switch (confidence) {
    case "low":
      return "Low";
    case "medium":
      return "Medium";
    case "high":
      return "High";
  }
}

function toDisplaySource(
  source: AnalysisSource,
): DisplaySource | null {
  try {
    const url = new URL(source.url);

    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }

    return {
      title: source.title.trim() || source.domain || url.hostname,
      url: url.toString(),
      hostname: source.domain?.trim() || url.hostname,
    };
  } catch {
    return null;
  }
}

export function getDisplaySources(
  analysis: Pick<AnalysisResult, "usedWeb" | "sources">,
) {
  if (!analysis.usedWeb) {
    return [];
  }

  return analysis.sources
    .map(toDisplaySource)
    .filter((source): source is DisplaySource => source !== null);
}

export function toAnalysisPresentation(
  analysis: AnalysisResult,
): AnalysisPresentation {
  const fitnessCoach = parseFitnessCoachTitle(analysis.title);

  return {
    id: analysis.id,
    title: analysis.title,
    displayTitle: fitnessCoach?.displayTitle ?? analysis.title,
    fitnessCoachMode: fitnessCoach?.mode ?? null,
    spokenSummary: analysis.spokenSummary,
    answerMarkdown: analysis.answerMarkdown,
    keyFindings: analysis.keyFindings,
    recommendations: analysis.recommendations,
    assumptions: analysis.assumptions,
    confidenceLabel: getConfidenceLabel(analysis.confidence),
    usedWeb: analysis.usedWeb,
    sources: getDisplaySources(analysis),
    createdAt: analysis.createdAt,
  };
}

export function getHistoryTitle(
  analysis: AnalysisSummary,
) {
  return analysis.title?.trim() || "Untitled analysis";
}

export function getAnalysisTypeLabel(
  analysisType: AnalysisSummary["analysisType"],
) {
  return analysisType.charAt(0).toUpperCase() + analysisType.slice(1);
}
