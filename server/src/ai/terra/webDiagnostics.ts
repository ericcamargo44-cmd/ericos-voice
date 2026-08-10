import type {
  WebMode,
} from "../../analysis/contracts.js";
import type {
  TerraErrorCode,
} from "./errors.js";
import type {
  TerraWebEvidenceDiagnostics,
} from "./sourceExtractor.js";

export const terraStructuredValidationFailureKinds = [
  "none",
  "sdk_parse_threw",
  "missing_parsed_output",
  "json_syntax",
  "schema_validation",
] as const;

export type TerraStructuredValidationFailureKind =
  typeof terraStructuredValidationFailureKinds[number];

export type TerraResponseIncompleteReason =
  | "max_output_tokens"
  | "content_filter"
  | "unknown"
  | null;

export type TerraResponseStructureDiagnostics = {
  sdkCallReturnedResponse: boolean;
  sdkParseThrew: boolean;
  responseOutputItemCount: number;
  outputParsedPresent: boolean;
  outputTextPresent: boolean;
  refusalPresent: boolean;
  assistantMessageCount: number;
  responseIncompleteReason: TerraResponseIncompleteReason;
  structuredValidationFailureKind:
    TerraStructuredValidationFailureKind;
  structuredValidationIssuePaths: string[];
  structuredValidationIssueCodes: string[];
};

export const terraWebFailureStages = [
  "policy",
  "request_failed",
  "response_incomplete",
  "model_refusal",
  "structured_output",
  "no_web_call",
  "no_completed_web_call",
  "web_call_failed",
  "source_extraction",
  "no_verified_sources",
  "tool_call_limit",
  "persistence",
  "unknown",
] as const;

export type TerraWebFailureStage =
  typeof terraWebFailureStages[number];

export type TerraWebResponseStatus =
  | "completed"
  | "failed"
  | "incomplete"
  | "cancelled"
  | "queued"
  | "in_progress"
  | "unknown";

export type TerraWebFailureDiagnostic =
  TerraWebEvidenceDiagnostics &
  TerraResponseStructureDiagnostics & {
    event: "terra_web_failure";
    failureStage: TerraWebFailureStage;
    errorCode: TerraErrorCode;
    webMode: WebMode;
    responseStatus: TerraWebResponseStatus;
    maxToolCallsConfigured: number;
    maxToolCallsReached: boolean;
  };

export type TerraWebDiagnosticLogger = (
  diagnostic: TerraWebFailureDiagnostic,
) => void;

export const emptyTerraWebEvidenceDiagnostics:
  TerraWebEvidenceDiagnostics = {
  webSearchCallCount: 0,
  completedWebSearchCallCount: 0,
  failedWebSearchCallCount: 0,
  nonCompletedWebSearchCallCount: 0,
  inProgressWebSearchCallCount: 0,
  searchingWebSearchCallCount: 0,
  unknownStatusWebSearchCallCount: 0,
  searchActionCount: 0,
  openPageActionCount: 0,
  findInPageActionCount: 0,
  rawWebSourceCount: 0,
  urlCitationCount: 0,
  verifiedSourceCount: 0,
  rejectedSourceCount: 0,
  duplicateSourceCount: 0,
};

export const emptyTerraResponseStructureDiagnostics:
TerraResponseStructureDiagnostics = {
  sdkCallReturnedResponse: false,
  sdkParseThrew: false,
  responseOutputItemCount: 0,
  outputParsedPresent: false,
  outputTextPresent: false,
  refusalPresent: false,
  assistantMessageCount: 0,
  responseIncompleteReason: null,
  structuredValidationFailureKind: "none",
  structuredValidationIssuePaths: [],
  structuredValidationIssueCodes: [],
};

export function createTerraWebFailureDiagnostic(input: {
  failureStage: TerraWebFailureStage;
  errorCode: TerraErrorCode;
  webMode: WebMode;
  responseStatus?: TerraWebResponseStatus;
  maxToolCallsConfigured: number;
  evidence?: TerraWebEvidenceDiagnostics;
  responseStructure?: Partial<
    TerraResponseStructureDiagnostics
  >;
}): TerraWebFailureDiagnostic {
  const evidence = input.evidence ??
    emptyTerraWebEvidenceDiagnostics;

  return {
    event: "terra_web_failure",
    failureStage: input.failureStage,
    errorCode: input.errorCode,
    webMode: input.webMode,
    responseStatus: input.responseStatus ?? "unknown",
    ...emptyTerraResponseStructureDiagnostics,
    ...input.responseStructure,
    ...evidence,
    maxToolCallsConfigured: input.maxToolCallsConfigured,
    maxToolCallsReached: hasTerraWebToolCallLimitReached(
      evidence,
      input.maxToolCallsConfigured,
    ),
  };
}

export function hasTerraWebToolCallLimitReached(
  evidence: Pick<TerraWebEvidenceDiagnostics, "webSearchCallCount">,
  maxToolCallsConfigured: number,
) {
  return evidence.webSearchCallCount >= maxToolCallsConfigured;
}

export const logTerraWebFailureDiagnostic:
TerraWebDiagnosticLogger = (diagnostic) => {
  console.error(
    "Terra web diagnostic:",
    JSON.stringify(diagnostic),
  );
};
