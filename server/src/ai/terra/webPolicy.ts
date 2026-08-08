import type { WebMode } from "../../analysis/contracts.js";
import type { TerraConfig } from "./config.js";
import { TerraError } from "./errors.js";

export type TerraWebPolicy = {
  exposeWebSearch: boolean;
  requireWebSearch: boolean;
  maxWebToolCalls: number;
};

export function resolveTerraWebPolicy(
  webMode: WebMode,
  config: TerraConfig,
): TerraWebPolicy {
  if (webMode === "off") {
    return {
      exposeWebSearch: false,
      requireWebSearch: false,
      maxWebToolCalls: 0,
    };
  }

  if (!config.webEnabled) {
    throw new TerraError(
      "TERRA_WEB_DISABLED",
      `Terra webMode=${webMode} was requested while TERRA_WEB_ENABLED is false.`,
    );
  }

  return {
    exposeWebSearch: true,
    requireWebSearch: webMode === "required",
    maxWebToolCalls: config.maxWebToolCalls,
  };
}
