import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import type {
  AnalysisUsage,
} from "../../db/analysisRepository.js";
import type {
  TerraConfig,
} from "./config.js";
import {
  terraReasoningEffortSchema,
} from "./config.js";
import {
  TerraError,
} from "./errors.js";
import {
  buildTerraInstructions,
} from "./instructions.js";
import {
  terraModelOutputSchema,
} from "./outputSchema.js";
import {
  serializeTerraRequest,
} from "./serialization.js";
import {
  extractTerraWebEvidence,
  type TerraWebEvidence,
} from "./sourceExtractor.js";
import type {
  TerraAdapterInput,
  TerraModelAdapter,
} from "./types.js";
import {
  resolveTerraWebPolicy,
} from "./webPolicy.js";
import {
  createTerraWebFailureDiagnostic,
  emptyTerraWebEvidenceDiagnostics,
  emptyTerraResponseStructureDiagnostics,
  logTerraWebFailureDiagnostic,
  type TerraResponseStructureDiagnostics,
  type TerraWebDiagnosticLogger,
  type TerraWebFailureStage,
  type TerraWebResponseStatus,
} from "./webDiagnostics.js";

type TerraResponsesClient = {
  responses: Pick<OpenAI["responses"], "create">;
};

class TerraStructuredOutputError extends Error {
  readonly diagnostics: Pick<
    TerraResponseStructureDiagnostics,
    | "structuredValidationFailureKind"
    | "structuredValidationIssuePaths"
    | "structuredValidationIssueCodes"
  >;

  constructor(
    message: string,
    diagnostics: TerraStructuredOutputError["diagnostics"],
    options: { cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "TerraStructuredOutputError";
    this.diagnostics = diagnostics;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function inspectResponseStructure(
  response: {
    output: unknown;
    incomplete_details?: { reason?: unknown } | null;
  },
): TerraResponseStructureDiagnostics {
  const output = Array.isArray(response.output)
    ? response.output
    : [];
  let assistantMessageCount = 0;
  let outputTextPresent = false;
  let refusalPresent = false;

  for (const item of output) {
    if (!isRecord(item) || item.type !== "message") {
      continue;
    }

    assistantMessageCount += 1;

    if (!Array.isArray(item.content)) {
      continue;
    }

    for (const content of item.content) {
      if (!isRecord(content)) {
        continue;
      }

      outputTextPresent ||= content.type === "output_text" &&
        typeof content.text === "string";
      refusalPresent ||= content.type === "refusal";
    }
  }

  const incompleteReason =
    response.incomplete_details?.reason;

  return {
    ...emptyTerraResponseStructureDiagnostics,
    sdkCallReturnedResponse: true,
    responseOutputItemCount: output.length,
    outputTextPresent,
    refusalPresent,
    assistantMessageCount,
    responseIncompleteReason:
      incompleteReason === "max_output_tokens" ||
      incompleteReason === "content_filter"
        ? incompleteReason
        : response.incomplete_details
          ? "unknown"
          : null,
  };
}

function getStructuredOutputText(output: unknown): string {
  if (Array.isArray(output)) {
    for (const item of output) {
      if (!isRecord(item) || item.type !== "message" ||
          !Array.isArray(item.content)) {
        continue;
      }

      for (const content of item.content) {
        if (isRecord(content) &&
            content.type === "output_text" &&
            typeof content.text === "string") {
          return content.text;
        }
      }
    }
  }

  throw new TerraStructuredOutputError(
    "The Terra response did not contain structured output text.",
    {
      structuredValidationFailureKind:
        "missing_parsed_output",
      structuredValidationIssuePaths: [],
      structuredValidationIssueCodes: [],
    },
  );
}

function parseStructuredOutput(
  output: unknown,
  outputSchema: z.ZodType,
) {
  const text = getStructuredOutputText(output);
  let parsedJson: unknown;

  try {
    parsedJson = JSON.parse(text);
  } catch (error) {
    throw new TerraStructuredOutputError(
      "The Terra response contained invalid structured JSON.",
      {
        structuredValidationFailureKind: "json_syntax",
        structuredValidationIssuePaths: [],
        structuredValidationIssueCodes: ["invalid_json"],
      },
      { cause: error },
    );
  }

  const parsed = outputSchema.safeParse(parsedJson);

  if (!parsed.success) {
    throw new TerraStructuredOutputError(
      "The Terra response failed the application schema.",
      {
        structuredValidationFailureKind: "schema_validation",
        structuredValidationIssuePaths: [
          ...new Set(parsed.error.issues.map((issue) =>
            issue.path.length > 0
              ? issue.path.map(String).join(".")
              : "$")),
        ].slice(0, 20),
        structuredValidationIssueCodes: [
          ...new Set(parsed.error.issues.map((issue) => issue.code)),
        ].slice(0, 20),
      },
      { cause: parsed.error },
    );
  }

  return parsed.data;
}

export type TerraAdapterProfile = {
  outputSchema: z.ZodType;
  outputFormatName: string;
  buildInstructions: typeof buildTerraInstructions;
  serializeRequest: typeof serializeTerraRequest;
  mapOutput: (
    output: unknown,
    input: TerraAdapterInput,
  ) => unknown;
};

const defaultTerraAdapterProfile: TerraAdapterProfile = {
  outputSchema: terraModelOutputSchema,
  outputFormatName: "terra_analysis",
  buildInstructions: buildTerraInstructions,
  serializeRequest: serializeTerraRequest,
  mapOutput: (output) => output,
};

function normalizeResponseStatus(
  value: unknown,
): TerraWebResponseStatus {
  switch (value) {
    case "completed":
    case "failed":
    case "incomplete":
    case "cancelled":
    case "queued":
    case "in_progress":
      return value;
    default:
      return "unknown";
  }
}

function extractUsage(
  usage: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    output_tokens_details: {
      reasoning_tokens: number;
    };
  } | undefined,
): AnalysisUsage | undefined {
  if (!usage) {
    return undefined;
  }

  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    totalTokens: usage.total_tokens,
    reasoningTokens:
      usage.output_tokens_details.reasoning_tokens,
  };
}

function findRefusal(
  output: Array<{
    type: string;
    content?: Array<{
      type: string;
      refusal?: string;
    }>;
  }>,
) {
  for (const item of output) {
    if (item.type !== "message") {
      continue;
    }

    const refusal = item.content?.find(
      (content) => content.type === "refusal",
    );

    if (refusal?.refusal) {
      return refusal.refusal;
    }
  }

  return null;
}

export class OpenAITerraAdapter implements TerraModelAdapter {
  private readonly config: TerraConfig;
  private readonly client: TerraResponsesClient;
  private readonly diagnosticLogger: TerraWebDiagnosticLogger;
  private readonly profile: TerraAdapterProfile;

  constructor(
    config: TerraConfig,
    options: {
      apiKey?: string;
      client?: TerraResponsesClient;
      diagnosticLogger?: TerraWebDiagnosticLogger;
      profile?: TerraAdapterProfile;
    } = {},
  ) {
    this.config = config;
    this.profile = options.profile ?? defaultTerraAdapterProfile;
    this.diagnosticLogger = options.diagnosticLogger ??
      (options.client
        ? () => {}
        : logTerraWebFailureDiagnostic);

    if (options.client) {
      this.client = options.client;
      return;
    }

    const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY;

    if (!apiKey?.trim()) {
      throw new TerraError(
        "TERRA_CONFIGURATION_ERROR",
        "OPENAI_API_KEY is required when the OpenAI Terra adapter is created.",
        { shouldFailRun: false },
      );
    }

    this.client = new OpenAI({
      apiKey,
      maxRetries: 0,
      timeout: config.timeoutMs,
    });
  }

  withProfile(profile: TerraAdapterProfile) {
    return new OpenAITerraAdapter(this.config, {
      client: this.client,
      diagnosticLogger: this.diagnosticLogger,
      profile,
    });
  }

  async analyze(input: TerraAdapterInput) {
    let webEvidence: TerraWebEvidence = {
      actualWebUsed: false,
      webSearchAttempted: false,
      webSearchFailed: false,
      webToolCallCount: 0,
      verifiedSources: [],
      diagnostics: emptyTerraWebEvidenceDiagnostics,
    };
    let responseStatus: TerraWebResponseStatus = "unknown";
    let responseStructure: TerraResponseStructureDiagnostics = {
      ...emptyTerraResponseStructureDiagnostics,
    };
    let responseUsage: AnalysisUsage | undefined;
    let diagnosticLogged = false;

    const emitWebDiagnostic = (
      failureStage: TerraWebFailureStage,
      errorCode: TerraError["code"],
    ) => {
      if (input.request.webMode === "off") {
        return;
      }

      diagnosticLogged = true;

      try {
        this.diagnosticLogger(createTerraWebFailureDiagnostic({
          failureStage,
          errorCode,
          webMode: input.request.webMode,
          responseStatus,
          maxToolCallsConfigured: this.config.maxWebToolCalls,
          evidence: webEvidence.diagnostics,
          responseStructure,
        }));
      } catch {
        // Diagnostics must never change the analysis outcome.
      }
    };

    try {
      const webPolicy = resolveTerraWebPolicy(
        input.request.webMode,
        this.config,
      );
      const webOptions = webPolicy.exposeWebSearch
        ? {
            tools: [{
              type: "web_search" as const,
              search_context_size: "medium" as const,
            }],
            tool_choice: webPolicy.requireWebSearch
              ? "required" as const
              : "auto" as const,
            max_tool_calls: webPolicy.maxWebToolCalls,
            include: [
              "web_search_call.action.sources" as const,
            ],
          }
        : {};
      const response = await this.client.responses.create({
        model: this.config.model,
        instructions: this.profile.buildInstructions(
          input.request.webMode,
        ),
        input: this.profile.serializeRequest(
          input.request,
          input.context,
        ),
        reasoning: {
          effort: this.config.reasoningEffort,
        },
        max_output_tokens: this.config.maxOutputTokens,
        store: false,
        text: {
          format: zodTextFormat(
            this.profile.outputSchema,
            this.profile.outputFormatName,
          ),
        },
        ...webOptions,
      }, {
        signal: input.signal,
        timeout: this.config.timeoutMs,
        maxRetries: 0,
      });
      responseUsage = extractUsage(response.usage);
      responseStatus = normalizeResponseStatus(response.status);
      responseStructure = inspectResponseStructure(response);
      webEvidence = webPolicy.exposeWebSearch
        ? extractTerraWebEvidence(response.output)
        : webEvidence;

      const refusal = findRefusal(response.output);

      if (refusal) {
        emitWebDiagnostic("model_refusal", "TERRA_REFUSAL");
        throw new TerraError(
          "TERRA_REFUSAL",
          `The model refused the Terra request: ${refusal}`,
        );
      }

      if (response.status !== "completed") {
        const detail = response.incomplete_details?.reason ??
          response.error?.message ??
          response.status;

        emitWebDiagnostic(
          "response_incomplete",
          "TERRA_MODEL_ERROR",
        );
        throw new TerraError(
          "TERRA_MODEL_ERROR",
          `The Terra response did not complete: ${detail}.`,
        );
      }

      const parsedOutput = this.profile.mapOutput(
        parseStructuredOutput(
          response.output,
          this.profile.outputSchema,
        ),
        input,
      );
      responseStructure = {
        ...responseStructure,
        outputParsedPresent: true,
      };

      if (webEvidence.webSearchFailed) {
        emitWebDiagnostic(
          webEvidence.diagnostics.failedWebSearchCallCount > 0
            ? "web_call_failed"
            : "no_completed_web_call",
          "TERRA_WEB_FAILED",
        );
        throw new TerraError(
          "TERRA_WEB_FAILED",
          "The Terra response contained a web search call that did not complete.",
        );
      }

      if (webPolicy.requireWebSearch &&
          !webEvidence.actualWebUsed) {
        emitWebDiagnostic(
          "no_web_call",
          "TERRA_WEB_REQUIRED_NOT_USED",
        );
        throw new TerraError(
          "TERRA_WEB_REQUIRED_NOT_USED",
          "The Terra response completed without the required web search call.",
        );
      }

      if (webEvidence.actualWebUsed &&
          webEvidence.verifiedSources.length === 0) {
        emitWebDiagnostic(
          "no_verified_sources",
          "TERRA_WEB_FAILED",
        );
        throw new TerraError(
          "TERRA_WEB_FAILED",
          "The Terra web search returned no verifiable source metadata.",
        );
      }

      const responseReasoningEffort =
        terraReasoningEffortSchema.safeParse(
          response.reasoning?.effort,
        );

      return {
        output: parsedOutput,
        model: response.model,
        reasoningEffort: responseReasoningEffort.success
          ? responseReasoningEffort.data
          : this.config.reasoningEffort,
        usage: responseUsage,
        responseId: response.id,
        actualWebUsed: webEvidence.actualWebUsed,
        verifiedSources: webEvidence.verifiedSources,
        webDiagnostics: webEvidence.diagnostics,
        responseDiagnostics: responseStructure,
      };
    } catch (error) {
      if (error instanceof TerraError) {
        if (!diagnosticLogged) {
          const failureStage: TerraWebFailureStage =
            error.code === "TERRA_WEB_DISABLED"
              ? "policy"
              : error.code === "TERRA_INVALID_OUTPUT"
                ? "structured_output"
                : error.code === "TERRA_REFUSAL"
                  ? "model_refusal"
                  : error.code === "TERRA_WEB_REQUIRED_NOT_USED"
                    ? "no_web_call"
                    : error.code === "TERRA_WEB_FAILED"
                      ? "unknown"
                      : "request_failed";

          emitWebDiagnostic(failureStage, error.code);
        }

        throw responseUsage && !error.usage
          ? new TerraError(error.code, error.message, {
              cause: error.cause ?? error,
              publicMessage: error.publicMessage,
              shouldFailRun: error.shouldFailRun,
              usage: responseUsage,
            })
          : error;
      }

      if (input.signal.aborted) {
        emitWebDiagnostic("request_failed", "TERRA_TIMEOUT");
        throw new TerraError(
          "TERRA_TIMEOUT",
          "The Terra request was aborted by its timeout.",
          { cause: error, usage: responseUsage },
        );
      }

      if (error instanceof TerraStructuredOutputError) {
        responseStructure = {
          ...responseStructure,
          ...error.diagnostics,
        };
        emitWebDiagnostic(
          "structured_output",
          "TERRA_INVALID_OUTPUT",
        );
        throw new TerraError(
          "TERRA_INVALID_OUTPUT",
          error.message,
          { cause: error, usage: responseUsage },
        );
      }

      if (error instanceof z.ZodError ||
          error instanceof SyntaxError) {
        responseStructure = {
          ...responseStructure,
          sdkParseThrew: true,
          structuredValidationFailureKind: "sdk_parse_threw",
          structuredValidationIssuePaths:
            error instanceof z.ZodError
              ? [...new Set(error.issues.map((issue) =>
                  issue.path.length > 0
                    ? issue.path.map(String).join(".")
                    : "$"))].slice(0, 20)
              : [],
          structuredValidationIssueCodes:
            error instanceof z.ZodError
              ? [...new Set(error.issues.map((issue) =>
                  issue.code))].slice(0, 20)
              : ["invalid_json"],
        };
        emitWebDiagnostic(
          "structured_output",
          "TERRA_INVALID_OUTPUT",
        );
        throw new TerraError(
          "TERRA_INVALID_OUTPUT",
          "The SDK failed before returning a parsed Terra response.",
          { cause: error, usage: responseUsage },
        );
      }

      emitWebDiagnostic("request_failed", "TERRA_MODEL_ERROR");
      throw new TerraError(
        "TERRA_MODEL_ERROR",
        error instanceof Error
          ? `The OpenAI Terra request failed: ${error.message}`
          : "The OpenAI Terra request failed.",
        { cause: error, usage: responseUsage },
      );
    }
  }
}

let sharedDefaultAdapter: OpenAITerraAdapter | null = null;

export function getDefaultOpenAITerraAdapter(
  config: TerraConfig,
  options: {
    apiKey?: string;
    profile?: TerraAdapterProfile;
  } = {},
) {
  sharedDefaultAdapter ??= new OpenAITerraAdapter(config, {
    apiKey: options.apiKey,
  });

  return options.profile
    ? sharedDefaultAdapter.withProfile(options.profile)
    : sharedDefaultAdapter;
}
