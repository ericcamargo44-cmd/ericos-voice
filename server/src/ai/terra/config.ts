import { z } from "zod";

import { TerraError } from "./errors.js";

export const terraReasoningEffortSchema = z.enum([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export type TerraReasoningEffort = z.infer<
  typeof terraReasoningEffortSchema
>;

export const defaultTerraReasoningEffort = "high" as const;
export const defaultTerraTimeoutMs = 120_000;
export const defaultTerraMaxOutputTokens = 8_000;
export const defaultTerraWebEnabled = false;
export const defaultTerraMaxWebToolCalls = 4;
export const defaultTerraDailyRunLimit = 20;
export const defaultTerraMonthlyRunLimit = 200;
export const defaultTerraDailyWebRunLimit = 5;
export const defaultTerraMonthlyWebRunLimit = 40;
export const defaultTerraDailyTokenLimit = 250_000;
export const defaultTerraMonthlyTokenLimit = 2_000_000;
export const defaultTerraDailyWebTokenLimit = 150_000;
export const defaultTerraMonthlyWebTokenLimit = 1_000_000;
export const defaultTerraMaxPersistedSources = 20;
export const defaultTerraStaleRunMs = 240_000;
export const defaultTerraUsageTimeZone = "America/New_York";

const terraConfigSchema = z.object({
  model: z.string().trim().min(
    1,
    "TERRA_MODEL is required when Terra is invoked.",
  ),
  reasoningEffort: terraReasoningEffortSchema,
  timeoutMs: z.number().int().min(1_000).max(120_000),
  maxOutputTokens: z.number().int().min(256).max(8_000),
  webEnabled: z.boolean(),
  maxWebToolCalls: z.number().int().min(1).max(4),
  dailyRunLimit: z.number().int().min(1).max(1_000),
  monthlyRunLimit: z.number().int().min(1).max(10_000),
  dailyWebRunLimit: z.number().int().min(1).max(1_000),
  monthlyWebRunLimit: z.number().int().min(1).max(10_000),
  dailyTokenLimit: z.number().int().min(1).max(10_000_000),
  monthlyTokenLimit: z.number().int().min(1).max(100_000_000),
  dailyWebTokenLimit: z.number().int().min(1).max(10_000_000),
  monthlyWebTokenLimit: z.number().int().min(1).max(100_000_000),
  maxPersistedSources: z.number().int().min(1).max(100),
  staleRunMs: z.number().int().min(1_000).max(86_400_000),
  usageTimeZone: z.string().trim().min(1).max(100).refine(
    (timeZone) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone }).format();
        return true;
      } catch {
        return false;
      }
    },
    "TERRA_USAGE_TIME_ZONE must be a valid IANA time zone.",
  ),
}).superRefine((config, context) => {
  if (config.dailyWebRunLimit > config.dailyRunLimit) {
    context.addIssue({
      code: "custom",
      path: ["dailyWebRunLimit"],
      message: "The daily web run limit cannot exceed the total daily run limit.",
    });
  }

  if (config.monthlyWebRunLimit > config.monthlyRunLimit) {
    context.addIssue({
      code: "custom",
      path: ["monthlyWebRunLimit"],
      message: "The monthly web run limit cannot exceed the total monthly run limit.",
    });
  }

  if (config.dailyWebTokenLimit > config.dailyTokenLimit) {
    context.addIssue({
      code: "custom",
      path: ["dailyWebTokenLimit"],
      message: "The daily web token limit cannot exceed the total daily token limit.",
    });
  }

  if (config.monthlyWebTokenLimit > config.monthlyTokenLimit) {
    context.addIssue({
      code: "custom",
      path: ["monthlyWebTokenLimit"],
      message: "The monthly web token limit cannot exceed the total monthly token limit.",
    });
  }

  if (config.staleRunMs <= config.timeoutMs) {
    context.addIssue({
      code: "custom",
      path: ["staleRunMs"],
      message: "The stale-run threshold must exceed the Terra timeout.",
    });
  }
});

export type TerraConfig = z.infer<typeof terraConfigSchema>;

function parseInteger(
  name: string,
  value: string | undefined,
  fallback: number,
) {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }

  const parsed = Number(value);

  if (!Number.isInteger(parsed)) {
    throw new TerraError(
      "TERRA_CONFIGURATION_ERROR",
      `${name} must be an integer.`,
      { shouldFailRun: false },
    );
  }

  return parsed;
}

function parseBoolean(
  name: string,
  value: string | undefined,
  fallback: boolean,
) {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }

  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  throw new TerraError(
    "TERRA_CONFIGURATION_ERROR",
    `${name} must be true or false.`,
    { shouldFailRun: false },
  );
}

export function loadTerraConfig(
  environment: NodeJS.ProcessEnv = process.env,
): TerraConfig {
  try {
    return terraConfigSchema.parse({
      model: environment.TERRA_MODEL,
      reasoningEffort:
        environment.TERRA_REASONING_EFFORT ??
        defaultTerraReasoningEffort,
      timeoutMs: parseInteger(
        "TERRA_TIMEOUT_MS",
        environment.TERRA_TIMEOUT_MS,
        defaultTerraTimeoutMs,
      ),
      maxOutputTokens: parseInteger(
        "TERRA_MAX_OUTPUT_TOKENS",
        environment.TERRA_MAX_OUTPUT_TOKENS,
        defaultTerraMaxOutputTokens,
      ),
      webEnabled: parseBoolean(
        "TERRA_WEB_ENABLED",
        environment.TERRA_WEB_ENABLED,
        defaultTerraWebEnabled,
      ),
      maxWebToolCalls: parseInteger(
        "TERRA_MAX_WEB_TOOL_CALLS",
        environment.TERRA_MAX_WEB_TOOL_CALLS,
        defaultTerraMaxWebToolCalls,
      ),
      dailyRunLimit: parseInteger(
        "TERRA_DAILY_RUN_LIMIT",
        environment.TERRA_DAILY_RUN_LIMIT,
        defaultTerraDailyRunLimit,
      ),
      monthlyRunLimit: parseInteger(
        "TERRA_MONTHLY_RUN_LIMIT",
        environment.TERRA_MONTHLY_RUN_LIMIT,
        defaultTerraMonthlyRunLimit,
      ),
      dailyWebRunLimit: parseInteger(
        "TERRA_DAILY_WEB_RUN_LIMIT",
        environment.TERRA_DAILY_WEB_RUN_LIMIT,
        defaultTerraDailyWebRunLimit,
      ),
      monthlyWebRunLimit: parseInteger(
        "TERRA_MONTHLY_WEB_RUN_LIMIT",
        environment.TERRA_MONTHLY_WEB_RUN_LIMIT,
        defaultTerraMonthlyWebRunLimit,
      ),
      dailyTokenLimit: parseInteger(
        "TERRA_DAILY_TOKEN_LIMIT",
        environment.TERRA_DAILY_TOKEN_LIMIT,
        defaultTerraDailyTokenLimit,
      ),
      monthlyTokenLimit: parseInteger(
        "TERRA_MONTHLY_TOKEN_LIMIT",
        environment.TERRA_MONTHLY_TOKEN_LIMIT,
        defaultTerraMonthlyTokenLimit,
      ),
      dailyWebTokenLimit: parseInteger(
        "TERRA_DAILY_WEB_TOKEN_LIMIT",
        environment.TERRA_DAILY_WEB_TOKEN_LIMIT,
        defaultTerraDailyWebTokenLimit,
      ),
      monthlyWebTokenLimit: parseInteger(
        "TERRA_MONTHLY_WEB_TOKEN_LIMIT",
        environment.TERRA_MONTHLY_WEB_TOKEN_LIMIT,
        defaultTerraMonthlyWebTokenLimit,
      ),
      maxPersistedSources: parseInteger(
        "TERRA_MAX_PERSISTED_SOURCES",
        environment.TERRA_MAX_PERSISTED_SOURCES,
        defaultTerraMaxPersistedSources,
      ),
      staleRunMs: parseInteger(
        "TERRA_STALE_RUN_MS",
        environment.TERRA_STALE_RUN_MS,
        defaultTerraStaleRunMs,
      ),
      usageTimeZone:
        environment.TERRA_USAGE_TIME_ZONE ??
        defaultTerraUsageTimeZone,
    });
  } catch (error) {
    if (error instanceof TerraError) {
      throw error;
    }

    throw new TerraError(
      "TERRA_CONFIGURATION_ERROR",
      error instanceof Error
        ? `Invalid Terra configuration: ${error.message}`
        : "Invalid Terra configuration.",
      {
        cause: error,
        shouldFailRun: false,
      },
    );
  }
}
