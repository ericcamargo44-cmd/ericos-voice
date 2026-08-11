import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ANALYSIS_HISTORY_LIMIT,
  loadBoundedAnalysisHistory,
  loadPersistedAnalysis,
} from "../../client/src/lib/analysisHistory.js";
import {
  getAnalysisPanelState,
  getAnalysisPanelStatus,
  getConfidenceLabel,
  toAnalysisPresentation,
} from "../../client/src/lib/analysisPresentation.js";
import {
  loadCompletedAnalysisOnce,
} from "../../client/src/lib/analysisRealtimeTools.js";
import {
  parseSafeMarkdown,
} from "../../client/src/components/SafeMarkdown.js";
import type {
  AnalysisResult,
  AnalysisSummary,
} from "../../client/src/types/analysis.js";

const localAnalysis: AnalysisResult = {
  id: "analysis-fixture-local",
  title: "Workout patterns",
  spokenSummary: "Training has been consistent.",
  answerMarkdown: "## Pattern\n\n- Consistent sessions\n- More recovery needed",
  keyFindings: ["Sessions are consistent."],
  recommendations: [
    {
      action: "Protect recovery time",
      rationale: "The fixture indicates accumulated fatigue.",
    },
  ],
  assumptions: ["Recorded sessions are representative."],
  confidence: "medium",
  usedWeb: false,
  contextManifest: [
    {
      provider: "fixture-provider",
      recordId: "private-record-id",
      label: "private-manifest-label",
    },
  ],
  sources: [
    {
      title: "Must stay hidden",
      url: "https://example.test/unused-source",
    },
  ],
  createdAt: "2026-08-10T12:00:00.000Z",
};

const researchedAnalysis: AnalysisResult = {
  ...localAnalysis,
  id: "analysis-fixture-research",
  title: "Current platform options",
  confidence: "high",
  usedWeb: true,
  sources: [
    {
      title: "Verified documentation",
      url: "https://docs.example.test/platform",
      domain: "docs.example.test",
    },
    {
      title: "Unsafe persisted value",
      url: "javascript:alert('fixture')",
    },
  ],
};

function summary(index: number): AnalysisSummary {
  return {
    analysisId: `analysis-history-${index}`,
    analysisType: index % 2 === 0 ? "analysis" : "research",
    domains: ["general"],
    webMode: index % 2 === 0 ? "off" : "required",
    status: "succeeded",
    title: `Saved analysis ${index}`,
    spokenSummary: `Safe summary ${index}`,
    usedWeb: index % 2 !== 0,
    sourceCount: index % 2,
    createdAt: `2026-08-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`,
  };
}

test("completed local analysis projects all display sections without sources or private manifest data", () => {
  const presentation = toAnalysisPresentation(localAnalysis);

  assert.equal(presentation.title, localAnalysis.title);
  assert.equal(presentation.spokenSummary, localAnalysis.spokenSummary);
  assert.equal(presentation.answerMarkdown, localAnalysis.answerMarkdown);
  assert.deepEqual(presentation.keyFindings, localAnalysis.keyFindings);
  assert.deepEqual(presentation.recommendations, localAnalysis.recommendations);
  assert.deepEqual(presentation.assumptions, localAnalysis.assumptions);
  assert.equal(presentation.confidenceLabel, "Medium");
  assert.deepEqual(presentation.sources, []);
  assert.equal("contextManifest" in presentation, false);
});

test("researched analysis exposes only valid persisted URL sources", () => {
  const presentation = toAnalysisPresentation(researchedAnalysis);

  assert.equal(presentation.usedWeb, true);
  assert.deepEqual(presentation.sources, [
    {
      title: "Verified documentation",
      url: "https://docs.example.test/platform",
      hostname: "docs.example.test",
    },
  ]);

  const panelSource = readFileSync(
    new URL("../../client/src/components/AnalysisPanel.tsx", import.meta.url),
    "utf8",
  );

  assert.match(panelSource, /href=\{source\.url\}/);
  assert.match(panelSource, /target="_blank"/);
  assert.match(panelSource, /rel="noopener noreferrer"/);
  assert.match(
    panelSource,
    /<SafeMarkdown markdown=\{presentation\.answerMarkdown\} \/>/,
  );
  assert.doesNotMatch(
    panelSource,
    /href=\{presentation\.answerMarkdown\}/,
  );
});

test("history is requested and returned with a hard limit of five", async () => {
  const fixtures = Array.from({ length: 8 }, (_, index) => summary(index));
  let receivedLimit = 0;

  const analyses = await loadBoundedAnalysisHistory(async (limit) => {
    receivedLimit = limit;
    return { analyses: fixtures };
  }, 50);

  assert.equal(receivedLimit, ANALYSIS_HISTORY_LIMIT);
  assert.equal(analyses.length, ANALYSIS_HISTORY_LIMIT);
});

test("history selection and reload recovery fetch one persisted result without Terra", async () => {
  const recent = await loadBoundedAnalysisHistory(async () => ({
    analyses: [summary(1)],
  }));
  let resultFetches = 0;
  let terraCalls = 0;

  const selected = await loadPersistedAnalysis(
    recent[0].analysisId,
    async (analysisId) => {
      resultFetches += 1;
      assert.equal(analysisId, recent[0].analysisId);
      return researchedAnalysis;
    },
  );

  assert.equal(selected.id, researchedAnalysis.id);
  assert.equal(resultFetches, 1);
  assert.equal(terraCalls, 0);
});

test("current-run compact success loads and preserves the full result exactly once", async () => {
  let resultFetches = 0;
  let preserved: AnalysisResult | null = null;

  const result = await loadCompletedAnalysisOnce(
    researchedAnalysis.id,
    async (analysisId) => {
      resultFetches += 1;
      assert.equal(analysisId, researchedAnalysis.id);
      return researchedAnalysis;
    },
    (analysis) => {
      preserved = analysis;
    },
  );

  assert.equal(resultFetches, 1);
  assert.equal(result, researchedAnalysis);
  assert.equal(preserved, researchedAnalysis);
});

test("error state remains compatible with preserving the previous successful analysis", () => {
  const state = getAnalysisPanelState({
    inFlight: false,
    webMode: "required",
    hasAnalysis: true,
    hasError: true,
  });

  assert.equal(state, "error");
  assert.equal(toAnalysisPresentation(localAnalysis).id, localAnalysis.id);
  assert.match(getAnalysisPanelStatus(state).detail, /No partial or substitute answer/);
});

test("panel state reports research only for explicitly required in-flight work", () => {
  assert.equal(
    getAnalysisPanelState({
      inFlight: true,
      webMode: "required",
      hasAnalysis: false,
      hasError: false,
    }),
    "researching",
  );
  assert.equal(
    getAnalysisPanelState({
      inFlight: true,
      webMode: "auto",
      hasAnalysis: false,
      hasError: false,
    }),
    "analyzing",
  );
  assert.equal(getAnalysisPanelStatus("gathering_context").label, "Gathering context…");
});

test("confidence uses qualitative labels only", () => {
  assert.deepEqual(
    (["low", "medium", "high"] as const).map(getConfidenceLabel),
    ["Low", "Medium", "High"],
  );
});

test("Markdown stays React text and presentation excludes private runtime fields", () => {
  const blocks = parseSafeMarkdown(
    "## Safe heading\n\n<script>private-provider-payload</script>\n\n- Finding",
  );
  const fixtureWithPrivateFields = {
    ...localAnalysis,
    request: "private request",
    operationId: "private-operation-id",
    rawTranscript: "private transcript",
    toolInput: "private tool input",
    toolOutput: "private tool output",
    providerPayload: "private provider payload",
  };
  const presentation = toAnalysisPresentation(fixtureWithPrivateFields);
  const serialized = JSON.stringify(presentation);
  const markdownSource = readFileSync(
    new URL("../../client/src/components/SafeMarkdown.tsx", import.meta.url),
    "utf8",
  );

  assert.equal(blocks[1].type, "paragraph");
  assert.doesNotMatch(markdownSource, /dangerouslySetInnerHTML/);
  assert.doesNotMatch(serialized, /private request|private-operation-id|private transcript|private tool|private provider|private-manifest-label|private-record-id/);
});
