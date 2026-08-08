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
} from "./sourceExtractor.js";
import type {
  TerraAdapterInput,
  TerraModelAdapter,
} from "./types.js";
import {
  resolveTerraWebPolicy,
} from "./webPolicy.js";

type TerraResponsesClient = Pick<OpenAI, "responses">;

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

  constructor(
    config: TerraConfig,
    options: {
      apiKey?: string;
      client?: TerraResponsesClient;
    } = {},
  ) {
    this.config = config;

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

  async analyze(input: TerraAdapterInput) {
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
      const response = await this.client.responses.parse({
        model: this.config.model,
        instructions: buildTerraInstructions(
          input.request.webMode,
        ),
        input: serializeTerraRequest(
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
            terraModelOutputSchema,
            "terra_analysis",
          ),
        },
        ...webOptions,
      }, {
        signal: input.signal,
        timeout: this.config.timeoutMs,
        maxRetries: 0,
      });

      const refusal = findRefusal(response.output);

      if (refusal) {
        throw new TerraError(
          "TERRA_REFUSAL",
          `The model refused the Terra request: ${refusal}`,
        );
      }

      if (response.status !== "completed") {
        const detail = response.incomplete_details?.reason ??
          response.error?.message ??
          response.status;

        throw new TerraError(
          "TERRA_MODEL_ERROR",
          `The Terra response did not complete: ${detail}.`,
        );
      }

      if (response.output_parsed === null) {
        throw new TerraError(
          "TERRA_INVALID_OUTPUT",
          "The Terra response did not contain parsed structured output.",
        );
      }

      const webEvidence = webPolicy.exposeWebSearch
        ? extractTerraWebEvidence(response.output)
        : {
            actualWebUsed: false,
            webSearchAttempted: false,
            webSearchFailed: false,
            webToolCallCount: 0,
            verifiedSources: [],
          };

      if (webEvidence.webToolCallCount >
          webPolicy.maxWebToolCalls) {
        throw new TerraError(
          "TERRA_WEB_FAILED",
          "The Terra response exceeded the configured web tool call limit.",
        );
      }

      if (webEvidence.webSearchFailed) {
        throw new TerraError(
          "TERRA_WEB_FAILED",
          "The Terra response contained a web search call that did not complete.",
        );
      }

      if (webPolicy.requireWebSearch &&
          !webEvidence.actualWebUsed) {
        throw new TerraError(
          "TERRA_WEB_REQUIRED_NOT_USED",
          "The Terra response completed without the required web search call.",
        );
      }

      if (webEvidence.actualWebUsed &&
          webEvidence.verifiedSources.length === 0) {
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
        output: terraModelOutputSchema.parse(
          response.output_parsed,
        ),
        model: response.model,
        reasoningEffort: responseReasoningEffort.success
          ? responseReasoningEffort.data
          : this.config.reasoningEffort,
        usage: extractUsage(response.usage),
        responseId: response.id,
        actualWebUsed: webEvidence.actualWebUsed,
        verifiedSources: webEvidence.verifiedSources,
      };
    } catch (error) {
      if (error instanceof TerraError) {
        throw error;
      }

      if (input.signal.aborted) {
        throw new TerraError(
          "TERRA_TIMEOUT",
          "The Terra request was aborted by its timeout.",
          { cause: error },
        );
      }

      if (error instanceof z.ZodError ||
          error instanceof SyntaxError) {
        throw new TerraError(
          "TERRA_INVALID_OUTPUT",
          `The Terra response failed structured validation: ${error.message}`,
          { cause: error },
        );
      }

      throw new TerraError(
        "TERRA_MODEL_ERROR",
        error instanceof Error
          ? `The OpenAI Terra request failed: ${error.message}`
          : "The OpenAI Terra request failed.",
        { cause: error },
      );
    }
  }
}
