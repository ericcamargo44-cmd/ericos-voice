import {
  analysisRequestSchema,
  analysisSourceSchema,
  completedAnalysisResultSchema,
  type AnalysisRequest,
  type PersistedAnalysisRun,
} from "../../analysis/contracts.js";
import {
  createDefaultContextAssembler,
} from "../../analysis/context/index.js";
import {
  defaultContextLimits,
  type ContextAssembler,
} from "../../analysis/context/assembler.js";
import type {
  AssembledContext,
  ContextAnalysisRequest,
} from "../../analysis/context/types.js";
import {
  markAnalysisFailed,
  markAnalysisRunning,
  markAnalysisSucceeded,
  reserveAnalysisRun,
} from "../../db/analysisRepository.js";
import {
  getDatabase,
  EricOSDatabase,
} from "../../db/client.js";
import {
  loadTerraConfig,
  TerraConfig,
} from "./config.js";
import {
  normalizeTerraError,
  TerraError,
  type TerraErrorCode,
} from "./errors.js";
import {
  OpenAITerraAdapter,
} from "./openaiAdapter.js";
import {
  terraModelOutputSchema,
} from "./outputSchema.js";
import type {
  TerraModelAdapter,
} from "./types.js";
import {
  resolveTerraWebPolicy,
} from "./webPolicy.js";

export type TerraFailure = {
  code: TerraErrorCode | string;
  message: string;
};

export type TerraAnalysisOutcome =
  | {
      state: "succeeded";
      duplicate: boolean;
      analysis: PersistedAnalysisRun;
    }
  | {
      state: "in_progress";
      duplicate: true;
      analysis: PersistedAnalysisRun;
      error: TerraFailure;
    }
  | {
      state: "failed";
      duplicate: boolean;
      analysis: PersistedAnalysisRun;
      error: TerraFailure;
    };

export type TerraServiceOptions = {
  database: EricOSDatabase;
  contextAssembler: Pick<ContextAssembler, "assemble">;
  adapter: TerraModelAdapter;
  config: TerraConfig;
  now?: () => Date;
};

export type DefaultTerraServiceOptions = {
  database?: EricOSDatabase;
  environment?: NodeJS.ProcessEnv;
  now?: () => Date;
  timeZone?: string;
};

function withoutRawTranscript(
  request: AnalysisRequest,
): ContextAnalysisRequest {
  return {
    request: request.request,
    analysisType: request.analysisType,
    domains: request.domains,
    webMode: request.webMode,
    operationId: request.operationId,
  };
}

function validateContextBudget(context: AssembledContext) {
  const payloadBytes = Buffer.byteLength(
    JSON.stringify({
      domains: context.domains,
      sections: context.sections,
      manifest: context.manifest,
    }),
    "utf8",
  );

  if (
    context.metadata.serializedBytes !== payloadBytes ||
    payloadBytes > defaultContextLimits.maxTotalBytes
  ) {
    throw new TerraError(
      "TERRA_CONTEXT_ERROR",
      `The assembled context payload is invalid or exceeds ${defaultContextLimits.maxTotalBytes} bytes.`,
    );
  }
}

function duplicateOutcome(
  state: "in_progress" | "succeeded" | "failed",
  analysis: PersistedAnalysisRun,
): TerraAnalysisOutcome {
  if (state === "succeeded") {
    return {
      state,
      duplicate: true,
      analysis,
    };
  }

  if (state === "failed") {
    return {
      state,
      duplicate: true,
      analysis,
      error: {
        code: analysis.errorCode ?? "TERRA_MODEL_ERROR",
        message: analysis.errorMessage ??
          "The earlier Terra analysis failed.",
      },
    };
  }

  return {
    state,
    duplicate: true,
    analysis,
    error: {
      code: "TERRA_DUPLICATE_OPERATION",
      message:
        "An analysis with this operation ID is already in progress.",
    },
  };
}

export class TerraService {
  private readonly database: EricOSDatabase;
  private readonly contextAssembler: Pick<
    ContextAssembler,
    "assemble"
  >;
  private readonly adapter: TerraModelAdapter;
  private readonly config: TerraConfig;
  private readonly now: () => Date;

  constructor(options: TerraServiceOptions) {
    this.database = options.database;
    this.contextAssembler = options.contextAssembler;
    this.adapter = options.adapter;
    this.config = options.config;
    this.now = options.now ?? (() => new Date());
  }

  async runTerraAnalysis(
    input: unknown,
  ): Promise<TerraAnalysisOutcome> {
    let request: AnalysisRequest;

    try {
      request = analysisRequestSchema.parse(input);
    } catch (error) {
      throw new TerraError(
        "TERRA_CONTEXT_ERROR",
        error instanceof Error
          ? `Invalid Terra analysis request: ${error.message}`
          : "Invalid Terra analysis request.",
        {
          cause: error,
          shouldFailRun: false,
        },
      );
    }

    const reservation = reserveAnalysisRun(
      request,
      this.database,
    );

    if (reservation.state !== "reserved") {
      return duplicateOutcome(
        reservation.state,
        reservation.analysis,
      );
    }

    const analysisId = reservation.analysis.id;
    let context: AssembledContext;

    try {
      resolveTerraWebPolicy(request.webMode, this.config);
    } catch (error) {
      return this.persistFailure(
        analysisId,
        normalizeTerraError(error),
      );
    }

    try {
      context = await this.contextAssembler.assemble(request);
      validateContextBudget(context);
    } catch (error) {
      return this.persistFailure(
        analysisId,
        normalizeTerraError(error, "TERRA_CONTEXT_ERROR"),
      );
    }

    markAnalysisRunning(
      analysisId,
      {
        model: this.config.model,
        reasoningEffort: this.config.reasoningEffort,
      },
      this.database,
    );

    const controller = new AbortController();
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timeoutHandle = setTimeout(() => {
          controller.abort();
          reject(new TerraError(
            "TERRA_TIMEOUT",
            `The Terra request exceeded ${this.config.timeoutMs} ms.`,
          ));
        }, this.config.timeoutMs);
      });
      const modelResult = await Promise.race([
        this.adapter.analyze({
          request: withoutRawTranscript(request),
          context,
          signal: controller.signal,
        }),
        timeout,
      ]);
      const parsedOutput = terraModelOutputSchema.safeParse(
        modelResult.output,
      );

      if (!parsedOutput.success) {
        throw new TerraError(
          "TERRA_INVALID_OUTPUT",
          `The Terra output failed validation: ${parsedOutput.error.message}`,
          { cause: parsedOutput.error },
        );
      }

      const output = parsedOutput.data;
      const parsedSources = analysisSourceSchema
        .array()
        .max(100)
        .safeParse(modelResult.verifiedSources);

      if (!parsedSources.success) {
        throw new TerraError(
          "TERRA_WEB_FAILED",
          `Terra returned invalid verified source metadata: ${parsedSources.error.message}`,
          { cause: parsedSources.error },
        );
      }

      const verifiedSources = parsedSources.data;

      if (request.webMode === "off" &&
          (modelResult.actualWebUsed ||
           verifiedSources.length > 0)) {
        throw new TerraError(
          "TERRA_WEB_FAILED",
          "Terra returned web evidence for a webMode=off request.",
        );
      }

      if (!modelResult.actualWebUsed &&
          verifiedSources.length > 0) {
        throw new TerraError(
          "TERRA_WEB_FAILED",
          "Terra returned sources without a completed web search.",
        );
      }

      if (modelResult.actualWebUsed &&
          verifiedSources.length === 0) {
        throw new TerraError(
          "TERRA_WEB_FAILED",
          "Terra reported completed web research without verifiable sources.",
        );
      }

      if (request.webMode === "required" &&
          !modelResult.actualWebUsed) {
        throw new TerraError(
          "TERRA_WEB_REQUIRED_NOT_USED",
          "Terra did not complete the required web research.",
        );
      }

      const completedAt = this.now();
      const result = completedAnalysisResultSchema.parse({
        id: analysisId,
        ...output,
        usedWeb: modelResult.actualWebUsed,
        contextManifest: context.manifest,
        sources: verifiedSources,
        createdAt: completedAt.toISOString(),
      });
      const analysis = markAnalysisSucceeded(
        analysisId,
        {
          result,
          verifiedSources,
          model: modelResult.model,
          reasoningEffort: modelResult.reasoningEffort,
          usage: modelResult.usage,
          completedAt,
        },
        this.database,
      );

      return {
        state: "succeeded",
        duplicate: false,
        analysis,
      };
    } catch (error) {
      const terraError = normalizeTerraError(error);

      return this.persistFailure(analysisId, terraError);
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private persistFailure(
    analysisId: string,
    error: TerraError,
  ): TerraAnalysisOutcome {
    const analysis = markAnalysisFailed(
      analysisId,
      {
        errorCode: error.code,
        errorMessage: error.publicMessage,
        model: this.config.model,
        reasoningEffort: this.config.reasoningEffort,
        completedAt: this.now(),
      },
      this.database,
    );

    return {
      state: "failed",
      duplicate: false,
      analysis,
      error: {
        code: error.code,
        message: error.publicMessage,
      },
    };
  }
}

export function createDefaultTerraService(
  options: DefaultTerraServiceOptions = {},
) {
  const environment = options.environment ?? process.env;
  const config = loadTerraConfig(environment);
  const database = options.database ?? getDatabase();
  const contextAssembler = createDefaultContextAssembler({
    database,
    now: options.now,
    timeZone: options.timeZone,
  });
  const adapter = new OpenAITerraAdapter(config, {
    apiKey: environment.OPENAI_API_KEY,
  });

  return new TerraService({
    database,
    contextAssembler,
    adapter,
    config,
    now: options.now,
  });
}
