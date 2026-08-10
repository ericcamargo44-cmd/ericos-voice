import type {
  AnalysisSource,
} from "../../analysis/contracts.js";
import type {
  AnalysisUsage,
} from "../../db/analysisRepository.js";
import type {
  AssembledContext,
  ContextAnalysisRequest,
} from "../../analysis/context/types.js";
import type {
  TerraReasoningEffort,
} from "./config.js";
import type {
  TerraWebEvidenceDiagnostics,
} from "./sourceExtractor.js";
import type {
  TerraResponseStructureDiagnostics,
} from "./webDiagnostics.js";

export type TerraAdapterInput = {
  request: ContextAnalysisRequest;
  context: AssembledContext;
  signal: AbortSignal;
};

export type TerraModelResult = {
  output: unknown;
  model: string;
  reasoningEffort: TerraReasoningEffort;
  usage?: AnalysisUsage;
  responseId?: string;
  actualWebUsed: boolean;
  verifiedSources: AnalysisSource[];
  webDiagnostics?: TerraWebEvidenceDiagnostics;
  responseDiagnostics?: TerraResponseStructureDiagnostics;
};

export interface TerraModelAdapter {
  analyze(input: TerraAdapterInput): Promise<TerraModelResult>;
}
