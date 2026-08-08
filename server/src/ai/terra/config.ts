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

const terraConfigSchema = z.object({
  model: z.string().trim().min(
    1,
    "TERRA_MODEL is required when Terra is invoked.",
  ),
  reasoningEffort: terraReasoningEffortSchema,
  timeoutMs: z.number().int().min(1_000).max(150_000),
  maxOutputTokens: z.number().int().min(256).max(128_000),
  webEnabled: z.boolean(),
  maxWebToolCalls: z.number().int().min(1).max(10),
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
