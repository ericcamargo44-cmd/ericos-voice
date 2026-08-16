import {
  analysisRequestSchema,
  analysisSourceSchema,
  completedAnalysisResultSchema,
  type AnalysisRequest,
  type AnalysisSource,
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
  getAnalysisByOperationId,
  getTerraUsageSummary,
  markAnalysisFailed,
  markAnalysisRunning,
  markAnalysisSucceeded,
  recoverStaleAnalysisRuns,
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
  logTerraHardeningDiagnostic,
  type TerraHardeningDiagnostic,
  type TerraHardeningDiagnosticLogger,
} from "./hardeningDiagnostics.js";
import {
  getDefaultOpenAITerraAdapter,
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
import {
  evaluateTerraUsageGuard,
} from "./usageGuards.js";
import {
  createTerraWebFailureDiagnostic,
  emptyTerraWebEvidenceDiagnostics,
  emptyTerraResponseStructureDiagnostics,
  logTerraWebFailureDiagnostic,
  type TerraResponseStructureDiagnostics,
  type TerraWebDiagnosticLogger,
  type TerraWebFailureStage,
} from "./webDiagnostics.js";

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
    }
  | {
      state: "rejected";
      duplicate: false;
      analysis: null;
      error: TerraFailure;
    };

export type TerraServiceOptions = {
  database: EricOSDatabase;
  contextAssembler: Pick<ContextAssembler, "assemble">;
  adapter: TerraModelAdapter;
  config: TerraConfig;
  now?: () => Date;
  diagnosticLogger?: TerraWebDiagnosticLogger;
  hardeningDiagnosticLogger?: TerraHardeningDiagnosticLogger;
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

function boundVerifiedSources(
  sources: AnalysisSource[],
  limit: number,
) {
  const uniqueSources = Array.from(
    new Map(sources.map((source) => [source.url, source])).values(),
  );

  return {
    sources: uniqueSources.slice(0, limit),
    rawTrustedCount: uniqueSources.length,
    truncatedCount: Math.max(0, uniqueSources.length - limit),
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
  private readonly diagnosticLogger: TerraWebDiagnosticLogger;
  private readonly hardeningDiagnosticLogger:
    TerraHardeningDiagnosticLogger;

  constructor(options: TerraServiceOptions) {
    this.database = options.database;
    this.contextAssembler = options.contextAssembler;
    this.adapter = options.adapter;
    this.config = options.config;
    this.now = options.now ?? (() => new Date());
    this.diagnosticLogger = options.diagnosticLogger ?? (() => {});
    this.hardeningDiagnosticLogger =
      options.hardeningDiagnosticLogger ?? (() => {});
  }

  private emitHardeningDiagnostic(
    diagnostic: TerraHardeningDiagnostic,
  ) {
    try {
      this.hardeningDiagnosticLogger(diagnostic);
    } catch {
      // Diagnostics must never change the analysis outcome.
    }
  }

  private emitWebDiagnostic(
    request: Pick<AnalysisRequest, "webMode">,
    failureStage: TerraWebFailureStage,
    errorCode: TerraErrorCode,
    evidence = emptyTerraWebEvidenceDiagnostics,
    responseStructure: Partial<
      TerraResponseStructureDiagnostics
    > = {},
  ) {
    try {
      this.diagnosticLogger(createTerraWebFailureDiagnostic({
        failureStage,
        errorCode,
        webMode: request.webMode,
        responseStatus: "completed",
        maxToolCallsConfigured: this.config.maxWebToolCalls,
        evidence,
        responseStructure,
      }));
    } catch {
      // Diagnostics must never change the analysis outcome.
    }
  }

  async runTerraAnalysis(
    input: unknown,
  ): Promise<TerraAnalysisOutcome> {
    let request: AnalysisRequest;

    try {
      request = analysisRequestSchema.parse(input);
    } catch (error) {
      throw new TerraError(
        "TERRA_REQUEST_INVALID",
        error instanceof Error
          ? `Invalid Terra analysis request: ${error.message}`
          : "Invalid Terra analysis request.",
        {
          cause: error,
          shouldFailRun: false,
        },
      );
    }

    const requestNow = this.now();
    const staleRunsRecovered = recoverStaleAnalysisRuns({
      now: requestNow,
      staleRunMs: this.config.staleRunMs,
      database: this.database,
    });

    if (staleRunsRecovered > 0) {
      this.emitHardeningDiagnostic({
        event: "terra_stale_recovery",
        stage: "before_reservation",
        staleRunsRecovered,
      });
    }

    const existingAnalysis = getAnalysisByOperationId(
      request.operationId,
      this.database,
    );

    if (existingAnalysis) {
      return duplicateOutcome(
        existingAnalysis.status === "succeeded"
          ? "succeeded"
          : existingAnalysis.status === "failed"
            ? "failed"
            : "in_progress",
        existingAnalysis,
      );
    }

    const usageSummary = getTerraUsageSummary({
      now: requestNow,
      timeZone: this.config.usageTimeZone,
      database: this.database,
    });
    const usageViolation = evaluateTerraUsageGuard(
      usageSummary,
      this.config,
      request.webMode,
    );

    if (usageViolation) {
      const guardError = new TerraError(
        usageViolation.code,
        `Terra usage guard blocked ${usageViolation.category} at ${usageViolation.used}/${usageViolation.limit}.`,
        { shouldFailRun: false },
      );

      this.emitHardeningDiagnostic({
        event: "terra_usage_guard",
        stage: "before_reservation",
        errorCode: guardError.code,
        webMode: request.webMode,
        dailyRunsUsed: usageSummary.daily.runCount,
        dailyRunLimit: this.config.dailyRunLimit,
        monthlyRunsUsed: usageSummary.monthly.runCount,
        monthlyRunLimit: this.config.monthlyRunLimit,
        dailyTokensUsed: usageSummary.daily.totalTokens,
        dailyTokenLimit: this.config.dailyTokenLimit,
        monthlyTokensUsed: usageSummary.monthly.totalTokens,
        monthlyTokenLimit: this.config.monthlyTokenLimit,
      });

      return {
        state: "rejected",
        duplicate: false,
        analysis: null,
        error: {
          code: guardError.code,
          message: guardError.publicMessage,
        },
      };
    }

    const reservation = reserveAnalysisRun(
      request,
      this.database,
      requestNow,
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
      const terraError = normalizeTerraError(error);

      if (request.webMode !== "off") {
        this.emitWebDiagnostic(
          request,
          "policy",
          terraError.code,
        );
      }

      return this.persistFailure(
        analysisId,
        terraError,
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
        updatedAt: this.now(),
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
        this.emitWebDiagnostic(
          request,
          "structured_output",
          "TERRA_INVALID_OUTPUT",
          modelResult.webDiagnostics,
          {
            ...(modelResult.responseDiagnostics ??
              emptyTerraResponseStructureDiagnostics),
            outputParsedPresent: true,
            structuredValidationFailureKind:
              "schema_validation",
            structuredValidationIssuePaths: [
              ...new Set(parsedOutput.error.issues.map((issue) =>
                issue.path.length > 0
                  ? issue.path.map(String).join(".")
                  : "$")),
            ].slice(0, 20),
            structuredValidationIssueCodes: [
              ...new Set(parsedOutput.error.issues.map((issue) =>
                issue.code)),
            ].slice(0, 20),
          },
        );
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
        this.emitWebDiagnostic(
          request,
          "source_extraction",
          "TERRA_WEB_FAILED",
          modelResult.webDiagnostics,
        );
        throw new TerraError(
          "TERRA_WEB_FAILED",
          `Terra returned invalid verified source metadata: ${parsedSources.error.message}`,
          { cause: parsedSources.error },
        );
      }

      const boundedSources = boundVerifiedSources(
        parsedSources.data,
        this.config.maxPersistedSources,
      );
      const verifiedSources = boundedSources.sources;

      if (boundedSources.truncatedCount > 0) {
        this.emitHardeningDiagnostic({
          event: "terra_source_truncation",
          stage: "before_persistence",
          rawTrustedCount: boundedSources.rawTrustedCount,
          persistedTrustedCount: verifiedSources.length,
          truncatedCount: boundedSources.truncatedCount,
        });
      }

      if (request.webMode === "off" &&
          (modelResult.actualWebUsed ||
           verifiedSources.length > 0)) {
        this.emitWebDiagnostic(
          request,
          "source_extraction",
          "TERRA_WEB_FAILED",
          modelResult.webDiagnostics,
        );
        throw new TerraError(
          "TERRA_WEB_FAILED",
          "Terra returned web evidence for a webMode=off request.",
        );
      }

      if (!modelResult.actualWebUsed &&
          verifiedSources.length > 0) {
        this.emitWebDiagnostic(
          request,
          "source_extraction",
          "TERRA_WEB_FAILED",
          modelResult.webDiagnostics,
        );
        throw new TerraError(
          "TERRA_WEB_FAILED",
          "Terra returned sources without a completed web search.",
        );
      }

      if (modelResult.actualWebUsed &&
          verifiedSources.length === 0) {
        this.emitWebDiagnostic(
          request,
          "no_verified_sources",
          "TERRA_WEB_FAILED",
          modelResult.webDiagnostics,
        );
        throw new TerraError(
          "TERRA_WEB_FAILED",
          "Terra reported completed web research without verifiable sources.",
        );
      }

      if (request.webMode === "required" &&
          !modelResult.actualWebUsed) {
        this.emitWebDiagnostic(
          request,
          "no_web_call",
          "TERRA_WEB_REQUIRED_NOT_USED",
          modelResult.webDiagnostics,
        );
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
      let analysis: PersistedAnalysisRun;

      try {
        analysis = markAnalysisSucceeded(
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
      } catch (error) {
        this.emitWebDiagnostic(
          request,
          "persistence",
          "TERRA_MODEL_ERROR",
          modelResult.webDiagnostics,
        );
        throw error;
      }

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
        usage: error.usage,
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
  const adapter = getDefaultOpenAITerraAdapter(config, {
    apiKey: environment.OPENAI_API_KEY,
  });

  return new TerraService({
    database,
    contextAssembler,
    adapter,
    config,
    now: options.now,
    diagnosticLogger: logTerraWebFailureDiagnostic,
    hardeningDiagnosticLogger: logTerraHardeningDiagnostic,
  });
}
