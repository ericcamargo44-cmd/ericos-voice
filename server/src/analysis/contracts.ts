import { z } from "zod";

export const analysisTypeSchema = z.enum([
  "analysis",
  "plan",
  "comparison",
  "recommendation",
  "research",
]);

export const analysisDomainSchema = z.enum([
  "workouts",
  "projects",
  "daily_context",
  "general",
]);

export const requestedDomainsSchema = z
  .array(analysisDomainSchema)
  .min(1)
  .max(4)
  .refine(
    (domains) => new Set(domains).size === domains.length,
    "Requested domains must be unique.",
  );

export const webModeSchema = z.enum([
  "off",
  "auto",
  "required",
]);

export const analysisStatusSchema = z.enum([
  "pending",
  "running",
  "succeeded",
  "failed",
]);

export const confidenceSchema = z.enum([
  "low",
  "medium",
  "high",
]);

export const recommendationSchema = z.object({
  action: z.string().trim().min(1).max(2_000),
  rationale: z.string().trim().min(1).max(4_000),
});

export const contextManifestEntrySchema = z.object({
  provider: z.string().trim().min(1).max(100),
  recordId: z.string().trim().min(1).max(200).optional(),
  label: z.string().trim().min(1).max(500),
});

export const analysisSourceSchema = z.object({
  title: z.string().trim().min(1).max(1_000),
  url: z.string().trim().url().max(2_048),
  domain: z.string().trim().min(1).max(255).optional(),
});

export const analysisRequestSchema = z.object({
  request: z.string().trim().min(1).max(8_000),
  analysisType: analysisTypeSchema,
  domains: requestedDomainsSchema,
  webMode: webModeSchema,
  operationId: z.string()
    .trim()
    .min(1)
    .max(128)
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._:-]*$/,
      "Operation IDs may contain only letters, numbers, periods, underscores, colons, and hyphens.",
    ),
}).strict();

export const completedAnalysisResultSchema = z.object({
  id: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(1_000),
  spokenSummary: z.string().trim().min(1).max(4_000),
  answerMarkdown: z.string().trim().min(1).max(200_000),
  keyFindings: z.array(
    z.string().trim().min(1).max(4_000),
  ).max(100),
  recommendations: z.array(recommendationSchema).max(50),
  assumptions: z.array(
    z.string().trim().min(1).max(4_000),
  ).max(100),
  confidence: confidenceSchema,
  usedWeb: z.boolean(),
  contextManifest: z.array(contextManifestEntrySchema).max(200),
  sources: z.array(analysisSourceSchema).max(100),
  createdAt: z.string().datetime({ offset: true }),
});

export const persistedAnalysisRunSchema = z.object({
  id: z.string(),
  operationId: z.string(),
  request: z.string(),
  analysisType: analysisTypeSchema,
  domains: requestedDomainsSchema,
  webMode: webModeSchema,
  status: analysisStatusSchema,
  title: z.string().nullable(),
  model: z.string().nullable(),
  reasoningEffort: z.string().nullable(),
  spokenSummary: z.string().nullable(),
  answerMarkdown: z.string().nullable(),
  keyFindings: z.array(z.string()).nullable(),
  recommendations: z.array(recommendationSchema).nullable(),
  assumptions: z.array(z.string()).nullable(),
  confidence: confidenceSchema.nullable(),
  usedWeb: z.boolean(),
  contextManifest: z.array(contextManifestEntrySchema).nullable(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  totalTokens: z.number().int().nonnegative().nullable(),
  reasoningTokens: z.number().int().nonnegative().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  startedAt: z.date(),
  completedAt: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
  sources: z.array(analysisSourceSchema),
});

export type AnalysisType = z.infer<typeof analysisTypeSchema>;
export type AnalysisDomain = z.infer<typeof analysisDomainSchema>;
export type RequestedDomains = z.infer<typeof requestedDomainsSchema>;
export type WebMode = z.infer<typeof webModeSchema>;
export type AnalysisStatus = z.infer<typeof analysisStatusSchema>;
export type Confidence = z.infer<typeof confidenceSchema>;
export type Recommendation = z.infer<typeof recommendationSchema>;
export type ContextManifestEntry = z.infer<
  typeof contextManifestEntrySchema
>;
export type AnalysisSource = z.infer<typeof analysisSourceSchema>;
export type AnalysisRequest = z.infer<typeof analysisRequestSchema>;
export type CompletedAnalysisResult = z.infer<
  typeof completedAnalysisResultSchema
>;
export type PersistedAnalysisRun = z.infer<
  typeof persistedAnalysisRunSchema
>;
