import type {
  AnalysisRequest,
} from "../analysis/contracts.js";

export type AnalysisWebPolicyViolation = {
  code: "TERRA_WEB_POLICY_REJECTED";
  message: string;
};

const explicitCurrentResearchPattern =
  /\b(current|currently|latest|today|tomorrow|now|recent news|up[ -]?to[ -]?date|what(?:'s| is) happening|search(?: the)? web|web search|run (?:a )?search|look up|online|live information|current version|current release|current price|current products?|research current|research the current|research again|retry (?:the )?research)\b/i;

const localPersonalDomains = new Set([
  "workouts",
  "projects",
  "daily_context",
]);

export function validateAnalysisWebPolicy(
  request: AnalysisRequest,
): AnalysisWebPolicyViolation | null {
  if (request.webMode === "off") {
    return null;
  }

  const hasExplicitCurrentResearchIntent =
    explicitCurrentResearchPattern.test(request.request);
  const usesOnlyLocalPersonalDomains =
    request.domains.every((domain) =>
      localPersonalDomains.has(domain));

  if (request.webMode === "required" &&
      !hasExplicitCurrentResearchIntent) {
    return {
      code: "TERRA_WEB_POLICY_REJECTED",
      message:
        "Required web research needs explicit current or web-research intent.",
    };
  }

  if (request.webMode === "auto" &&
      usesOnlyLocalPersonalDomains &&
      !hasExplicitCurrentResearchIntent) {
    return {
      code: "TERRA_WEB_POLICY_REJECTED",
      message:
        "Local personal analysis must use webMode=off unless current external research is explicit.",
    };
  }

  return null;
}
