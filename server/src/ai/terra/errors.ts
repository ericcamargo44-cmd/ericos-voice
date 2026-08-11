import type {
  AnalysisUsage,
} from "../../db/analysisRepository.js";

export const terraErrorCodes = [
  "TERRA_CONFIGURATION_ERROR",
  "TERRA_TIMEOUT",
  "TERRA_MODEL_ERROR",
  "TERRA_INVALID_OUTPUT",
  "TERRA_REFUSAL",
  "TERRA_CONTEXT_ERROR",
  "TERRA_REQUEST_INVALID",
  "TERRA_DUPLICATE_OPERATION",
  "TERRA_WEB_DISABLED",
  "TERRA_WEB_REQUIRED_NOT_USED",
  "TERRA_WEB_FAILED",
  "TERRA_DAILY_LIMIT_REACHED",
  "TERRA_MONTHLY_LIMIT_REACHED",
  "TERRA_WEB_DAILY_LIMIT_REACHED",
  "TERRA_WEB_MONTHLY_LIMIT_REACHED",
  "TERRA_DAILY_TOKEN_LIMIT_REACHED",
  "TERRA_MONTHLY_TOKEN_LIMIT_REACHED",
  "TERRA_WEB_DAILY_TOKEN_LIMIT_REACHED",
  "TERRA_WEB_MONTHLY_TOKEN_LIMIT_REACHED",
  "TERRA_STALE_RUN_RECOVERED",
] as const;

export type TerraErrorCode = typeof terraErrorCodes[number];

const publicMessages: Record<TerraErrorCode, string> = {
  TERRA_CONFIGURATION_ERROR:
    "Terra is not configured correctly.",
  TERRA_TIMEOUT:
    "Terra took too long to complete this analysis.",
  TERRA_MODEL_ERROR:
    "Terra could not complete the analysis.",
  TERRA_INVALID_OUTPUT:
    "Terra returned an invalid analysis result.",
  TERRA_REFUSAL:
    "Terra could not complete this request.",
  TERRA_CONTEXT_ERROR:
    "Terra could not prepare the requested local context.",
  TERRA_REQUEST_INVALID:
    "The deep-analysis request was invalid.",
  TERRA_DUPLICATE_OPERATION:
    "An analysis with this operation ID is already in progress.",
  TERRA_WEB_DISABLED:
    "Terra web research is disabled.",
  TERRA_WEB_REQUIRED_NOT_USED:
    "Terra could not complete the required web research.",
  TERRA_WEB_FAILED:
    "Terra web research failed or returned no verifiable sources.",
  TERRA_DAILY_LIMIT_REACHED:
    "Deep analysis is at its daily usage limit, so I didn't start a new Terra request.",
  TERRA_MONTHLY_LIMIT_REACHED:
    "Deep analysis is at its monthly usage limit, so I didn't start a new Terra request.",
  TERRA_WEB_DAILY_LIMIT_REACHED:
    "Web research is at its daily usage limit, so I didn't start a new Terra request.",
  TERRA_WEB_MONTHLY_LIMIT_REACHED:
    "Web research is at its monthly usage limit, so I didn't start a new Terra request.",
  TERRA_DAILY_TOKEN_LIMIT_REACHED:
    "Deep analysis reached its daily token circuit breaker, so I didn't start a new Terra request.",
  TERRA_MONTHLY_TOKEN_LIMIT_REACHED:
    "Deep analysis reached its monthly token circuit breaker, so I didn't start a new Terra request.",
  TERRA_WEB_DAILY_TOKEN_LIMIT_REACHED:
    "Web research reached its daily token circuit breaker, so I didn't start a new Terra request.",
  TERRA_WEB_MONTHLY_TOKEN_LIMIT_REACHED:
    "Web research reached its monthly token circuit breaker, so I didn't start a new Terra request.",
  TERRA_STALE_RUN_RECOVERED:
    "A previously interrupted Terra analysis was closed safely.",
};

export const terraUsageGuardErrorCodes = new Set<TerraErrorCode>([
  "TERRA_DAILY_LIMIT_REACHED",
  "TERRA_MONTHLY_LIMIT_REACHED",
  "TERRA_WEB_DAILY_LIMIT_REACHED",
  "TERRA_WEB_MONTHLY_LIMIT_REACHED",
  "TERRA_DAILY_TOKEN_LIMIT_REACHED",
  "TERRA_MONTHLY_TOKEN_LIMIT_REACHED",
  "TERRA_WEB_DAILY_TOKEN_LIMIT_REACHED",
  "TERRA_WEB_MONTHLY_TOKEN_LIMIT_REACHED",
]);

export function isTerraUsageGuardErrorCode(
  code: string,
): code is TerraErrorCode {
  return terraUsageGuardErrorCodes.has(code as TerraErrorCode);
}

export type TerraErrorOptions = {
  cause?: unknown;
  publicMessage?: string;
  shouldFailRun?: boolean;
  usage?: AnalysisUsage;
};

export class TerraError extends Error {
  readonly code: TerraErrorCode;
  readonly publicMessage: string;
  readonly shouldFailRun: boolean;
  readonly usage?: AnalysisUsage;

  constructor(
    code: TerraErrorCode,
    message: string,
    options: TerraErrorOptions = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "TerraError";
    this.code = code;
    this.publicMessage =
      options.publicMessage ?? publicMessages[code];
    this.shouldFailRun = options.shouldFailRun ?? true;
    this.usage = options.usage;
  }
}

export function normalizeTerraError(
  error: unknown,
  fallbackCode: TerraErrorCode = "TERRA_MODEL_ERROR",
) {
  if (error instanceof TerraError) {
    return error;
  }

  return new TerraError(
    fallbackCode,
    error instanceof Error
      ? error.message
      : "Terra failed with an unknown error.",
    { cause: error },
  );
}
