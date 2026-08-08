import { z } from "zod";

import {
  confidenceSchema,
  recommendationSchema,
} from "../../analysis/contracts.js";

export const terraModelOutputSchema = z.object({
  title: z.string().trim().min(1).max(1_000),
  spokenSummary: z.string()
    .trim()
    .min(1)
    .max(4_000)
    .refine(
      (summary) => !/https?:\/\/|www\./i.test(summary),
      "The spoken summary must not contain URLs.",
    ),
  answerMarkdown: z.string().trim().min(1).max(200_000),
  keyFindings: z.array(
    z.string().trim().min(1).max(4_000),
  ).max(100),
  recommendations: z.array(recommendationSchema).max(50),
  assumptions: z.array(
    z.string().trim().min(1).max(4_000),
  ).max(100),
  confidence: confidenceSchema,
}).strict();

export type TerraModelOutput = z.infer<
  typeof terraModelOutputSchema
>;
