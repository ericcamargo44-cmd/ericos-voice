import type { WebMode } from "../../analysis/contracts.js";
import type { TerraUsageSummary } from "../../db/analysisRepository.js";
import type { TerraConfig } from "./config.js";
import type { TerraErrorCode } from "./errors.js";

export type TerraUsageGuardViolation = {
  code: TerraErrorCode;
  used: number;
  limit: number;
  period: "day" | "month";
  category: "runs" | "web_runs" | "tokens" | "web_tokens";
};

function violation(
  code: TerraErrorCode,
  used: number,
  limit: number,
  period: TerraUsageGuardViolation["period"],
  category: TerraUsageGuardViolation["category"],
): TerraUsageGuardViolation {
  return { code, used, limit, period, category };
}

export function evaluateTerraUsageGuard(
  summary: TerraUsageSummary,
  config: TerraConfig,
  webMode: WebMode,
) {
  if (summary.daily.runCount >= config.dailyRunLimit) {
    return violation(
      "TERRA_DAILY_LIMIT_REACHED",
      summary.daily.runCount,
      config.dailyRunLimit,
      "day",
      "runs",
    );
  }

  if (summary.monthly.runCount >= config.monthlyRunLimit) {
    return violation(
      "TERRA_MONTHLY_LIMIT_REACHED",
      summary.monthly.runCount,
      config.monthlyRunLimit,
      "month",
      "runs",
    );
  }

  if (webMode !== "off" &&
      summary.daily.webRunCount >= config.dailyWebRunLimit) {
    return violation(
      "TERRA_WEB_DAILY_LIMIT_REACHED",
      summary.daily.webRunCount,
      config.dailyWebRunLimit,
      "day",
      "web_runs",
    );
  }

  if (webMode !== "off" &&
      summary.monthly.webRunCount >= config.monthlyWebRunLimit) {
    return violation(
      "TERRA_WEB_MONTHLY_LIMIT_REACHED",
      summary.monthly.webRunCount,
      config.monthlyWebRunLimit,
      "month",
      "web_runs",
    );
  }

  if (summary.daily.totalTokens >= config.dailyTokenLimit) {
    return violation(
      "TERRA_DAILY_TOKEN_LIMIT_REACHED",
      summary.daily.totalTokens,
      config.dailyTokenLimit,
      "day",
      "tokens",
    );
  }

  if (summary.monthly.totalTokens >= config.monthlyTokenLimit) {
    return violation(
      "TERRA_MONTHLY_TOKEN_LIMIT_REACHED",
      summary.monthly.totalTokens,
      config.monthlyTokenLimit,
      "month",
      "tokens",
    );
  }

  if (webMode !== "off" &&
      summary.daily.webTotalTokens >= config.dailyWebTokenLimit) {
    return violation(
      "TERRA_WEB_DAILY_TOKEN_LIMIT_REACHED",
      summary.daily.webTotalTokens,
      config.dailyWebTokenLimit,
      "day",
      "web_tokens",
    );
  }

  if (webMode !== "off" &&
      summary.monthly.webTotalTokens >= config.monthlyWebTokenLimit) {
    return violation(
      "TERRA_WEB_MONTHLY_TOKEN_LIMIT_REACHED",
      summary.monthly.webTotalTokens,
      config.monthlyWebTokenLimit,
      "month",
      "web_tokens",
    );
  }

  return null;
}
