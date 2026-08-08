import { randomUUID } from "node:crypto";

import {
  desc,
  eq,
} from "drizzle-orm";

import {
  analysisRequestSchema,
  analysisSourceSchema,
  completedAnalysisResultSchema,
  persistedAnalysisRunSchema,
  type AnalysisRequest,
  type AnalysisSource,
  type CompletedAnalysisResult,
  type PersistedAnalysisRun,
} from "../analysis/contracts.js";
import {
  getDatabase,
  type EricOSDatabase,
} from "./client.js";
import {
  analysisRuns,
  analysisSources,
} from "./schema.js";

export type AnalysisReservationState =
  | "reserved"
  | "in_progress"
  | "succeeded"
  | "failed";

export type AnalysisReservation = {
  state: AnalysisReservationState;
  analysis: PersistedAnalysisRun;
};

export type AnalysisUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
};

export type MarkAnalysisSucceededInput = {
  result: CompletedAnalysisResult;
  verifiedSources?: AnalysisSource[];
  model?: string;
  reasoningEffort?: string;
  usage?: AnalysisUsage;
  completedAt?: Date;
};

export type MarkAnalysisFailedInput = {
  errorCode: string;
  errorMessage: string;
  model?: string;
  reasoningEffort?: string;
  usage?: AnalysisUsage;
  completedAt?: Date;
};

function normalizeSource(
  source: typeof analysisSources.$inferSelect,
): AnalysisSource {
  return analysisSourceSchema.parse({
    title: source.title,
    url: source.url,
    domain: source.domain ?? undefined,
  });
}

function getSourcesForRun(
  analysisRunId: string,
  database: EricOSDatabase,
) {
  return database
    .select()
    .from(analysisSources)
    .where(eq(analysisSources.analysisRunId, analysisRunId))
    .orderBy(analysisSources.createdAt)
    .all()
    .map(normalizeSource);
}

function normalizeAnalysisRun(
  run: typeof analysisRuns.$inferSelect,
  database: EricOSDatabase,
): PersistedAnalysisRun {
  return persistedAnalysisRunSchema.parse({
    ...run,
    sources: getSourcesForRun(run.id, database),
  });
}

export function getAnalysisById(
  id: string,
  database: EricOSDatabase = getDatabase(),
) {
  const run = database
    .select()
    .from(analysisRuns)
    .where(eq(analysisRuns.id, id))
    .limit(1)
    .all()[0];

  return run
    ? normalizeAnalysisRun(run, database)
    : null;
}

export function getAnalysisByOperationId(
  operationId: string,
  database: EricOSDatabase = getDatabase(),
) {
  const run = database
    .select()
    .from(analysisRuns)
    .where(eq(analysisRuns.operationId, operationId))
    .limit(1)
    .all()[0];

  return run
    ? normalizeAnalysisRun(run, database)
    : null;
}

export function getRecentAnalyses(
  limit = 20,
  database: EricOSDatabase = getDatabase(),
) {
  const boundedLimit = Math.min(
    100,
    Math.max(1, Math.floor(limit)),
  );

  return database
    .select()
    .from(analysisRuns)
    .orderBy(desc(analysisRuns.createdAt))
    .limit(boundedLimit)
    .all()
    .map((run) => normalizeAnalysisRun(run, database));
}

export function reserveAnalysisRun(
  input: AnalysisRequest,
  database: EricOSDatabase = getDatabase(),
): AnalysisReservation {
  const request = analysisRequestSchema.parse(input);
  const now = new Date();
  const id = randomUUID();

  database
    .insert(analysisRuns)
    .values({
      id,
      operationId: request.operationId,
      request: request.request,
      analysisType: request.analysisType,
      domains: request.domains,
      webMode: request.webMode,
      status: "pending",
      usedWeb: false,
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({
      target: analysisRuns.operationId,
    })
    .run();

  const analysis = getAnalysisByOperationId(
    request.operationId,
    database,
  );

  if (!analysis) {
    throw new Error(
      "Analysis reservation did not create or find a run.",
    );
  }

  if (analysis.id === id) {
    return {
      state: "reserved",
      analysis,
    };
  }

  if (analysis.status === "succeeded") {
    return {
      state: "succeeded",
      analysis,
    };
  }

  if (analysis.status === "failed") {
    return {
      state: "failed",
      analysis,
    };
  }

  return {
    state: "in_progress",
    analysis,
  };
}

export function markAnalysisRunning(
  id: string,
  input: {
    model?: string;
    reasoningEffort?: string;
  } = {},
  database: EricOSDatabase = getDatabase(),
) {
  database
    .update(analysisRuns)
    .set({
      status: "running",
      model: input.model ?? null,
      reasoningEffort: input.reasoningEffort ?? null,
      updatedAt: new Date(),
    })
    .where(eq(analysisRuns.id, id))
    .run();

  const analysis = getAnalysisById(id, database);

  if (!analysis) {
    throw new Error(`Analysis run ${id} was not found.`);
  }

  return analysis;
}

export function markAnalysisSucceeded(
  id: string,
  input: MarkAnalysisSucceededInput,
  database: EricOSDatabase = getDatabase(),
) {
  const result = completedAnalysisResultSchema.parse(
    input.result,
  );

  if (result.id !== id) {
    throw new Error(
      "The completed result ID must match the analysis run ID.",
    );
  }

  const completedAt = input.completedAt ?? new Date();
  const verifiedSources = analysisSourceSchema
    .array()
    .max(100)
    .parse(input.verifiedSources ?? []);
  const sourcesByUrl = new Map(
    verifiedSources.map((source) => [source.url, source]),
  );

  database.transaction((transaction) => {
    transaction
      .update(analysisRuns)
      .set({
        status: "succeeded",
        title: result.title,
        model: input.model ?? null,
        reasoningEffort: input.reasoningEffort ?? null,
        spokenSummary: result.spokenSummary,
        answerMarkdown: result.answerMarkdown,
        keyFindings: result.keyFindings,
        recommendations: result.recommendations,
        assumptions: result.assumptions,
        confidence: result.confidence,
        usedWeb: result.usedWeb,
        contextManifest: result.contextManifest,
        inputTokens: input.usage?.inputTokens ?? null,
        outputTokens: input.usage?.outputTokens ?? null,
        totalTokens: input.usage?.totalTokens ?? null,
        reasoningTokens: input.usage?.reasoningTokens ?? null,
        errorCode: null,
        errorMessage: null,
        completedAt,
        updatedAt: completedAt,
      })
      .where(eq(analysisRuns.id, id))
      .run();

    transaction
      .delete(analysisSources)
      .where(eq(analysisSources.analysisRunId, id))
      .run();

    const sourceRecords = Array.from(
      sourcesByUrl.values(),
      (source): typeof analysisSources.$inferInsert => ({
        id: randomUUID(),
        analysisRunId: id,
        title: source.title,
        url: source.url,
        domain: source.domain ?? null,
        createdAt: completedAt,
      }),
    );

    if (sourceRecords.length > 0) {
      transaction
        .insert(analysisSources)
        .values(sourceRecords)
        .run();
    }
  });

  const analysis = getAnalysisById(id, database);

  if (!analysis) {
    throw new Error(`Analysis run ${id} was not found.`);
  }

  return analysis;
}

export function markAnalysisFailed(
  id: string,
  input: MarkAnalysisFailedInput,
  database: EricOSDatabase = getDatabase(),
) {
  const completedAt = input.completedAt ?? new Date();

  database
    .update(analysisRuns)
    .set({
      status: "failed",
      model: input.model ?? null,
      reasoningEffort: input.reasoningEffort ?? null,
      inputTokens: input.usage?.inputTokens ?? null,
      outputTokens: input.usage?.outputTokens ?? null,
      totalTokens: input.usage?.totalTokens ?? null,
      reasoningTokens: input.usage?.reasoningTokens ?? null,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
      completedAt,
      updatedAt: completedAt,
    })
    .where(eq(analysisRuns.id, id))
    .run();

  const analysis = getAnalysisById(id, database);

  if (!analysis) {
    throw new Error(`Analysis run ${id} was not found.`);
  }

  return analysis;
}

export function replaceVerifiedAnalysisSources(
  id: string,
  sources: AnalysisSource[],
  database: EricOSDatabase = getDatabase(),
) {
  const existing = getAnalysisById(id, database);

  if (!existing) {
    throw new Error(`Analysis run ${id} was not found.`);
  }

  const parsedSources = analysisSourceSchema
    .array()
    .max(100)
    .parse(sources);
  const sourcesByUrl = new Map(
    parsedSources.map((source) => [source.url, source]),
  );
  const now = new Date();

  database.transaction((transaction) => {
    transaction
      .delete(analysisSources)
      .where(eq(analysisSources.analysisRunId, id))
      .run();

    const records = Array.from(
      sourcesByUrl.values(),
      (source): typeof analysisSources.$inferInsert => ({
        id: randomUUID(),
        analysisRunId: id,
        title: source.title,
        url: source.url,
        domain: source.domain ?? null,
        createdAt: now,
      }),
    );

    if (records.length > 0) {
      transaction
        .insert(analysisSources)
        .values(records)
        .run();
    }
  });

  return getAnalysisById(id, database);
}
