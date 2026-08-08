import assert from "node:assert/strict";
import test from "node:test";

import type {
  AnalysisRequest,
  CompletedAnalysisResult,
} from "../src/analysis/contracts.js";
import {
  getAnalysisById,
  getAnalysisByOperationId,
  getRecentAnalyses,
  markAnalysisFailed,
  markAnalysisRunning,
  markAnalysisSucceeded,
  replaceVerifiedAnalysisSources,
  reserveAnalysisRun,
} from "../src/db/analysisRepository.js";
import {
  createTemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

function createRequest(
  operationId: string,
): AnalysisRequest {
  return {
    request: "Analyze deterministic fixture records.",
    analysisType: "analysis",
    domains: ["projects"],
    webMode: "off",
    operationId,
  };
}

function createResult(
  id: string,
): CompletedAnalysisResult {
  return {
    id,
    title: "Deterministic analysis",
    spokenSummary: "The isolated analysis completed successfully.",
    answerMarkdown: "# Deterministic analysis\n\nFixture-only result.",
    keyFindings: ["No private records were used."],
    recommendations: [
      {
        action: "Keep using temporary databases.",
        rationale: "They isolate regression tests from private data.",
      },
    ],
    assumptions: ["The fixture schema represents the MVP schema."],
    confidence: "high",
    usedWeb: true,
    contextManifest: [
      {
        provider: "projects",
        recordId: "fixture-project-001",
        label: "Deterministic fixture project",
      },
    ],
    sources: [
      {
        title: "Fixture source",
        url: "https://example.com/fixture",
        domain: "example.com",
      },
      {
        title: "Duplicate fixture source",
        url: "https://example.com/fixture",
        domain: "example.com",
      },
    ],
    createdAt: "2026-08-07T12:00:00.000Z",
  };
}

test("operation IDs atomically reserve only one analysis run", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const first = reserveAnalysisRun(
      createRequest("fixture-reservation-001"),
      temporary.database,
    );
    const duplicate = reserveAnalysisRun(
      createRequest("fixture-reservation-001"),
      temporary.database,
    );

    assert.equal(first.state, "reserved");
    assert.equal(first.analysis.status, "pending");
    assert.equal(duplicate.state, "in_progress");
    assert.equal(duplicate.analysis.id, first.analysis.id);

    temporary.inspect((database) => {
      const count = database
        .prepare(
          "SELECT COUNT(*) AS count FROM analysis_runs WHERE operation_id = ?",
        )
        .get("fixture-reservation-001") as { count: number };

      assert.equal(count.count, 1);
    });
  } finally {
    temporary.close();
  }
});

test("succeeded reservations return the persisted analysis without retrying", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const reservation = reserveAnalysisRun(
      createRequest("fixture-success-001"),
      temporary.database,
    );
    markAnalysisRunning(
      reservation.analysis.id,
      {
        model: "fixture-model",
        reasoningEffort: "high",
      },
      temporary.database,
    );
    const succeeded = markAnalysisSucceeded(
      reservation.analysis.id,
      {
        result: createResult(reservation.analysis.id),
        verifiedSources: createResult(
          reservation.analysis.id,
        ).sources,
        model: "fixture-model",
        reasoningEffort: "high",
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          totalTokens: 150,
          reasoningTokens: 25,
        },
      },
      temporary.database,
    );
    const duplicate = reserveAnalysisRun(
      createRequest("fixture-success-001"),
      temporary.database,
    );

    assert.equal(succeeded.status, "succeeded");
    assert.equal(succeeded.recommendations?.[0]?.action,
      "Keep using temporary databases.");
    assert.equal(succeeded.contextManifest?.[0]?.recordId,
      "fixture-project-001");
    assert.equal(succeeded.reasoningTokens, 25);
    assert.equal(succeeded.sources.length, 1);
    assert.equal(duplicate.state, "succeeded");
    assert.equal(duplicate.analysis.id, succeeded.id);
  } finally {
    temporary.close();
  }
});

test("failed reservations remain terminal for their operation ID", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const reservation = reserveAnalysisRun(
      createRequest("fixture-failure-001"),
      temporary.database,
    );
    const failed = markAnalysisFailed(
      reservation.analysis.id,
      {
        errorCode: "FIXTURE_FAILURE",
        errorMessage: "Controlled deterministic failure.",
      },
      temporary.database,
    );
    const duplicate = reserveAnalysisRun(
      createRequest("fixture-failure-001"),
      temporary.database,
    );

    assert.equal(failed.status, "failed");
    assert.equal(failed.errorCode, "FIXTURE_FAILURE");
    assert.equal(duplicate.state, "failed");
    assert.equal(duplicate.analysis.id, failed.id);
  } finally {
    temporary.close();
  }
});

test("model-shaped result sources are not persisted without verification", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const reservation = reserveAnalysisRun(
      createRequest("fixture-unverified-sources-001"),
      temporary.database,
    );
    const succeeded = markAnalysisSucceeded(
      reservation.analysis.id,
      {
        result: createResult(reservation.analysis.id),
      },
      temporary.database,
    );

    assert.equal(succeeded.status, "succeeded");
    assert.deepEqual(succeeded.sources, []);
  } finally {
    temporary.close();
  }
});

test("single and recent analysis retrieval return structured JSON", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const first = reserveAnalysisRun(
      createRequest("fixture-recent-001"),
      temporary.database,
    );
    const second = reserveAnalysisRun(
      createRequest("fixture-recent-002"),
      temporary.database,
    );

    const byId = getAnalysisById(
      first.analysis.id,
      temporary.database,
    );
    const byOperation = getAnalysisByOperationId(
      "fixture-recent-002",
      temporary.database,
    );
    const recent = getRecentAnalyses(
      2,
      temporary.database,
    );

    assert.equal(byId?.id, first.analysis.id);
    assert.equal(byOperation?.id, second.analysis.id);
    assert.equal(recent.length, 2);
    assert.ok(recent.every((analysis) =>
      Array.isArray(analysis.domains)));
  } finally {
    temporary.close();
  }
});

test("source replacement deduplicates URLs per analysis", () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    const reservation = reserveAnalysisRun(
      createRequest("fixture-sources-001"),
      temporary.database,
    );
    const updated = replaceVerifiedAnalysisSources(
      reservation.analysis.id,
      [
        {
          title: "First title",
          url: "https://example.com/source",
        },
        {
          title: "Updated duplicate title",
          url: "https://example.com/source",
        },
      ],
      temporary.database,
    );

    assert.equal(updated?.sources.length, 1);
    assert.equal(
      updated?.sources[0]?.title,
      "Updated duplicate title",
    );

    assert.throws(() => {
      temporary.database.$client
        .prepare(
          `INSERT INTO analysis_sources
            (id, analysis_run_id, title, url, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          "fixture-source-duplicate",
          reservation.analysis.id,
          "Constraint fixture",
          "https://example.com/source",
          1786017600000,
        );
    });
  } finally {
    temporary.close();
  }
});
