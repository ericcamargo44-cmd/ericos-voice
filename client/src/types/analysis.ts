export type AnalysisType =
  | "analysis"
  | "plan"
  | "comparison"
  | "recommendation"
  | "research";

export type AnalysisDomain =
  | "workouts"
  | "projects"
  | "daily_context"
  | "general";

export type AnalysisWebMode =
  | "off"
  | "auto"
  | "required";

export type AnalysisToolInput = {
  request: string;
  analysisType: AnalysisType;
  domains: AnalysisDomain[];
  webMode: AnalysisWebMode;
};

export type AnalysisSource = {
  title: string;
  url: string;
  domain?: string;
};

export type AnalysisResult = {
  id: string;
  title: string;
  spokenSummary: string;
  answerMarkdown: string;
  keyFindings: string[];
  recommendations: Array<{
    action: string;
    rationale: string;
  }>;
  assumptions: string[];
  confidence: "low" | "medium" | "high";
  usedWeb: boolean;
  sources: AnalysisSource[];
  createdAt: string;
};

export type DeepAnalysisToolResult = {
  ok: boolean;
  analysisId: string | null;
  status: string;
  title?: string;
  spokenSummary?: string;
  usedWeb: boolean;
  sourceCount: number;
  duplicate: boolean;
  errorCode?: string;
  message?: string;
  requiredResearchFailed?: boolean;
  doNotAnswerFromGeneralKnowledge?: boolean;
  terminalFailure?: boolean;
  responseMode?: "failure_only";
};

export type FitnessCoachMode =
  | "SESSION_COACHING"
  | "PLATEAU_ANALYSIS"
  | "PROGRAM_REVIEW"
  | "RECOVERY_ANALYSIS"
  | "PROGRESS_REVIEW";

export type FitnessCoachToolInput = {
  question: string;
  mode: FitnessCoachMode;
  templateName?: string;
  exerciseName?: string;
  historyLimit?: number;
};

export type AnalysisSummary = {
  analysisId: string;
  analysisType: AnalysisType;
  domains: AnalysisDomain[];
  webMode: AnalysisWebMode;
  status: string;
  title: string | null;
  spokenSummary: string | null;
  usedWeb: boolean;
  sourceCount: number;
  createdAt: string;
};
