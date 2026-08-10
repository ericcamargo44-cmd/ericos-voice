import { z } from "zod";

import type {
  AnalysisToolInput,
} from "../types/analysis";

export const analysisToolParametersSchema = z.object({
  request: z.string().trim().min(1).max(20_000),
  analysisType: z.enum([
    "analysis",
    "plan",
    "comparison",
    "recommendation",
    "research",
  ]),
  domains: z.array(z.enum([
    "workouts",
    "projects",
    "daily_context",
    "general",
  ])).min(1).max(4).refine(
    (domains) => new Set(domains).size === domains.length,
    "Analysis domains must be unique.",
  ),
  webMode: z.enum([
    "off",
    "auto",
    "required",
  ]).default("off"),
}).strict();

function normalizeRequestText(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function getAnalysisFingerprint(input: AnalysisToolInput) {
  return JSON.stringify({
    request: normalizeRequestText(input.request),
    analysisType: input.analysisType,
    domains: [...input.domains].sort(),
    webMode: input.webMode,
  });
}

export class AnalysisOperationIdStore {
  private readonly ids = new Map<string, string>();
  private readonly createId: () => string;

  constructor(createId: () => string) {
    this.createId = createId;
  }

  getOrCreate(
    logicalRequestId: string,
    input: AnalysisToolInput,
  ) {
    const key = `${logicalRequestId}:${getAnalysisFingerprint(input)}`;
    const existing = this.ids.get(key);

    if (existing) {
      return existing;
    }

    const operationId = this.createId();
    this.ids.set(key, operationId);

    if (this.ids.size > 100) {
      const oldestKey = this.ids.keys().next().value;

      if (typeof oldestKey === "string") {
        this.ids.delete(oldestKey);
      }
    }

    return operationId;
  }

  clear() {
    this.ids.clear();
  }
}

export class AnalysisActivityGate {
  private activeAnalysisCount = 0;

  get isInFlight() {
    return this.activeAnalysisCount > 0;
  }

  begin(clearIdleTimer: () => void) {
    this.activeAnalysisCount += 1;

    if (this.activeAnalysisCount === 1) {
      clearIdleTimer();
    }
  }

  finish(resumeIdleTimer: () => void) {
    if (this.activeAnalysisCount === 0) {
      return;
    }

    this.activeAnalysisCount -= 1;

    if (this.activeAnalysisCount === 0) {
      resumeIdleTimer();
    }
  }

  scheduleIdleTimer(schedule: () => void) {
    if (!this.isInFlight) {
      schedule();
    }
  }
}

export function hasSufficientAnalysisWindow(
  hardDeadlineMs: number | null,
  nowMs: number,
  terraTimeoutMs: number,
  safetyMarginMs = 5_000,
) {
  if (hardDeadlineMs === null) {
    return false;
  }

  return hardDeadlineMs - nowMs >=
    terraTimeoutMs + safetyMarginMs;
}
