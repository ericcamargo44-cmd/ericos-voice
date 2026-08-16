import type {
  AssembledContext,
  ContextAnalysisRequest,
} from "../analysis/context/types.js";
import {
  TerraError,
  type TerraAdapterProfile,
} from "../ai/terra/index.js";
import {
  buildFitnessCoachInstructions,
} from "./fitnessCoachInstructions.js";
import {
  fitnessCoachContextBundleSchema,
  fitnessCoachModelOutputSchema,
  type FitnessCoachModelOutput,
} from "./fitnessCoachContracts.js";

function getFitnessBundle(context: AssembledContext) {
  const section = context.sections.find(
    (candidate) => candidate.provider === "fitness_coach",
  );
  const parsed = fitnessCoachContextBundleSchema.safeParse(
    section?.data[0],
  );

  if (!parsed.success) {
    throw new TerraError(
      "TERRA_CONTEXT_ERROR",
      "The Fitness Coach context bundle was unavailable or invalid.",
      { cause: parsed.error },
    );
  }

  return parsed.data;
}

export function serializeFitnessCoachRequest(
  request: ContextAnalysisRequest,
  context: AssembledContext,
) {
  const bundle = getFitnessBundle(context);

  return [
    "FITNESS COACH REQUEST",
    JSON.stringify({
      mode: bundle.mode,
      userQuestion: request.request,
    }),
    "",
    "AUTHORITATIVE LOCAL FITNESS CONTEXT",
    JSON.stringify(bundle),
    "",
    "EVIDENCE MANIFEST",
    JSON.stringify(context.manifest.map(({ provider, label }) => ({
      provider,
      label,
    }))),
  ].join("\n");
}

function markdownList(items: string[]) {
  return items.length > 0
    ? items.map((item) => `- ${item}`).join("\n")
    : "- None recorded.";
}

function mapFitnessCoachOutput(
  rawOutput: unknown,
  context: AssembledContext,
) {
  const output = fitnessCoachModelOutputSchema.parse(rawOutput);
  const bundle = getFitnessBundle(context);

  if (output.mode !== bundle.mode) {
    throw new TerraError(
      "TERRA_INVALID_OUTPUT",
      "The Fitness Coach response mode did not match the requested mode.",
    );
  }

  const findings = output.findings.map((finding) => {
    const evidence = finding.evidenceLabels.length > 0
      ? ` Evidence: ${finding.evidenceLabels.join("; ")}.`
      : "";

    return `${finding.finding}${evidence} Confidence: ${finding.confidence}.`;
  });
  const recommendations = output.recommendations.map(
    (recommendation) => ({
      action: `[${recommendation.priority.toUpperCase()}] ${recommendation.recommendation}`,
      rationale: `${recommendation.rationale} Explicit user action is required before any change.`,
    }),
  );
  const answerMarkdown = [
    `## ${output.headline}`,
    "",
    output.summary,
    "",
    "### Findings",
    markdownList(findings),
    "",
    "### Recommendations",
    markdownList(output.recommendations.map((recommendation) =>
      `**${recommendation.priority.toUpperCase()}** — ${recommendation.recommendation}: ${recommendation.rationale} (Requires explicit user action.)`)),
    "",
    "### Cautions",
    markdownList(output.cautions),
    "",
    "### Unknowns",
    markdownList(output.unknowns),
  ].join("\n");

  return {
    title: `Fitness Coach · ${output.mode} · ${output.headline}`,
    spokenSummary: output.summary,
    answerMarkdown,
    keyFindings: findings,
    recommendations,
    assumptions: output.unknowns,
    confidence: output.confidence,
  };
}

export const fitnessCoachTerraProfile: TerraAdapterProfile = {
  outputSchema: fitnessCoachModelOutputSchema,
  outputFormatName: "fitness_coach_analysis",
  buildInstructions: buildFitnessCoachInstructions,
  serializeRequest: serializeFitnessCoachRequest,
  mapOutput: (output, input) =>
    mapFitnessCoachOutput(output, input.context),
};
