import assert from "node:assert/strict";
import test from "node:test";
import type OpenAI from "openai";

import {
  OpenAITerraAdapter,
  loadTerraConfig,
  TerraError,
  TerraService,
  type TerraConfig,
  type TerraModelAdapter,
  type TerraModelOutput,
  type TerraWebDiagnosticLogger,
  type TerraWebFailureDiagnostic,
} from "../src/ai/terra/index.js";
import type {
  AnalysisRequest,
} from "../src/analysis/contracts.js";
import type {
  AssembledContext,
} from "../src/analysis/context/types.js";
import {
  getAnalysisByOperationId,
  markAnalysisFailed,
  markAnalysisRunning,
  reserveAnalysisRun,
} from "../src/db/analysisRepository.js";
import {
  toolRuns,
} from "../src/db/schema.js";
import {
  createTemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

const fixedNow = new Date("2026-08-08T12:00:00.000Z");

const config: TerraConfig = loadTerraConfig({
  TERRA_MODEL: "fixture-terra-model",
  TERRA_TIMEOUT_MS: "1000",
});

function asResponsesClient(
  create: (body: unknown, options: unknown) => Promise<unknown>,
) {
  return {
    responses: { create },
  } as unknown as Pick<OpenAI, "responses">;
}

function createRequest(
  operationId: string,
  webMode: AnalysisRequest["webMode"] = "off",
): AnalysisRequest {
  return {
    request: "Analyze the deterministic fixture project.",
    analysisType: "analysis",
    domains: ["projects"],
    webMode,
    operationId: operationId.replace(/[^A-Za-z0-9._:-]/g, "-"),
  };
}

function createContext(): AssembledContext {
  const payload = {
    domains: ["projects"] as const,
    sections: [
      {
        provider: "projects",
        data: [
          {
            id: "fixture-project-001",
            name: "Deterministic fixture project",
            nextAction: "Run the next test.",
          },
        ],
      },
    ],
    manifest: [
      {
        provider: "projects",
        recordId: "fixture-project-001",
        label: "Deterministic fixture project",
      },
    ],
  };

  return {
    ...payload,
    domains: [...payload.domains],
    metadata: {
      recordCount: 1,
      serializedBytes: Buffer.byteLength(
        JSON.stringify(payload),
        "utf8",
      ),
      truncated: false,
      providers: [
        {
          provider: "projects",
          recordCount: 1,
          serializedBytes: 160,
          truncated: false,
        },
      ],
    },
  };
}

const validOutput: TerraModelOutput = {
  title: "Fixture project analysis",
  spokenSummary:
    "The fixture project has one clear next action. The conclusion is limited to the supplied fixture.",
  answerMarkdown:
    "# Conclusion\n\nComplete the stored fixture next action.",
  keyFindings: ["One project record was supplied."],
  recommendations: [
    {
      action: "Run the next test.",
      rationale: "That is the stored next action.",
    },
  ],
  assumptions: [],
  confidence: "high",
};

class FakeAdapter implements TerraModelAdapter {
  calls = 0;
  inputs: Parameters<TerraModelAdapter["analyze"]>[0][] = [];

  constructor(
    private readonly behavior: TerraModelAdapter["analyze"] =
      async () => ({
        output: validOutput,
        model: "fixture-terra-model-versioned",
        reasoningEffort: "high",
        actualWebUsed: false,
        verifiedSources: [],
        usage: {
          inputTokens: 101,
          outputTokens: 52,
          totalTokens: 153,
          reasoningTokens: 21,
        },
      }),
  ) {}

  async analyze(
    input: Parameters<TerraModelAdapter["analyze"]>[0],
  ) {
    this.calls += 1;
    this.inputs.push(input);
    return this.behavior(input);
  }
}

function createService(
  database: ReturnType<
    typeof createTemporaryAnalysisDatabase
  >["database"],
  adapter: TerraModelAdapter,
  context = createContext(),
  terraConfig = config,
  diagnosticLogger?: TerraWebDiagnosticLogger,
) {
  let assemblyCalls = 0;
  const service = new TerraService({
    database,
    contextAssembler: {
      assemble: async () => {
        assemblyCalls += 1;
        return context;
      },
    },
    adapter,
    config: terraConfig,
    now: () => fixedNow,
    diagnosticLogger,
  });

  return {
    service,
    getAssemblyCalls: () => assemblyCalls,
  };
}

test("Terra service reserves, assembles, calls once, validates, and persists success", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const adapter = new FakeAdapter();
  const { service, getAssemblyCalls } = createService(
    temporary.database,
    adapter,
  );

  try {
    temporary.database.insert(toolRuns).values({
      id: "fixture-unrelated-tool-run",
      toolName: "private_fixture_tool",
      access: "read",
      approvalRequired: false,
      source: "test",
      status: "success",
      inputJson: "UNRELATED_PRIVATE_TOOL_INPUT",
      outputJson: "UNRELATED_PRIVATE_TOOL_OUTPUT",
      durationMs: 1,
      startedAt: fixedNow,
      completedAt: fixedNow,
    }).run();

    const outcome = await service.runTerraAnalysis(
      createRequest("fixture-terra-success"),
    );

    assert.equal(outcome.state, "succeeded");
    assert.equal(outcome.duplicate, false);
    assert.equal(adapter.calls, 1);
    assert.equal(getAssemblyCalls(), 1);
    assert.equal(
      "rawTranscript" in adapter.inputs[0]!.request,
      false,
    );
    assert.equal(
      JSON.stringify(adapter.inputs[0]).includes(
        "RAW_TRANSCRIPT_MUST_NOT_LEAVE_SERVICE",
      ),
      false,
    );
    assert.doesNotMatch(
      JSON.stringify(adapter.inputs[0]),
      /UNRELATED_PRIVATE_TOOL_(INPUT|OUTPUT)/,
    );
    assert.deepEqual(
      outcome.analysis.contextManifest,
      createContext().manifest,
    );
    assert.equal(outcome.analysis.status, "succeeded");
    assert.equal(outcome.analysis.model,
      "fixture-terra-model-versioned");
    assert.equal(outcome.analysis.inputTokens, 101);
    assert.equal(outcome.analysis.outputTokens, 52);
    assert.equal(outcome.analysis.totalTokens, 153);
    assert.equal(outcome.analysis.reasoningTokens, 21);
    assert.equal(outcome.analysis.usedWeb, false);
    assert.deepEqual(outcome.analysis.sources, []);

    temporary.inspect((database) => {
      const runCount = database.prepare(
        "SELECT COUNT(*) AS count FROM analysis_runs WHERE operation_id = ?",
      ).get("fixture-terra-success") as { count: number };
      const sourceCount = database.prepare(
        "SELECT COUNT(*) AS count FROM analysis_sources",
      ).get() as { count: number };

      assert.equal(runCount.count, 1);
      assert.equal(sourceCount.count, 0);
    });
  } finally {
    temporary.close();
  }
});

test("Terra marks the reserved run running before adapter invocation", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const operationId = "fixture-running-transition";
  let observedStatus: string | undefined;
  const adapter = new FakeAdapter(async () => {
    observedStatus = getAnalysisByOperationId(
      operationId,
      temporary.database,
    )?.status;

    return {
      output: validOutput,
      model: config.model,
      reasoningEffort: config.reasoningEffort,
      actualWebUsed: false,
      verifiedSources: [],
    };
  });
  const { service } = createService(temporary.database, adapter);

  try {
    const outcome = await service.runTerraAnalysis(
      createRequest(operationId),
    );

    assert.equal(observedStatus, "running");
    assert.equal(outcome.state, "succeeded");
  } finally {
    temporary.close();
  }
});

test("Terra service persists adapter-verified web evidence and derives usedWeb", async (t) => {
  for (const webMode of ["auto", "required"] as const) {
    await t.test(webMode, async () => {
      const temporary = createTemporaryAnalysisDatabase();
      const adapter = new FakeAdapter(async () => ({
        output: validOutput,
        model: config.model,
        reasoningEffort: config.reasoningEffort,
        actualWebUsed: true,
        verifiedSources: [{
          title: "Deterministic fixture source",
          url: "https://source.example/report",
          domain: "source.example",
        }],
        usage: {
          inputTokens: 200,
          outputTokens: 100,
          totalTokens: 300,
          reasoningTokens: 40,
        },
      }));
      const enabledConfig = {
        ...config,
        webEnabled: true,
      };
      const { service } = createService(
        temporary.database,
        adapter,
        createContext(),
        enabledConfig,
      );
      const operationId = `fixture-web-${webMode}`;

      try {
        const first = await service.runTerraAnalysis(
          createRequest(operationId, webMode),
        );

        assert.equal(first.state, "succeeded");
        assert.equal(first.analysis.usedWeb, true);
        assert.deepEqual(first.analysis.sources, [{
          title: "Deterministic fixture source",
          url: "https://source.example/report",
          domain: "source.example",
        }]);
        assert.equal(first.analysis.totalTokens, 300);

        const duplicate = await service.runTerraAnalysis(
          createRequest(operationId, webMode),
        );

        assert.equal(duplicate.state, "succeeded");
        assert.equal(duplicate.duplicate, true);
        assert.equal(adapter.calls, 1);

        temporary.inspect((database) => {
          const sourceCount = database.prepare(
            "SELECT COUNT(*) AS count FROM analysis_sources WHERE analysis_run_id = ?",
          ).get(first.analysis.id) as { count: number };

          assert.equal(sourceCount.count, 1);
        });
      } finally {
        temporary.close();
      }
    });
  }
});

test("titleless completed web metadata survives the OpenAI adapter and Terra service", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const enabledConfig = {
    ...config,
    webEnabled: true,
  };
  const adapter = new OpenAITerraAdapter(enabledConfig, {
    client: asResponsesClient(async () => ({
      id: "resp_titleless_service_fixture",
      model: config.model,
      status: "completed",
      error: null,
      incomplete_details: null,
      output: [{
        type: "web_search_call",
        status: "completed",
        action: {
          type: "search",
          sources: [{
            type: "url",
            url: "https://titleless.example/current#result",
          }],
        },
      }, {
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{
          type: "output_text",
          text: JSON.stringify(validOutput),
          annotations: [],
        }],
      }],
    })),
  });
  const { service } = createService(
    temporary.database,
    adapter,
    createContext(),
    enabledConfig,
  );

  try {
    const outcome = await service.runTerraAnalysis(
      createRequest(
        "fixture-titleless-service-required",
        "required",
      ),
    );

    assert.equal(outcome.state, "succeeded");
    assert.equal(outcome.analysis.usedWeb, true);
    assert.deepEqual(outcome.analysis.sources, [{
      title: "titleless.example",
      url: "https://titleless.example/current",
      domain: "titleless.example",
    }]);
  } finally {
    temporary.close();
  }
});

test("live 5 observed and 4 completed web shape persists as successful required research", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const enabledConfig = {
    ...config,
    webEnabled: true,
    maxWebToolCalls: 4,
  };
  const completedCalls = Array.from({ length: 4 }, (_, index) => ({
    type: "web_search_call",
    status: "completed",
    action: {
      type: "search",
      sources: [{
        type: "url",
        title: `Persisted fixture source ${index + 1}`,
        url: `https://persisted-live-shape-${index + 1}.example/report`,
      }],
    },
  }));
  const adapter = new OpenAITerraAdapter(enabledConfig, {
    client: asResponsesClient(async () => ({
      id: "resp_persisted_live_cap_shape",
      model: config.model,
      status: "completed",
      error: null,
      incomplete_details: null,
      output: [
        ...completedCalls,
        {
          type: "web_search_call",
          status: "searching",
          action: { type: "search", sources: [] },
        },
        {
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{
            type: "output_text",
            text: JSON.stringify(validOutput),
            annotations: [{
              type: "url_citation",
              title: "Persisted fixture source 1",
              url: "https://persisted-live-shape-1.example/report",
            }],
          }],
        },
      ],
    })),
  });
  const { service } = createService(
    temporary.database,
    adapter,
    createContext(),
    enabledConfig,
  );

  try {
    const outcome = await service.runTerraAnalysis(
      createRequest(
        "fixture-persisted-live-cap-shape",
        "required",
      ),
    );

    assert.equal(outcome.state, "succeeded");
    assert.equal(outcome.duplicate, false);
    assert.equal(outcome.analysis.usedWeb, true);
    assert.equal(outcome.analysis.sources.length, 4);
    assert.equal(outcome.analysis.status, "succeeded");
    assert.equal(outcome.analysis.errorCode, null);
  } finally {
    temporary.close();
  }
});

test("Terra service permits auto mode without research and persists no sources", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const adapter = new FakeAdapter(async () => ({
    output: {
      ...validOutput,
      answerMarkdown:
        "A model-prose URL is not verified: https://untrusted.example/fake-source",
    },
    model: config.model,
    reasoningEffort: config.reasoningEffort,
    actualWebUsed: false,
    verifiedSources: [],
  }));
  const { service } = createService(
    temporary.database,
    adapter,
    createContext(),
    { ...config, webEnabled: true },
  );

  try {
    const outcome = await service.runTerraAnalysis(
      createRequest("fixture-auto-no-web", "auto"),
    );

    assert.equal(outcome.state, "succeeded");
    assert.equal(outcome.analysis.usedWeb, false);
    assert.deepEqual(outcome.analysis.sources, []);
  } finally {
    temporary.close();
  }
});

test("Terra service persists a web research failure once without retry", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const adapter = new FakeAdapter(async () => {
    throw new TerraError(
      "TERRA_WEB_FAILED",
      "Fixture web provider failure detail.",
    );
  });
  const { service } = createService(
    temporary.database,
    adapter,
    createContext(),
    { ...config, webEnabled: true },
  );

  try {
    const outcome = await service.runTerraAnalysis(
      createRequest("fixture-web-failed", "auto"),
    );

    assert.equal(outcome.state, "failed");
    assert.equal(outcome.error.code, "TERRA_WEB_FAILED");
    assert.equal(adapter.calls, 1);
    assert.deepEqual(outcome.analysis.sources, []);
    assert.doesNotMatch(
      outcome.analysis.errorMessage ?? "",
      /provider failure detail/i,
    );
  } finally {
    temporary.close();
  }
});

test("Terra service blocks web modes centrally when web research is disabled", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const adapter = new FakeAdapter();
  const { service, getAssemblyCalls } = createService(
    temporary.database,
    adapter,
  );

  try {
    const outcome = await service.runTerraAnalysis(
      createRequest("fixture-web-disabled", "auto"),
    );

    assert.equal(outcome.state, "failed");
    assert.equal(outcome.error.code, "TERRA_WEB_DISABLED");
    assert.equal(adapter.calls, 0);
    assert.equal(getAssemblyCalls(), 0);
  } finally {
    temporary.close();
  }
});

test("Terra service rejects missing or inconsistent adapter web evidence", async (t) => {
  const fixtures = [
    {
      name: "required not used",
      webMode: "required" as const,
      actualWebUsed: false,
      verifiedSources: [],
      code: "TERRA_WEB_REQUIRED_NOT_USED",
      failureStage: "no_web_call",
    },
    {
      name: "source without completed research",
      webMode: "auto" as const,
      actualWebUsed: false,
      verifiedSources: [{
        title: "Untrusted fixture source",
        url: "https://untrusted.example/",
      }],
      code: "TERRA_WEB_FAILED",
      failureStage: "source_extraction",
    },
    {
      name: "research without sources",
      webMode: "auto" as const,
      actualWebUsed: true,
      verifiedSources: [],
      code: "TERRA_WEB_FAILED",
      failureStage: "no_verified_sources",
    },
  ];

  for (const fixture of fixtures) {
    await t.test(fixture.name, async () => {
      const temporary = createTemporaryAnalysisDatabase();
      const adapter = new FakeAdapter(async () => ({
        output: validOutput,
        model: config.model,
        reasoningEffort: config.reasoningEffort,
        actualWebUsed: fixture.actualWebUsed,
        verifiedSources: fixture.verifiedSources,
      }));
      const diagnostics: TerraWebFailureDiagnostic[] = [];
      const { service } = createService(
        temporary.database,
        adapter,
        createContext(),
        { ...config, webEnabled: true },
        (diagnostic) => {
          diagnostics.push(diagnostic);
        },
      );

      try {
        const outcome = await service.runTerraAnalysis(
          createRequest(
            `fixture-${fixture.name}`,
            fixture.webMode,
          ),
        );

        assert.equal(outcome.state, "failed");
        assert.equal(outcome.error.code, fixture.code);
        assert.deepEqual(outcome.analysis.sources, []);
        assert.equal(diagnostics.length, 1);
        assert.equal(
          diagnostics[0]?.failureStage,
          fixture.failureStage,
        );
        assert.doesNotMatch(
          JSON.stringify(diagnostics[0]),
          /Analyze the deterministic fixture project|RAW_TRANSCRIPT|Fixture project|https:\/\//,
        );
      } finally {
        temporary.close();
      }
    });
  }
});

test("duplicate succeeded, running, and failed operations never call the adapter", async (t) => {
  for (const state of ["succeeded", "running", "failed"] as const) {
    await t.test(state, async () => {
      const temporary = createTemporaryAnalysisDatabase();
      const operationId = `fixture-duplicate-${state}`;
      const request = createRequest(operationId);
      const seedAdapter = new FakeAdapter();
      const seed = createService(
        temporary.database,
        seedAdapter,
      );

      try {
        if (state === "succeeded") {
          const outcome = await seed.service.runTerraAnalysis(request);
          assert.equal(outcome.state, "succeeded");
        } else {
          const reservation = reserveAnalysisRun(
            request,
            temporary.database,
          );

          if (state === "running") {
            markAnalysisRunning(
              reservation.analysis.id,
              {},
              temporary.database,
            );
          } else {
            markAnalysisFailed(
              reservation.analysis.id,
              {
                errorCode: "TERRA_MODEL_ERROR",
                errorMessage: "Controlled fixture failure.",
              },
              temporary.database,
            );
          }
        }

        const duplicateAdapter = new FakeAdapter();
        const duplicate = createService(
          temporary.database,
          duplicateAdapter,
        );
        const outcome = await duplicate.service.runTerraAnalysis(
          request,
        );

        assert.equal(outcome.state, state === "running"
          ? "in_progress"
          : state);
        assert.equal(outcome.duplicate, true);
        assert.equal(duplicateAdapter.calls, 0);
        assert.equal(duplicate.getAssemblyCalls(), 0);
      } finally {
        temporary.close();
      }
    });
  }
});

test("two concurrent calls with one operation ID invoke the adapter at most once", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  let releaseAdapter: (() => void) | undefined;
  const adapterGate = new Promise<void>((resolve) => {
    releaseAdapter = resolve;
  });
  const adapter = new FakeAdapter(async () => {
    await adapterGate;
    return {
      output: validOutput,
      model: config.model,
      reasoningEffort: config.reasoningEffort,
      actualWebUsed: false,
      verifiedSources: [],
    };
  });
  const { service } = createService(temporary.database, adapter);
  const request = createRequest("fixture-concurrent-operation");

  try {
    const first = service.runTerraAnalysis(request);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const second = await service.runTerraAnalysis(request);

    assert.equal(second.state, "in_progress");
    assert.equal(second.duplicate, true);
    assert.equal(adapter.calls, 1);

    releaseAdapter?.();
    const completed = await first;
    assert.equal(completed.state, "succeeded");
    assert.equal(adapter.calls, 1);

    const separate = await service.runTerraAnalysis(
      createRequest("fixture-concurrent-new-operation"),
    );
    assert.equal(separate.state, "succeeded");
    assert.equal(adapter.calls, 2);
  } finally {
    releaseAdapter?.();
    temporary.close();
  }
});

test("invalid Terra outputs fail safely and never create sources", async (t) => {
  const invalidOutputs = [
    ["malformed", { unexpected: true }],
    ["empty spoken summary", {
      ...validOutput,
      spokenSummary: "",
    }],
    ["empty written answer", {
      ...validOutput,
      answerMarkdown: "",
    }],
    ["invalid confidence", {
      ...validOutput,
      confidence: "certain",
    }],
    ["model-controlled usedWeb", {
      ...validOutput,
      usedWeb: true,
    }],
  ] as const;

  for (const [name, output] of invalidOutputs) {
    await t.test(name, async () => {
      const temporary = createTemporaryAnalysisDatabase();
      const adapter = new FakeAdapter(async () => ({
        output,
        model: config.model,
        reasoningEffort: config.reasoningEffort,
        actualWebUsed: false,
        verifiedSources: [],
      }));
      const { service } = createService(
        temporary.database,
        adapter,
      );

      try {
        const outcome = await service.runTerraAnalysis(
          createRequest(`fixture-invalid-${name}`),
        );

        assert.equal(outcome.state, "failed");
        assert.equal(outcome.error.code,
          "TERRA_INVALID_OUTPUT");
        assert.equal(outcome.analysis.status, "failed");
        assert.deepEqual(outcome.analysis.sources, []);
        assert.equal(adapter.calls, 1);
      } finally {
        temporary.close();
      }
    });
  }
});

test("context errors and oversized context fail before the adapter", async (t) => {
  await t.test("assembler failure", async () => {
    const temporary = createTemporaryAnalysisDatabase();
    const adapter = new FakeAdapter();
    const service = new TerraService({
      database: temporary.database,
      contextAssembler: {
        assemble: async () => {
          throw new Error("Fixture provider failure.");
        },
      },
      adapter,
      config,
      now: () => fixedNow,
    });

    try {
      const outcome = await service.runTerraAnalysis(
        createRequest("fixture-context-error"),
      );
      assert.equal(outcome.state, "failed");
      assert.equal(outcome.error.code, "TERRA_CONTEXT_ERROR");
      assert.equal(adapter.calls, 0);
    } finally {
      temporary.close();
    }
  });

  await t.test("32 KiB boundary", async () => {
    const temporary = createTemporaryAnalysisDatabase();
    const adapter = new FakeAdapter();
    const oversized = createContext();
    oversized.sections[0]!.data = [{
      payload: "x".repeat(33 * 1_024),
    }];
    oversized.metadata.serializedBytes = Buffer.byteLength(
      JSON.stringify({
        domains: oversized.domains,
        sections: oversized.sections,
        manifest: oversized.manifest,
      }),
      "utf8",
    );
    const { service } = createService(
      temporary.database,
      adapter,
      oversized,
    );

    try {
      const outcome = await service.runTerraAnalysis(
        createRequest("fixture-context-oversized"),
      );
      assert.equal(outcome.state, "failed");
      assert.equal(outcome.error.code, "TERRA_CONTEXT_ERROR");
      assert.equal(adapter.calls, 0);
    } finally {
      temporary.close();
    }
  });
});

test("timeout, model error, and refusal persist one normalized failure without retry", async (t) => {
  const cases: Array<{
    name: string;
    expectedCode: string;
    timeoutMs?: number;
    behavior: TerraModelAdapter["analyze"];
  }> = [
    {
      name: "timeout",
      expectedCode: "TERRA_TIMEOUT",
      timeoutMs: 20,
      behavior: (input) => new Promise((_resolve, reject) => {
        input.signal.addEventListener("abort", () => {
          reject(new Error("Fixture request aborted."));
        }, { once: true });
      }),
    },
    {
      name: "model error",
      expectedCode: "TERRA_MODEL_ERROR",
      behavior: async () => {
        throw new Error("Provider detail must remain internal.");
      },
    },
    {
      name: "refusal",
      expectedCode: "TERRA_REFUSAL",
      behavior: async () => {
        throw new TerraError(
          "TERRA_REFUSAL",
          "Fixture refusal detail.",
        );
      },
    },
  ];

  for (const fixture of cases) {
    await t.test(fixture.name, async () => {
      const temporary = createTemporaryAnalysisDatabase();
      const adapter = new FakeAdapter(fixture.behavior);
      const { service } = createService(
        temporary.database,
        adapter,
        createContext(),
        {
          ...config,
          timeoutMs: fixture.timeoutMs ?? config.timeoutMs,
        },
      );

      try {
        const outcome = await service.runTerraAnalysis(
          createRequest(`fixture-${fixture.name}`),
        );
        assert.equal(outcome.state, "failed");
        assert.equal(outcome.error.code, fixture.expectedCode);
        assert.equal(outcome.analysis.status, "failed");
        assert.equal(outcome.analysis.errorCode,
          fixture.expectedCode);
        assert.equal(adapter.calls, 1);
        assert.doesNotMatch(
          outcome.analysis.errorMessage ?? "",
          /Provider detail|Fixture refusal detail/,
        );
      } finally {
        temporary.close();
      }
    });
  }
});
