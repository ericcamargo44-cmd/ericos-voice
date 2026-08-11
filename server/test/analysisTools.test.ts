import assert from "node:assert/strict";
import test from "node:test";

import type {
  AnalysisRequest,
} from "../src/analysis/contracts.js";
import {
  toCompletedAnalysisResult,
} from "../src/analysis/presentation.js";
import {
  TerraError,
} from "../src/ai/terra/index.js";
import {
  markAnalysisFailed,
  markAnalysisRunning,
  markAnalysisSucceeded,
  reserveAnalysisRun,
} from "../src/db/analysisRepository.js";
import {
  getRecentToolRuns,
  recordToolRun,
} from "../src/db/repository.js";
import {
  createAnalysisToolDefinitions,
  type AnalysisDispatchDiagnostic,
  type AnalysisToolDependencies,
} from "../src/tools/analysisTools.js";
import {
  executeToolDefinition,
} from "../src/tools/executor.js";
import {
  createTemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

const fixedNow = new Date("2026-08-08T12:00:00.000Z");

function createRequest(
  operationId: string,
  overrides: Partial<AnalysisRequest> = {},
): AnalysisRequest {
  return {
    request: "Analyze the deterministic fixture projects.",
    analysisType: "analysis",
    domains: ["projects"],
    webMode: "off",
    operationId,
    ...overrides,
  };
}

function seedSucceededAnalysis(
  database: ReturnType<
    typeof createTemporaryAnalysisDatabase
  >["database"],
  request: AnalysisRequest,
) {
  const reservation = reserveAnalysisRun(request, database);
  markAnalysisRunning(reservation.analysis.id, {
    model: "fixture-terra-model",
    reasoningEffort: "high",
  }, database);

  return markAnalysisSucceeded(
    reservation.analysis.id,
    {
      result: {
        id: reservation.analysis.id,
        title: "Private fixture analysis title",
        spokenSummary:
          "The fixture analysis found one useful pattern.",
        answerMarkdown:
          "PRIVATE_FULL_ANSWER_MARKDOWN_MUST_NOT_ENTER_TOOL_RUNS",
        keyFindings: [
          "PRIVATE_FULL_KEY_FINDING_MUST_NOT_ENTER_TOOL_RUNS",
        ],
        recommendations: [{
          action:
            "PRIVATE_FULL_RECOMMENDATION_MUST_NOT_ENTER_TOOL_RUNS",
          rationale: "Fixture rationale.",
        }],
        assumptions: [],
        confidence: "high",
        usedWeb: false,
        contextManifest: [{
          provider: "projects",
          recordId: "private-fixture-record",
          label: "PRIVATE_CONTEXT_LABEL_MUST_NOT_ENTER_TOOL_RUNS",
        }],
        sources: [],
        createdAt: fixedNow.toISOString(),
      },
      verifiedSources: [],
      model: "fixture-terra-model",
      reasoningEffort: "high",
      usage: {
        inputTokens: 10,
        outputTokens: 20,
        totalTokens: 30,
        reasoningTokens: 5,
      },
      completedAt: fixedNow,
    },
    database,
  );
}

function createDependencies(
  overrides: Partial<AnalysisToolDependencies>,
): AnalysisToolDependencies {
  return {
    runTerraAnalysis: async () => {
      throw new Error("Unexpected Terra invocation.");
    },
    getRecentAnalyses: () => [],
    getAnalysisById: () => null,
    ...overrides,
  };
}

test("run_deep_analysis returns a compact result and audits only safe projections", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const request = createRequest("fixture-analysis-tool-success", {
    request:
      "PRIVATE_NATURAL_LANGUAGE_REQUEST_MUST_NOT_ENTER_TOOL_RUNS",
  });
  const analysis = seedSucceededAnalysis(
    temporary.database,
    request,
  );
  let terraCalls = 0;
  const definitions = createAnalysisToolDefinitions(
    createDependencies({
      runTerraAnalysis: async () => {
        terraCalls += 1;
        return {
          state: "succeeded",
          duplicate: false,
          analysis,
        };
      },
    }),
  );

  try {
    const execution = await executeToolDefinition(
      definitions.run_deep_analysis!,
      request,
      "test",
      (audit) => recordToolRun(audit, temporary.database),
    );
    const result = execution.result as Record<string, unknown>;

    assert.equal(terraCalls, 1);
    assert.deepEqual(result, {
      ok: true,
      analysisId: analysis.id,
      status: "succeeded",
      title: "Private fixture analysis title",
      spokenSummary:
        "The fixture analysis found one useful pattern.",
      usedWeb: false,
      sourceCount: 0,
      duplicate: false,
    });
    assert.equal("answerMarkdown" in result, false);
    assert.equal("keyFindings" in result, false);
    assert.equal("recommendations" in result, false);

    const audit = getRecentToolRuns(1, temporary.database)[0]!;
    const auditPayload = `${audit.inputJson}\n${audit.outputJson}`;

    assert.deepEqual(JSON.parse(audit.inputJson), {
      analysisType: "analysis",
      domains: ["projects"],
      webMode: "off",
      operationId: request.operationId,
    });
    assert.deepEqual(JSON.parse(audit.outputJson ?? "null"), {
      ok: true,
      analysisId: analysis.id,
      status: "succeeded",
      usedWeb: false,
      sourceCount: 0,
      duplicate: false,
    });
    assert.doesNotMatch(
      auditPayload,
      /PRIVATE_|answerMarkdown|keyFindings|recommendations/,
    );
  } finally {
    temporary.close();
  }
});

test("run_deep_analysis returns duplicate and safe failure results without full output", async (t) => {
  await t.test("duplicate success", async () => {
    const temporary = createTemporaryAnalysisDatabase();
    const request = createRequest("fixture-analysis-tool-duplicate");
    const analysis = seedSucceededAnalysis(
      temporary.database,
      request,
    );
    const definition = createAnalysisToolDefinitions(
      createDependencies({
        runTerraAnalysis: async () => ({
          state: "succeeded",
          duplicate: true,
          analysis,
        }),
      }),
    ).run_deep_analysis!;

    try {
      const result = await definition.execute(request) as {
        duplicate: boolean;
        analysisId: string;
      };

      assert.equal(result.duplicate, true);
      assert.equal(result.analysisId, analysis.id);
    } finally {
      temporary.close();
    }
  });

  await t.test("web disabled", async () => {
    const temporary = createTemporaryAnalysisDatabase();
    const request = createRequest(
      "fixture-analysis-tool-web-disabled",
      {
        request: "Research the current OpenAI API options.",
        analysisType: "research",
        domains: ["general"],
        webMode: "required",
      },
    );
    const reservation = reserveAnalysisRun(request, temporary.database);
    const analysis = markAnalysisFailed(
      reservation.analysis.id,
      {
        errorCode: "TERRA_WEB_DISABLED",
        errorMessage: "Terra web research is disabled.",
      },
      temporary.database,
    );
    const definition = createAnalysisToolDefinitions(
      createDependencies({
        runTerraAnalysis: async () => ({
          state: "failed",
          duplicate: false,
          analysis,
          error: {
            code: "TERRA_WEB_DISABLED",
            message: "Terra web research is disabled.",
          },
        }),
      }),
    ).run_deep_analysis!;

    try {
      const result = await definition.execute(request) as {
        ok: boolean;
        errorCode: string;
        message: string;
        requiredResearchFailed: boolean;
        doNotAnswerFromGeneralKnowledge: boolean;
        terminalFailure: boolean;
        responseMode: string;
      };

      assert.equal(result.ok, false);
      assert.equal(result.errorCode, "TERRA_WEB_DISABLED");
      assert.equal(
        result.message,
        "That current-source research failed, so I don't want to give you an answer that might be outdated. I can try the research again, or I can give you a clearly labeled non-current overview if you ask.",
      );
      assert.equal(result.requiredResearchFailed, true);
      assert.equal(
        result.doNotAnswerFromGeneralKnowledge,
        true,
      );
      assert.equal(result.terminalFailure, true);
      assert.equal(result.responseMode, "failure_only");
      assert.equal("answerMarkdown" in result, false);
      assert.equal("spokenSummary" in result, false);
      assert.doesNotMatch(
        result.message,
        /chat|embedding|audio|retrieval|API option|calendar/i,
      );
      assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/);
    } finally {
      temporary.close();
    }
  });

  await t.test("required failure sanitizes raw provider errors and forbids fallback", async () => {
    const temporary = createTemporaryAnalysisDatabase();
    const request = createRequest(
      "fixture-analysis-tool-required-provider-failure",
      {
        request: "Research the current OpenAI API options.",
        analysisType: "research",
        domains: ["general"],
        webMode: "required",
      },
    );
    const definition = createAnalysisToolDefinitions(
      createDependencies({
        runTerraAnalysis: async () => {
          throw new TerraError(
            "TERRA_WEB_FAILED",
            "RAW_PROVIDER_ERROR_MUST_NOT_LEAK",
          );
        },
      }),
    ).run_deep_analysis!;

    try {
      const result = await definition.execute(request) as Record<
        string,
        unknown
      >;

      assert.deepEqual(result, {
        ok: false,
        analysisId: null,
        status: "failed",
        errorCode: "TERRA_WEB_FAILED",
        message:
          "That current-source research failed, so I don't want to give you an answer that might be outdated. I can try the research again, or I can give you a clearly labeled non-current overview if you ask.",
        usedWeb: false,
        sourceCount: 0,
        duplicate: false,
        requiredResearchFailed: true,
        doNotAnswerFromGeneralKnowledge: true,
        terminalFailure: true,
        responseMode: "failure_only",
      });
      assert.doesNotMatch(
        JSON.stringify(result),
        /RAW_PROVIDER_ERROR|answerMarkdown|spokenSummary|calendar/i,
      );
    } finally {
      temporary.close();
    }
  });

  await t.test("configuration failure emits a privacy-safe pre-service diagnostic", async () => {
    const temporary = createTemporaryAnalysisDatabase();
    const diagnostics: AnalysisDispatchDiagnostic[] = [];
    const request = createRequest(
      "fixture-analysis-tool-configuration-failure",
      {
        request: "Research the current public API options.",
        analysisType: "research",
        domains: ["general"],
        webMode: "required",
      },
    );
    const definition = createAnalysisToolDefinitions(
      createDependencies({
        runTerraAnalysis: async () => {
          throw new TerraError(
            "TERRA_CONFIGURATION_ERROR",
            "PRIVATE_CONFIGURATION_DETAIL_MUST_NOT_LEAK",
          );
        },
        diagnosticLogger: (diagnostic) => {
          diagnostics.push(diagnostic);
        },
      }),
    ).run_deep_analysis!;

    try {
      const result = await definition.execute(request) as {
        ok: boolean;
        errorCode: string;
      };

      assert.equal(result.ok, false);
      assert.equal(
        result.errorCode,
        "TERRA_CONFIGURATION_ERROR",
      );
      assert.deepEqual(diagnostics, [{
        event: "analysis_dispatch_failure",
        stage: "terra_service_initialization",
        errorCode: "TERRA_CONFIGURATION_ERROR",
        analysisType: "research",
        webMode: "required",
        terraServiceInvoked: false,
        adapterInvoked: false,
      }]);
      assert.doesNotMatch(
        JSON.stringify(diagnostics),
        /PRIVATE_|current public API options/,
      );
    } finally {
      temporary.close();
    }
  });

  await t.test("local and auto failures do not receive required-research directives", async () => {
    const temporary = createTemporaryAnalysisDatabase();
    const definition = createAnalysisToolDefinitions(
      createDependencies({
        runTerraAnalysis: async (request) => {
          const reservation = reserveAnalysisRun(
            request,
            temporary.database,
          );
          const analysis = markAnalysisFailed(
            reservation.analysis.id,
            {
              errorCode: "TERRA_MODEL_ERROR",
              errorMessage: "Safe fixture analysis failure.",
            },
            temporary.database,
          );

          return {
            state: "failed",
            duplicate: false,
            analysis,
            error: {
              code: "TERRA_MODEL_ERROR",
              message: "Safe fixture analysis failure.",
            },
          };
        },
      }),
    ).run_deep_analysis!;

    try {
      for (const webMode of ["off", "auto"] as const) {
        const result = await definition.execute(createRequest(
          `fixture-${webMode}-failure`,
          {
            request: webMode === "auto"
              ? "Analyze a general concept where current context may help."
              : "Analyze my saved projects.",
            domains: webMode === "auto"
              ? ["general"]
              : ["projects"],
            webMode,
          },
        )) as Record<string, unknown>;

        assert.equal(result.message, "Safe fixture analysis failure.");
        assert.equal("requiredResearchFailed" in result, false);
        assert.equal(
          "doNotAnswerFromGeneralKnowledge" in result,
          false,
        );
        assert.equal("terminalFailure" in result, false);
        assert.equal("responseMode" in result, false);
      }
    } finally {
      temporary.close();
    }
  });
});

test("analysis web policy keeps local workout analysis off and allows explicit current research", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const localRequest = createRequest("fixture-local-workout-analysis", {
    request:
      "Analyze my recent workouts and tell me what I should change.",
    domains: ["workouts"],
    webMode: "off",
  });
  const localAnalysis = seedSucceededAnalysis(
    temporary.database,
    localRequest,
  );
  let terraCalls = 0;
  const dispatchDiagnostics: AnalysisDispatchDiagnostic[] = [];
  const definition = createAnalysisToolDefinitions(
    createDependencies({
      runTerraAnalysis: async (request) => {
        terraCalls += 1;
        assert.equal(request.webMode, request.operationId.includes("local")
          ? "off"
          : "required");
        return {
          state: "succeeded",
          duplicate: false,
          analysis: localAnalysis,
        };
      },
      diagnosticLogger: (diagnostic) => {
        dispatchDiagnostics.push(diagnostic);
      },
    }),
  ).run_deep_analysis!;

  try {
    const local = await definition.execute(localRequest) as {
      ok: boolean;
    };
    assert.equal(local.ok, true);

    const rejected = await definition.execute(createRequest(
      "fixture-inappropriate-required-web",
      {
        request: "Analyze my recent workouts.",
        domains: ["workouts"],
        webMode: "required",
      },
    )) as {
      ok: boolean;
      errorCode: string;
    };
    assert.equal(rejected.ok, false);
    assert.equal(
      rejected.errorCode,
      "TERRA_WEB_POLICY_REJECTED",
    );
    assert.deepEqual(dispatchDiagnostics, [{
      event: "analysis_dispatch_failure",
      stage: "server_policy",
      errorCode: "TERRA_WEB_POLICY_REJECTED",
      analysisType: "analysis",
      webMode: "required",
      terraServiceInvoked: false,
      adapterInvoked: false,
    }]);

    const current = await definition.execute(createRequest(
      "fixture-current-research",
      {
        request: "Research the current OpenAI API options.",
        analysisType: "research",
        domains: ["general"],
        webMode: "required",
      },
    )) as Record<string, unknown>;
    assert.equal(current.ok, true);
    assert.equal("requiredResearchFailed" in current, false);
    assert.equal(
      "doNotAnswerFromGeneralKnowledge" in current,
      false,
    );
    assert.equal("terminalFailure" in current, false);
    assert.equal("responseMode" in current, false);

    const runSearch = await definition.execute(createRequest(
      "fixture-run-search-research",
      {
        request:
          "Run a search for recent public API features.",
        analysisType: "analysis",
        domains: ["general"],
        webMode: "required",
      },
    )) as { ok: boolean };
    const retryResearch = await definition.execute(createRequest(
      "fixture-research-again",
      {
        request: "Try the research again.",
        analysisType: "analysis",
        domains: ["general"],
        webMode: "required",
      },
    )) as { ok: boolean };

    assert.equal(runSearch.ok, true);
    assert.equal(retryResearch.ok, true);
    assert.equal(terraCalls, 4);
    assert.equal(dispatchDiagnostics.length, 1);
    assert.doesNotMatch(
      JSON.stringify(dispatchDiagnostics),
      /recent public API features|Try the research again/,
    );
  } finally {
    temporary.close();
  }
});

test("usage guard failures keep required research fail-closed without claiming a model failure", async () => {
  const guardMessage =
    "Web research is at its daily usage limit, so I didn't start a new Terra request.";
  let terraCalls = 0;
  const definition = createAnalysisToolDefinitions(
    createDependencies({
      runTerraAnalysis: async () => {
        terraCalls += 1;
        return {
          state: "rejected",
          duplicate: false,
          analysis: null,
          error: {
            code: "TERRA_WEB_DAILY_LIMIT_REACHED",
            message: guardMessage,
          },
        };
      },
    }),
  ).run_deep_analysis!;

  const result = await definition.execute(createRequest(
    "fixture-required-usage-guard",
    {
      request: "Search the web for current fixture information.",
      analysisType: "research",
      domains: ["general"],
      webMode: "required",
    },
  )) as Record<string, unknown>;

  assert.equal(terraCalls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.status, "rejected");
  assert.equal(result.analysisId, null);
  assert.equal(result.errorCode, "TERRA_WEB_DAILY_LIMIT_REACHED");
  assert.equal(result.message, guardMessage);
  assert.equal(result.responseMode, "failure_only");
  assert.equal(result.doNotAnswerFromGeneralKnowledge, true);
  assert.doesNotMatch(String(result.message), /OpenAI|timed out|research failed/i);
});

test("analysis read tools are bounded, compact, and never invoke Terra", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const analyses = Array.from({ length: 4 }, (_, index) =>
    seedSucceededAnalysis(
      temporary.database,
      createRequest(`fixture-read-analysis-${index}`),
    ));
  let terraCalls = 0;
  const definitions = createAnalysisToolDefinitions(
    createDependencies({
      runTerraAnalysis: async () => {
        terraCalls += 1;
        throw new Error("Read tools must not invoke Terra.");
      },
      getRecentAnalyses: (limit) => analyses.slice(0, limit),
      getAnalysisById: (analysisId) =>
        analyses.find((analysis) => analysis.id === analysisId) ??
        null,
    }),
  );

  try {
    const recent = await definitions.get_recent_analyses!
      .execute({ limit: 2 }) as {
        analyses: Array<Record<string, unknown>>;
      };
    const one = await definitions.get_analysis!
      .execute({ analysisId: analyses[0]!.id }) as {
        found: boolean;
        analysis: Record<string, unknown>;
      };

    assert.equal(recent.analyses.length, 2);
    assert.equal(one.found, true);
    assert.equal(terraCalls, 0);
    assert.equal("answerMarkdown" in recent.analyses[0]!, false);
    assert.equal("answerMarkdown" in one.analysis, false);
    assert.equal(
      definitions.get_recent_analyses!.inputSchema.safeParse({
        limit: 11,
      }).success,
      false,
    );
  } finally {
    temporary.close();
  }
});

test("client retrieval projection preserves the full completed result without operation metadata", () => {
  const temporary = createTemporaryAnalysisDatabase();
  const request = createRequest("fixture-client-full-result", {
    request: "PRIVATE_REQUEST_NOT_IN_CLIENT_RESULT",
  });
  const analysis = seedSucceededAnalysis(
    temporary.database,
    request,
  );

  try {
    const result = toCompletedAnalysisResult(analysis);

    assert.ok(result);
    assert.equal(
      result.answerMarkdown,
      "PRIVATE_FULL_ANSWER_MARKDOWN_MUST_NOT_ENTER_TOOL_RUNS",
    );
    assert.equal("operationId" in result, false);
    assert.equal("request" in result, false);
    assert.equal("contextManifest" in result, false);
  } finally {
    temporary.close();
  }
});
