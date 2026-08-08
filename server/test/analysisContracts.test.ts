import assert from "node:assert/strict";
import test from "node:test";

import {
  analysisRequestSchema,
  analysisStatusSchema,
  analysisTypeSchema,
  completedAnalysisResultSchema,
  confidenceSchema,
  webModeSchema,
} from "../src/analysis/contracts.js";

test("analysis contracts preserve approved semantic values", () => {
  assert.deepEqual(analysisTypeSchema.options, [
    "analysis",
    "plan",
    "comparison",
    "recommendation",
    "research",
  ]);
  assert.deepEqual(webModeSchema.options, [
    "off",
    "auto",
    "required",
  ]);
  assert.deepEqual(confidenceSchema.options, [
    "low",
    "medium",
    "high",
  ]);
  assert.deepEqual(analysisStatusSchema.options, [
    "pending",
    "running",
    "succeeded",
    "failed",
  ]);
});

test("analysis requests require unique approved domains and an operation ID", () => {
  assert.equal(
    analysisRequestSchema.safeParse({
      request: "Compare the deterministic fixtures.",
      analysisType: "comparison",
      domains: ["workouts", "projects"],
      webMode: "off",
      operationId: "fixture-analysis-operation-001",
    }).success,
    true,
  );
  assert.equal(
    analysisRequestSchema.safeParse({
      request: "Duplicate domains are invalid.",
      analysisType: "analysis",
      domains: ["projects", "projects"],
      webMode: "off",
      operationId: "fixture-analysis-operation-002",
    }).success,
    false,
  );
  assert.equal(
    analysisRequestSchema.safeParse({
      request: "An operation ID is required.",
      analysisType: "analysis",
      domains: ["general"],
      webMode: "off",
    }).success,
    false,
  );
});

test("completed analysis results validate structured output", () => {
  assert.equal(
    completedAnalysisResultSchema.safeParse({
      id: "fixture-analysis-001",
      title: "Fixture result",
      spokenSummary: "The deterministic fixture completed.",
      answerMarkdown: "# Fixture\n\nNo private data was used.",
      keyFindings: ["The fixture is deterministic."],
      recommendations: [
        {
          action: "Keep the test isolated.",
          rationale: "Isolation protects private data.",
        },
      ],
      assumptions: ["Only test records were available."],
      confidence: "high",
      usedWeb: false,
      contextManifest: [
        {
          provider: "projects",
          recordId: "fixture-project-001",
          label: "Deterministic fixture project",
        },
      ],
      sources: [],
      createdAt: "2026-08-07T12:00:00.000Z",
    }).success,
    true,
  );
});
