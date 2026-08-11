import { randomUUID } from "node:crypto";

import {
  and,
  desc,
  eq,
  gte,
  lt,
  lte,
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

export type TerraUsagePeriod = {
  runCount: number;
  webRunCount: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  webTotalTokens: number;
};

export type TerraUsageSummary = {
  timeZone: string;
  dayStartedAt: Date;
  monthStartedAt: Date;
  daily: TerraUsagePeriod;
  monthly: TerraUsagePeriod;
};

export type TerraUsageWindow = {
  dayStart: Date;
  nextDayStart: Date;
  monthStart: Date;
  nextMonthStart: Date;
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
  now: Date = new Date(),
): AnalysisReservation {
  const request = analysisRequestSchema.parse(input);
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
    updatedAt?: Date;
  } = {},
  database: EricOSDatabase = getDatabase(),
) {
  database
    .update(analysisRuns)
    .set({
      status: "running",
      model: input.model ?? null,
      reasoningEffort: input.reasoningEffort ?? null,
      updatedAt: input.updatedAt ?? new Date(),
    })
    .where(eq(analysisRuns.id, id))
    .run();

  const analysis = getAnalysisById(id, database);

  if (!analysis) {
    throw new Error(`Analysis run ${id} was not found.`);
  }

  return analysis;
}

function getZonedDateParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]),
  );

  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour,
    minute: values.minute,
    second: values.second,
  };
}

function zonedMidnightToUtc(
  year: number,
  month: number,
  day: number,
  timeZone: string,
) {
  const desiredAsUtc = Date.UTC(year, month - 1, day);
  let candidate = desiredAsUtc;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = getZonedDateParts(new Date(candidate), timeZone);
    const representedAsUtc = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    const adjusted = candidate + desiredAsUtc - representedAsUtc;

    if (adjusted === candidate) {
      break;
    }

    candidate = adjusted;
  }

  return new Date(candidate);
}

export function getTerraUsageWindow(
  now: Date,
  timeZone: string,
): TerraUsageWindow {
  const current = getZonedDateParts(now, timeZone);
  const nextDayCalendar = new Date(Date.UTC(
    current.year,
    current.month - 1,
    current.day + 1,
  ));
  const nextMonthCalendar = new Date(Date.UTC(
    current.year,
    current.month,
    1,
  ));

  return {
    dayStart: zonedMidnightToUtc(
      current.year,
      current.month,
      current.day,
      timeZone,
    ),
    nextDayStart: zonedMidnightToUtc(
      nextDayCalendar.getUTCFullYear(),
      nextDayCalendar.getUTCMonth() + 1,
      nextDayCalendar.getUTCDate(),
      timeZone,
    ),
    monthStart: zonedMidnightToUtc(
      current.year,
      current.month,
      1,
      timeZone,
    ),
    nextMonthStart: zonedMidnightToUtc(
      nextMonthCalendar.getUTCFullYear(),
      nextMonthCalendar.getUTCMonth() + 1,
      1,
      timeZone,
    ),
  };
}

function emptyUsagePeriod(): TerraUsagePeriod {
  return {
    runCount: 0,
    webRunCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    webTotalTokens: 0,
  };
}

function addUsageRow(
  usage: TerraUsagePeriod,
  row: Pick<
    typeof analysisRuns.$inferSelect,
    | "webMode"
    | "inputTokens"
    | "outputTokens"
    | "reasoningTokens"
    | "totalTokens"
  >,
) {
  const inputTokens = row.inputTokens ?? 0;
  const outputTokens = row.outputTokens ?? 0;
  const reasoningTokens = row.reasoningTokens ?? 0;
  const totalTokens = row.totalTokens ??
    inputTokens + outputTokens + reasoningTokens;
  const isWebRun = row.webMode !== "off";

  usage.runCount += 1;
  usage.webRunCount += isWebRun ? 1 : 0;
  usage.inputTokens += inputTokens;
  usage.outputTokens += outputTokens;
  usage.reasoningTokens += reasoningTokens;
  usage.totalTokens += totalTokens;
  usage.webTotalTokens += isWebRun ? totalTokens : 0;
}

export function getTerraUsageSummary(
  options: {
    now?: Date;
    timeZone?: string;
    database?: EricOSDatabase;
  } = {},
): TerraUsageSummary {
  const now = options.now ?? new Date();
  const timeZone = options.timeZone ?? "America/New_York";
  const database = options.database ?? getDatabase();
  const window = getTerraUsageWindow(now, timeZone);
  const rows = database
    .select({
      createdAt: analysisRuns.createdAt,
      webMode: analysisRuns.webMode,
      inputTokens: analysisRuns.inputTokens,
      outputTokens: analysisRuns.outputTokens,
      reasoningTokens: analysisRuns.reasoningTokens,
      totalTokens: analysisRuns.totalTokens,
    })
    .from(analysisRuns)
    .where(and(
      gte(analysisRuns.createdAt, window.monthStart),
      lt(analysisRuns.createdAt, window.nextMonthStart),
    ))
    .all();
  const daily = emptyUsagePeriod();
  const monthly = emptyUsagePeriod();

  for (const row of rows) {
    addUsageRow(monthly, row);

    if (row.createdAt >= window.dayStart &&
        row.createdAt < window.nextDayStart) {
      addUsageRow(daily, row);
    }
  }

  return {
    timeZone,
    dayStartedAt: window.dayStart,
    monthStartedAt: window.monthStart,
    daily,
    monthly,
  };
}

export function recoverStaleAnalysisRuns(
  options: {
    now?: Date;
    staleRunMs: number;
    database?: EricOSDatabase;
  },
) {
  const now = options.now ?? new Date();
  const database = options.database ?? getDatabase();
  const staleBefore = new Date(now.getTime() - options.staleRunMs);
  const result = database
    .update(analysisRuns)
    .set({
      status: "failed",
      errorCode: "TERRA_STALE_RUN_RECOVERED",
      errorMessage:
        "A previously interrupted Terra analysis was closed safely.",
      completedAt: now,
      updatedAt: now,
    })
    .where(and(
      eq(analysisRuns.status, "running"),
      lte(analysisRuns.updatedAt, staleBefore),
    ))
    .run();

  return Number(result.changes);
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
