import { z } from "zod";

export const defaultLunaTextDailyRunLimit = 25;
export const defaultLunaTextMonthlyRunLimit = 300;
export const defaultLunaTextDailyTokenLimit = 250_000;
export const defaultLunaTextMonthlyTokenLimit = 2_000_000;
export const defaultLunaTextUsageTimeZone = "America/New_York";
export const defaultLunaTextStaleRunMs = 15 * 60_000;

const lunaTextConfigSchema = z.object({
  dailyRunLimit: z.number().int().min(1).max(1_000),
  monthlyRunLimit: z.number().int().min(1).max(10_000),
  dailyTokenLimit: z.number().int().min(1).max(10_000_000),
  monthlyTokenLimit: z.number().int().min(1).max(100_000_000),
  staleRunMs: z.number().int().min(60_000).max(86_400_000),
  usageTimeZone: z.string().trim().min(1).max(100).refine(
    (timeZone) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone }).format();
        return true;
      } catch {
        return false;
      }
    },
    "LUNA_TEXT_USAGE_TIME_ZONE must be a valid IANA time zone.",
  ),
}).superRefine((config, context) => {
  if (config.dailyRunLimit > config.monthlyRunLimit) {
    context.addIssue({
      code: "custom",
      path: ["dailyRunLimit"],
      message: "The daily Luna text run limit cannot exceed the monthly limit.",
    });
  }
  if (config.dailyTokenLimit > config.monthlyTokenLimit) {
    context.addIssue({
      code: "custom",
      path: ["dailyTokenLimit"],
      message: "The daily Luna text token limit cannot exceed the monthly limit.",
    });
  }
});

export type LunaTextConfig = z.infer<typeof lunaTextConfigSchema>;

function parseInteger(
  name: string,
  value: string | undefined,
  fallback: number,
) {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    throw new Error(`${name} must be an integer.`);
  }
  return parsed;
}

export function loadLunaTextConfig(
  environment: NodeJS.ProcessEnv = process.env,
): LunaTextConfig {
  try {
    return lunaTextConfigSchema.parse({
      dailyRunLimit: parseInteger(
        "LUNA_TEXT_DAILY_RUN_LIMIT",
        environment.LUNA_TEXT_DAILY_RUN_LIMIT,
        defaultLunaTextDailyRunLimit,
      ),
      monthlyRunLimit: parseInteger(
        "LUNA_TEXT_MONTHLY_RUN_LIMIT",
        environment.LUNA_TEXT_MONTHLY_RUN_LIMIT,
        defaultLunaTextMonthlyRunLimit,
      ),
      dailyTokenLimit: parseInteger(
        "LUNA_TEXT_DAILY_TOKEN_LIMIT",
        environment.LUNA_TEXT_DAILY_TOKEN_LIMIT,
        defaultLunaTextDailyTokenLimit,
      ),
      monthlyTokenLimit: parseInteger(
        "LUNA_TEXT_MONTHLY_TOKEN_LIMIT",
        environment.LUNA_TEXT_MONTHLY_TOKEN_LIMIT,
        defaultLunaTextMonthlyTokenLimit,
      ),
      staleRunMs: parseInteger(
        "LUNA_TEXT_STALE_RUN_MS",
        environment.LUNA_TEXT_STALE_RUN_MS,
        defaultLunaTextStaleRunMs,
      ),
      usageTimeZone:
        environment.LUNA_TEXT_USAGE_TIME_ZONE ??
        defaultLunaTextUsageTimeZone,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error.";
    throw new LunaTextConfigurationError(
      `Invalid Luna text usage configuration: ${message}`,
    );
  }
}

export class LunaTextConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LunaTextConfigurationError";
  }
}
