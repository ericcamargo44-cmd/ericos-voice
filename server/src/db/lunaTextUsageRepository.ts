import { randomUUID } from "node:crypto";

import type { LunaTextConfig } from "../luna/config.js";
import { getTerraUsageWindow } from "./analysisRepository.js";
import { getDatabase, type EricOSDatabase } from "./client.js";

export type LunaTextUsage = {
  runCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

export type LunaTextUsageSummary = {
  daily: LunaTextUsage;
  monthly: LunaTextUsage;
};

export type LunaTextBudgetCode =
  | "LUNA_TEXT_DAILY_RUN_LIMIT_REACHED"
  | "LUNA_TEXT_MONTHLY_RUN_LIMIT_REACHED"
  | "LUNA_TEXT_DAILY_TOKEN_LIMIT_REACHED"
  | "LUNA_TEXT_MONTHLY_TOKEN_LIMIT_REACHED";

export type LunaTextBudgetViolation = {
  code: LunaTextBudgetCode;
  used: number;
  limit: number;
  period: "day" | "month";
  category: "runs" | "tokens";
};

export type LunaTextUsageLedger = {
  reserve: (input: {
    operationId: string;
    model: string;
    now: Date;
  }) => LunaTextReservation;
  checkTokenBudget: (now: Date) => LunaTextBudgetViolation | null;
  recordUsage: (input: {
    runId: string;
    modelRequestCount: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    now: Date;
  }) => void;
  complete: (input: {
    runId: string;
    now: Date;
  }) => void;
  fail: (input: {
    runId: string;
    errorCode: string;
    modelRequestCount: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    now: Date;
  }) => void;
};

export type LunaTextReservation =
  | { state: "reserved"; runId: string }
  | { state: "duplicate"; runId: string }
  | { state: "blocked"; violation: LunaTextBudgetViolation };

export const lunaTextStaleRunErrorCode = "LUNA_TEXT_STALE_RUN_RECOVERED";

type UsageRow = {
  runCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

function readUsage(
  database: EricOSDatabase,
  start: Date,
  end: Date,
): LunaTextUsage {
  const row = database.$client.prepare(`
    SELECT COUNT(*) AS runCount,
           COALESCE(SUM(input_tokens), 0) AS inputTokens,
           COALESCE(SUM(output_tokens), 0) AS outputTokens,
           COALESCE(SUM(total_tokens), 0) AS totalTokens
    FROM luna_text_runs
    WHERE created_at >= ? AND created_at < ?
  `).get(start.getTime(), end.getTime()) as UsageRow;

  return {
    runCount: Number(row.runCount),
    inputTokens: Number(row.inputTokens),
    outputTokens: Number(row.outputTokens),
    totalTokens: Number(row.totalTokens),
  };
}

export function getLunaTextUsageSummary(options: {
  now: Date;
  timeZone: string;
  database?: EricOSDatabase;
}): LunaTextUsageSummary {
  const database = options.database ?? getDatabase();
  const window = getTerraUsageWindow(options.now, options.timeZone);
  return {
    daily: readUsage(database, window.dayStart, window.nextDayStart),
    monthly: readUsage(database, window.monthStart, window.nextMonthStart),
  };
}

export function evaluateLunaTextBudget(
  summary: LunaTextUsageSummary,
  config: LunaTextConfig,
  categories: ReadonlySet<"runs" | "tokens"> = new Set(["runs", "tokens"]),
): LunaTextBudgetViolation | null {
  if (categories.has("runs") &&
      summary.daily.runCount >= config.dailyRunLimit) {
    return {
      code: "LUNA_TEXT_DAILY_RUN_LIMIT_REACHED",
      used: summary.daily.runCount,
      limit: config.dailyRunLimit,
      period: "day",
      category: "runs",
    };
  }
  if (categories.has("runs") &&
      summary.monthly.runCount >= config.monthlyRunLimit) {
    return {
      code: "LUNA_TEXT_MONTHLY_RUN_LIMIT_REACHED",
      used: summary.monthly.runCount,
      limit: config.monthlyRunLimit,
      period: "month",
      category: "runs",
    };
  }
  if (categories.has("tokens") &&
      summary.daily.totalTokens >= config.dailyTokenLimit) {
    return {
      code: "LUNA_TEXT_DAILY_TOKEN_LIMIT_REACHED",
      used: summary.daily.totalTokens,
      limit: config.dailyTokenLimit,
      period: "day",
      category: "tokens",
    };
  }
  if (categories.has("tokens") &&
      summary.monthly.totalTokens >= config.monthlyTokenLimit) {
    return {
      code: "LUNA_TEXT_MONTHLY_TOKEN_LIMIT_REACHED",
      used: summary.monthly.totalTokens,
      limit: config.monthlyTokenLimit,
      period: "month",
      category: "tokens",
    };
  }
  return null;
}

export function recoverStaleLunaTextRuns(options: {
  now: Date;
  staleRunMs: number;
  database?: EricOSDatabase;
}): number {
  const database = options.database ?? getDatabase();
  const timestamp = options.now.getTime();
  const result = database.$client.prepare(`
    UPDATE luna_text_runs
    SET status = 'failed', error_code = ?, completed_at = ?, updated_at = ?
    WHERE status = 'running' AND updated_at <= ?
  `).run(
    lunaTextStaleRunErrorCode,
    timestamp,
    timestamp,
    timestamp - options.staleRunMs,
  );
  return Number(result.changes);
}

export function createLunaTextUsageLedger(options: {
  config: LunaTextConfig;
  database?: EricOSDatabase;
}): LunaTextUsageLedger {
  const database = options.database ?? getDatabase();
  const config = options.config;

  return {
    reserve(input) {
      database.$client.exec("BEGIN IMMEDIATE");
      try {
        recoverStaleLunaTextRuns({
          now: input.now,
          staleRunMs: config.staleRunMs,
          database,
        });
        const existing = database.$client.prepare(`
          SELECT id FROM luna_text_runs WHERE operation_id = ? LIMIT 1
        `).get(input.operationId) as { id: string } | undefined;
        if (existing) {
          database.$client.exec("COMMIT");
          return { state: "duplicate", runId: existing.id };
        }

        const summary = getLunaTextUsageSummary({
          now: input.now,
          timeZone: config.usageTimeZone,
          database,
        });
        const violation = evaluateLunaTextBudget(summary, config);
        if (violation) {
          database.$client.exec("ROLLBACK");
          return { state: "blocked", violation };
        }

        const runId = randomUUID();
        const timestamp = input.now.getTime();
        database.$client.prepare(`
          INSERT INTO luna_text_runs (
            id, operation_id, status, model, model_request_count,
            input_tokens, output_tokens, total_tokens,
            started_at, created_at, updated_at
          ) VALUES (?, ?, 'running', ?, 0, 0, 0, 0, ?, ?, ?)
        `).run(
          runId,
          input.operationId,
          input.model,
          timestamp,
          timestamp,
          timestamp,
        );
        database.$client.exec("COMMIT");
        return { state: "reserved", runId };
      } catch (error) {
        try {
          database.$client.exec("ROLLBACK");
        } catch {
          // Preserve the original fail-closed accounting error.
        }
        throw error;
      }
    },
    checkTokenBudget(now) {
      return evaluateLunaTextBudget(
        getLunaTextUsageSummary({
          now,
          timeZone: config.usageTimeZone,
          database,
        }),
        config,
        new Set(["tokens"]),
      );
    },
    recordUsage(input) {
      database.$client.prepare(`
        UPDATE luna_text_runs
        SET model_request_count = ?, input_tokens = ?, output_tokens = ?,
            total_tokens = ?, updated_at = ?
        WHERE id = ? AND status = 'running'
      `).run(
        input.modelRequestCount,
        input.inputTokens,
        input.outputTokens,
        input.totalTokens,
        input.now.getTime(),
        input.runId,
      );
    },
    complete(input) {
      database.$client.prepare(`
        UPDATE luna_text_runs
        SET status = 'succeeded', error_code = NULL,
            completed_at = ?, updated_at = ?
        WHERE id = ? AND status = 'running'
      `).run(input.now.getTime(), input.now.getTime(), input.runId);
    },
    fail(input) {
      database.$client.prepare(`
        UPDATE luna_text_runs
        SET status = 'failed', error_code = ?, model_request_count = ?,
            input_tokens = ?, output_tokens = ?, total_tokens = ?,
            completed_at = ?, updated_at = ?
        WHERE id = ? AND status = 'running'
      `).run(
        input.errorCode,
        input.modelRequestCount,
        input.inputTokens,
        input.outputTokens,
        input.totalTokens,
        input.now.getTime(),
        input.now.getTime(),
        input.runId,
      );
    },
  };
}
