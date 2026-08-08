export const terraErrorCodes = [
  "TERRA_CONFIGURATION_ERROR",
  "TERRA_TIMEOUT",
  "TERRA_MODEL_ERROR",
  "TERRA_INVALID_OUTPUT",
  "TERRA_REFUSAL",
  "TERRA_CONTEXT_ERROR",
  "TERRA_DUPLICATE_OPERATION",
  "TERRA_WEB_DISABLED",
  "TERRA_WEB_REQUIRED_NOT_USED",
  "TERRA_WEB_FAILED",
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
  TERRA_DUPLICATE_OPERATION:
    "An analysis with this operation ID is already in progress.",
  TERRA_WEB_DISABLED:
    "Terra web research is disabled.",
  TERRA_WEB_REQUIRED_NOT_USED:
    "Terra could not complete the required web research.",
  TERRA_WEB_FAILED:
    "Terra web research failed or returned no verifiable sources.",
};

export type TerraErrorOptions = {
  cause?: unknown;
  publicMessage?: string;
  shouldFailRun?: boolean;
};

export class TerraError extends Error {
  readonly code: TerraErrorCode;
  readonly publicMessage: string;
  readonly shouldFailRun: boolean;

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
