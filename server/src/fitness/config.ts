import { z } from "zod";

import type { WeightUnit } from "./contracts.js";

const fitnessConfigurationSchema = z.object({
  FITNESS_DEFAULT_WEIGHT_UNIT: z.enum(["lb", "kg"])
    .default("lb"),
}).passthrough();

export type FitnessConfiguration = {
  defaultWeightUnit: WeightUnit;
};

export function getFitnessConfiguration(
  environment: NodeJS.ProcessEnv = process.env,
): FitnessConfiguration {
  const parsed = fitnessConfigurationSchema.parse(environment);

  return {
    defaultWeightUnit: parsed.FITNESS_DEFAULT_WEIGHT_UNIT,
  };
}
