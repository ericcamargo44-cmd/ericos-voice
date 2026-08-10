import assert from "node:assert/strict";
import test from "node:test";

import type OpenAI from "openai";
import { z } from "zod";

import {
  OpenAITerraAdapter,
  TerraError,
  hasTerraWebToolCallLimitReached,
  type TerraConfig,
  type TerraModelOutput,
  type TerraWebFailureDiagnostic,
} from "../src/ai/terra/index.js";
import type {
  AssembledContext,
  ContextAnalysisRequest,
} from "../src/analysis/context/types.js";

const config: TerraConfig = {
  model: "fixture-terra-model",
  reasoningEffort: "high",
  timeoutMs: 90_000,
  maxOutputTokens: 6_000,
  webEnabled: false,
  maxWebToolCalls: 4,
};

const request: ContextAnalysisRequest = {
  request: "Compare the fixture projects.",
  analysisType: "comparison",
  domains: ["projects"],
  webMode: "off",
  operationId: "fixture-adapter-operation",
};

const contextPayload = {
  domains: request.domains,
  sections: [
    {
      provider: "projects",
      data: [{
        id: "fixture-project-001",
        name: "Fixture project",
      }],
    },
  ],
  manifest: [
    {
      provider: "projects",
      recordId: "fixture-project-001",
      label: "Fixture project",
    },
  ],
};

const context: AssembledContext = {
  ...contextPayload,
  metadata: {
    recordCount: 1,
    serializedBytes: Buffer.byteLength(
      JSON.stringify(contextPayload),
      "utf8",
    ),
    truncated: false,
    providers: [
      {
        provider: "projects",
        recordCount: 1,
        serializedBytes: 100,
        truncated: false,
      },
    ],
  },
};

const validOutput: TerraModelOutput = {
  title: "Fixture comparison",
  spokenSummary:
    "The fixture project has a clear next action. The available context is intentionally limited.",
  answerMarkdown:
    "# Conclusion\n\nThe fixture project has a defined next action.",
  keyFindings: ["One fixture project was supplied."],
  recommendations: [
    {
      action: "Complete the fixture next action.",
      rationale: "It is the only stored next step supplied.",
    },
  ],
  assumptions: [],
  confidence: "high",
};

function asClient(
  create: (body: unknown, options: unknown) => Promise<unknown>,
) {
  return {
    responses: {
      async create(body: unknown, options: unknown) {
        const fixture = await create(body, options) as Record<
          string,
          unknown
        >;

        if (!("output_parsed" in fixture)) {
          return fixture;
        }

        const {
          output_parsed: outputParsed,
          ...rawResponse
        } = fixture;

        if (outputParsed === null) {
          return rawResponse;
        }

        const structuredText = JSON.stringify(outputParsed);
        const output = Array.isArray(rawResponse.output)
          ? [...rawResponse.output]
          : [];
        let replacedOutputText = false;
        const normalizedOutput = output.map((item) => {
          if (replacedOutputText ||
              typeof item !== "object" || item === null ||
              (item as { type?: unknown }).type !== "message") {
            return item;
          }

          const message = item as {
            content?: unknown[];
          };
          const content = Array.isArray(message.content)
            ? message.content.map((part) => {
                if (replacedOutputText ||
                    typeof part !== "object" || part === null ||
                    (part as { type?: unknown }).type !==
                      "output_text") {
                  return part;
                }

                replacedOutputText = true;
                return {
                  ...part,
                  text: structuredText,
                };
              })
            : [];

          return { ...item, content };
        });

        if (!replacedOutputText) {
          normalizedOutput.push({
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{
              type: "output_text",
              text: structuredText,
              annotations: [],
            }],
          });
        }

        return {
          ...rawResponse,
          output: normalizedOutput,
        };
      },
    },
  } as unknown as Pick<OpenAI, "responses">;
}

test("OpenAI adapter sends one tool-free Responses request with strict structured output", async () => {
  let receivedBody: Record<string, unknown> | undefined;
  let receivedOptions: Record<string, unknown> | undefined;
  const adapter = new OpenAITerraAdapter(config, {
    client: asClient(async (body, options) => {
      receivedBody = body as Record<string, unknown>;
      receivedOptions = options as Record<string, unknown>;

      return {
        id: "resp_fixture_001",
        model: "fixture-terra-model-versioned",
        status: "completed",
        error: null,
        incomplete_details: null,
        output: [],
        output_parsed: validOutput,
        usage: {
          input_tokens: 120,
          output_tokens: 80,
          total_tokens: 200,
          input_tokens_details: {
            cached_tokens: 0,
            cache_write_tokens: 0,
          },
          output_tokens_details: {
            reasoning_tokens: 30,
          },
        },
      };
    }),
  });
  const controller = new AbortController();
  const result = await adapter.analyze({
    request,
    context,
    signal: controller.signal,
  });

  assert.equal(receivedBody?.model, config.model);
  assert.deepEqual(receivedBody?.reasoning, {
    effort: "high",
  });
  assert.equal(receivedBody?.max_output_tokens, 6_000);
  assert.equal(receivedBody?.store, false);
  assert.match(
    String(receivedBody?.instructions),
    /Web research and public-fact lookup are unavailable/,
  );
  assert.equal("tools" in (receivedBody ?? {}), false);
  assert.equal("tool_choice" in (receivedBody ?? {}), false);
  assert.equal("max_tool_calls" in (receivedBody ?? {}), false);
  assert.equal("include" in (receivedBody ?? {}), false);
  assert.equal(
    (receivedOptions as { maxRetries?: number })?.maxRetries,
    0,
  );
  assert.equal(
    (receivedOptions as { timeout?: number })?.timeout,
    90_000,
  );
  assert.equal(
    (receivedOptions as { signal?: AbortSignal })?.signal,
    controller.signal,
  );

  const serializedInput = String(receivedBody?.input);
  assert.match(serializedInput, /USER REQUEST/);
  assert.match(serializedInput, /REQUEST METADATA/);
  assert.match(serializedInput, /LOCAL ERICOS CONTEXT/);
  assert.match(serializedInput, /CONTEXT MANIFEST/);
  assert.doesNotMatch(serializedInput, /rawTranscript/);
  assert.deepEqual(result.usage, {
    inputTokens: 120,
    outputTokens: 80,
    totalTokens: 200,
    reasoningTokens: 30,
  });
  assert.equal(result.model, "fixture-terra-model-versioned");
  assert.equal(result.actualWebUsed, false);
  assert.deepEqual(result.verifiedSources, []);

  const text = receivedBody?.text as {
    format?: {
      type?: string;
      strict?: boolean;
      schema?: Record<string, unknown>;
    };
  };
  assert.equal(text.format?.type, "json_schema");
  assert.equal(text.format?.strict, true);
  assert.equal(
    text.format?.schema?.additionalProperties,
    false,
  );
});

test("OpenAI adapter normalizes refusal and missing parsed output", async (t) => {
  await t.test("refusal", async () => {
    const diagnostics: TerraWebFailureDiagnostic[] = [];
    const adapter = new OpenAITerraAdapter({
      ...config,
      webEnabled: true,
    }, {
      client: asClient(async () => ({
        id: "resp_refusal",
        model: config.model,
        status: "completed",
        error: null,
        incomplete_details: null,
        output: [
          {
            type: "message",
            content: [
              {
                type: "refusal",
                refusal: "Fixture refusal detail.",
              },
            ],
          },
        ],
        output_parsed: null,
      })),
      diagnosticLogger: (diagnostic) => {
        diagnostics.push(diagnostic);
      },
    });

    await assert.rejects(
      adapter.analyze({
        request: { ...request, webMode: "required" },
        context,
        signal: new AbortController().signal,
      }),
      (error) => error instanceof TerraError &&
        error.code === "TERRA_REFUSAL",
    );

    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]?.failureStage, "model_refusal");
    assert.equal(diagnostics[0]?.refusalPresent, true);
    assert.equal(
      diagnostics[0]?.structuredValidationFailureKind,
      "none",
    );
  });

  await t.test("returned response missing final structured output", async () => {
    const diagnostics: TerraWebFailureDiagnostic[] = [];
    const adapter = new OpenAITerraAdapter({
      ...config,
      webEnabled: true,
    }, {
      client: asClient(async () => ({
        id: "resp_empty",
        model: config.model,
        status: "completed",
        error: null,
        incomplete_details: null,
        output: [],
        output_parsed: null,
      })),
      diagnosticLogger: (diagnostic) => {
        diagnostics.push(diagnostic);
      },
    });

    await assert.rejects(
      adapter.analyze({
        request: { ...request, webMode: "required" },
        context,
        signal: new AbortController().signal,
      }),
      (error) => error instanceof TerraError &&
        error.code === "TERRA_INVALID_OUTPUT",
    );

    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]?.sdkCallReturnedResponse, true);
    assert.equal(diagnostics[0]?.sdkParseThrew, false);
    assert.equal(diagnostics[0]?.responseStatus, "completed");
    assert.equal(diagnostics[0]?.responseOutputItemCount, 0);
    assert.equal(diagnostics[0]?.outputTextPresent, false);
    assert.equal(diagnostics[0]?.outputParsedPresent, false);
    assert.equal(
      diagnostics[0]?.structuredValidationFailureKind,
      "missing_parsed_output",
    );
  });
});

test("OpenAI adapter distinguishes SDK parse failure before a Response is returned", async () => {
  const diagnostics: TerraWebFailureDiagnostic[] = [];
  const adapter = new OpenAITerraAdapter({
    ...config,
    webEnabled: true,
  }, {
    client: asClient(async () => {
      z.object({ title: z.string() }).parse({
        title: 42,
      });
      throw new Error("unreachable");
    }),
    diagnosticLogger: (diagnostic) => {
      diagnostics.push(diagnostic);
    },
  });

  await assert.rejects(
    adapter.analyze({
      request: { ...request, webMode: "required" },
      context,
      signal: new AbortController().signal,
    }),
    (error) => error instanceof TerraError &&
      error.code === "TERRA_INVALID_OUTPUT",
  );

  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0]?.sdkCallReturnedResponse, false);
  assert.equal(diagnostics[0]?.sdkParseThrew, true);
  assert.equal(diagnostics[0]?.responseStatus, "unknown");
  assert.equal(
    diagnostics[0]?.structuredValidationFailureKind,
    "sdk_parse_threw",
  );
  assert.deepEqual(
    diagnostics[0]?.structuredValidationIssuePaths,
    ["title"],
  );
  assert.deepEqual(
    diagnostics[0]?.structuredValidationIssueCodes,
    ["invalid_type"],
  );
});

test("OpenAI adapter reports returned raw response structure without logging invalid values", async () => {
  const diagnostics: TerraWebFailureDiagnostic[] = [];
  const privateInvalidValue = "PRIVATE_INVALID_CONFIDENCE";
  const adapter = new OpenAITerraAdapter({
    ...config,
    webEnabled: true,
  }, {
    client: asClient(async () => ({
      id: "resp_invalid_application_schema",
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
            url: "https://private-diagnostic.example/source",
          }],
        },
      }, {
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{
          type: "output_text",
          text: JSON.stringify({
            ...validOutput,
            confidence: privateInvalidValue,
          }),
          annotations: [],
        }],
      }],
    })),
    diagnosticLogger: (diagnostic) => {
      diagnostics.push(diagnostic);
    },
  });

  await assert.rejects(
    adapter.analyze({
      request: { ...request, webMode: "required" },
      context,
      signal: new AbortController().signal,
    }),
    (error) => error instanceof TerraError &&
      error.code === "TERRA_INVALID_OUTPUT",
  );

  assert.equal(diagnostics.length, 1);
  const diagnostic = diagnostics[0]!;
  assert.equal(diagnostic.sdkCallReturnedResponse, true);
  assert.equal(diagnostic.sdkParseThrew, false);
  assert.equal(diagnostic.responseStatus, "completed");
  assert.equal(diagnostic.responseOutputItemCount, 2);
  assert.equal(diagnostic.outputTextPresent, true);
  assert.equal(diagnostic.outputParsedPresent, false);
  assert.equal(diagnostic.refusalPresent, false);
  assert.equal(diagnostic.assistantMessageCount, 1);
  assert.equal(diagnostic.webSearchCallCount, 1);
  assert.equal(diagnostic.completedWebSearchCallCount, 1);
  assert.equal(
    diagnostic.structuredValidationFailureKind,
    "schema_validation",
  );
  assert.deepEqual(
    diagnostic.structuredValidationIssuePaths,
    ["confidence"],
  );
  assert.deepEqual(
    diagnostic.structuredValidationIssueCodes,
    ["invalid_value"],
  );

  const diagnosticJson = JSON.stringify(diagnostic);
  assert.doesNotMatch(diagnosticJson, /PRIVATE_|https:\/\//);
});

test("OpenAI adapter distinguishes malformed JSON from schema validation", async () => {
  const diagnostics: TerraWebFailureDiagnostic[] = [];
  const adapter = new OpenAITerraAdapter({
    ...config,
    webEnabled: true,
  }, {
    client: asClient(async () => ({
      id: "resp_invalid_json",
      model: config.model,
      status: "completed",
      error: null,
      incomplete_details: null,
      output: [{
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{
          type: "output_text",
          text: "{PRIVATE_MALFORMED_JSON",
          annotations: [],
        }],
      }],
    })),
    diagnosticLogger: (diagnostic) => {
      diagnostics.push(diagnostic);
    },
  });

  await assert.rejects(
    adapter.analyze({
      request: { ...request, webMode: "required" },
      context,
      signal: new AbortController().signal,
    }),
    (error) => error instanceof TerraError &&
      error.code === "TERRA_INVALID_OUTPUT",
  );

  assert.equal(
    diagnostics[0]?.structuredValidationFailureKind,
    "json_syntax",
  );
  assert.deepEqual(
    diagnostics[0]?.structuredValidationIssueCodes,
    ["invalid_json"],
  );
  assert.doesNotMatch(
    JSON.stringify(diagnostics[0]),
    /PRIVATE_MALFORMED_JSON/,
  );
});

test("OpenAI adapter reports incomplete responses and preserved hosted-tool counts", async () => {
  const diagnostics: TerraWebFailureDiagnostic[] = [];
  const output = Array.from({ length: 4 }, () => ({
    type: "web_search_call",
    status: "completed",
    action: { type: "search", sources: [] },
  }));
  const adapter = new OpenAITerraAdapter({
    ...config,
    webEnabled: true,
  }, {
    client: asClient(async () => ({
      id: "resp_incomplete_after_tool_budget",
      model: config.model,
      status: "incomplete",
      error: null,
      incomplete_details: {
        reason: "max_output_tokens",
      },
      output,
    })),
    diagnosticLogger: (diagnostic) => {
      diagnostics.push(diagnostic);
    },
  });

  await assert.rejects(
    adapter.analyze({
      request: { ...request, webMode: "required" },
      context,
      signal: new AbortController().signal,
    }),
    (error) => error instanceof TerraError &&
      error.code === "TERRA_MODEL_ERROR",
  );

  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0]?.failureStage, "response_incomplete");
  assert.equal(diagnostics[0]?.responseStatus, "incomplete");
  assert.equal(
    diagnostics[0]?.responseIncompleteReason,
    "max_output_tokens",
  );
  assert.equal(diagnostics[0]?.webSearchCallCount, 4);
  assert.equal(diagnostics[0]?.completedWebSearchCallCount, 4);
  assert.equal(diagnostics[0]?.maxToolCallsReached, true);
  assert.equal(diagnostics[0]?.outputParsedPresent, false);
});

test("OpenAI adapter exposes only bounded web search in auto mode and accepts no-search completion", async () => {
  let receivedBody: Record<string, unknown> | undefined;
  const adapter = new OpenAITerraAdapter({
    ...config,
    webEnabled: true,
    maxWebToolCalls: 3,
  }, {
    client: asClient(async (body) => {
      receivedBody = body as Record<string, unknown>;

      return {
        id: "resp_auto_no_search",
        model: config.model,
        status: "completed",
        error: null,
        incomplete_details: null,
        output: [],
        output_parsed: validOutput,
      };
    }),
  });

  const result = await adapter.analyze({
    request: { ...request, webMode: "auto" },
    context,
    signal: new AbortController().signal,
  });

  assert.deepEqual(receivedBody?.tools, [{
    type: "web_search",
    search_context_size: "medium",
  }]);
  assert.equal(receivedBody?.tool_choice, "auto");
  assert.equal(receivedBody?.max_tool_calls, 3);
  assert.deepEqual(receivedBody?.include, [
    "web_search_call.action.sources",
  ]);
  assert.match(
    String(receivedBody?.instructions),
    /Use it only when current or external public information materially improves/,
  );
  assert.equal(result.actualWebUsed, false);
  assert.deepEqual(result.verifiedSources, []);
});

test("OpenAI adapter derives required web use and verified sources from response evidence", async () => {
  let receivedBody: Record<string, unknown> | undefined;
  const adapter = new OpenAITerraAdapter({
    ...config,
    webEnabled: true,
  }, {
    client: asClient(async (body) => {
      receivedBody = body as Record<string, unknown>;

      return {
        id: "resp_required_search",
        model: config.model,
        status: "completed",
        error: null,
        incomplete_details: null,
        output: [
          {
            type: "web_search_call",
            status: "completed",
            action: {
              type: "search",
              sources: [{
                type: "url",
                url: "https://source.example/report",
              }],
            },
          },
          {
            type: "message",
            content: [{
              type: "output_text",
              text: "Fixture current fact.[1]",
              annotations: [{
                type: "url_citation",
                title: "Fixture source",
                url: "https://source.example/report",
                start_index: 21,
                end_index: 24,
              }],
            }],
          },
        ],
        output_parsed: validOutput,
      };
    }),
  });

  const result = await adapter.analyze({
    request: { ...request, webMode: "required" },
    context,
    signal: new AbortController().signal,
  });

  assert.equal(receivedBody?.tool_choice, "required");
  assert.equal(result.actualWebUsed, true);
  assert.deepEqual(result.verifiedSources, [{
    title: "Fixture source",
    url: "https://source.example/report",
    domain: "source.example",
  }]);
});

test("OpenAI adapter accepts titleless completed web metadata with a domain label", async () => {
  const adapter = new OpenAITerraAdapter({
    ...config,
    webEnabled: true,
  }, {
    client: asClient(async () => ({
      id: "resp_titleless_required_search",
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
            url: "https://titleless.example/report#details",
          }],
        },
      }],
      output_parsed: validOutput,
    })),
  });

  const result = await adapter.analyze({
    request: { ...request, webMode: "required" },
    context,
    signal: new AbortController().signal,
  });

  assert.equal(result.actualWebUsed, true);
  assert.deepEqual(result.verifiedSources, [{
    title: "titleless.example",
    url: "https://titleless.example/report",
    domain: "titleless.example",
  }]);
});

test("OpenAI adapter accepts the live 5 observed and 4 completed cap shape", async () => {
  const diagnostics: TerraWebFailureDiagnostic[] = [];
  let receivedBody: Record<string, unknown> | undefined;
  const completedCalls = Array.from({ length: 4 }, (_, index) => ({
    type: "web_search_call",
    status: "completed",
    action: {
      type: "search",
      sources: [{
        type: "url",
        title: `Fixture source ${index + 1}`,
        url: `https://live-shape-${index + 1}.example/report`,
      }],
    },
  }));
  const adapter = new OpenAITerraAdapter({
    ...config,
    webEnabled: true,
  }, {
    client: asClient(async (body) => {
      receivedBody = body as Record<string, unknown>;

      return {
        id: "resp_live_cap_shape",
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
              text: "fixture replaced by strict structured JSON",
              annotations: [{
                type: "url_citation",
                title: "Fixture source 1",
                url: "https://live-shape-1.example/report",
              }],
            }],
          },
        ],
        output_parsed: validOutput,
      };
    }),
    diagnosticLogger: (diagnostic) => {
      diagnostics.push(diagnostic);
    },
  });

  const result = await adapter.analyze({
    request: { ...request, webMode: "required" },
    context,
    signal: new AbortController().signal,
  });

  assert.equal(receivedBody?.max_tool_calls, 4);
  assert.equal(result.actualWebUsed, true);
  assert.equal(result.verifiedSources.length, 4);
  assert.equal(result.webDiagnostics?.webSearchCallCount, 5);
  assert.equal(
    result.webDiagnostics?.completedWebSearchCallCount,
    4,
  );
  assert.equal(result.webDiagnostics?.failedWebSearchCallCount, 0);
  assert.equal(
    result.webDiagnostics?.nonCompletedWebSearchCallCount,
    1,
  );
  assert.equal(result.webDiagnostics?.searchingWebSearchCallCount, 1);
  assert.equal(result.webDiagnostics?.urlCitationCount, 1);
  assert.equal(result.webDiagnostics?.verifiedSourceCount, 4);
  assert.equal(
    hasTerraWebToolCallLimitReached(
      result.webDiagnostics!,
      config.maxWebToolCalls,
    ),
    true,
  );
  assert.deepEqual(diagnostics, []);
});

test("OpenAI adapter still rejects cap-shaped responses without completed research or trusted sources", async (t) => {
  const fixtures = [
    {
      name: "zero completed calls",
      output: Array.from({ length: 4 }, () => ({
        type: "web_search_call",
        status: "in_progress",
        action: { type: "search", sources: [] },
      })),
      code: "TERRA_WEB_FAILED",
      failureStage: "no_completed_web_call",
    },
    {
      name: "completed calls without verified sources",
      output: Array.from({ length: 4 }, () => ({
        type: "web_search_call",
        status: "completed",
        action: { type: "search", sources: [] },
      })),
      code: "TERRA_WEB_FAILED",
      failureStage: "no_verified_sources",
    },
  ] as const;

  for (const fixture of fixtures) {
    await t.test(fixture.name, async () => {
      const diagnostics: TerraWebFailureDiagnostic[] = [];
      const adapter = new OpenAITerraAdapter({
        ...config,
        webEnabled: true,
      }, {
        client: asClient(async () => ({
          id: `resp_cap_${fixture.name}`,
          model: config.model,
          status: "completed",
          error: null,
          incomplete_details: null,
          output: fixture.output,
          output_parsed: validOutput,
        })),
        diagnosticLogger: (diagnostic) => {
          diagnostics.push(diagnostic);
        },
      });

      await assert.rejects(
        adapter.analyze({
          request: { ...request, webMode: "required" },
          context,
          signal: new AbortController().signal,
        }),
        (error) => error instanceof TerraError &&
          error.code === fixture.code,
      );

      assert.equal(diagnostics.length, 1);
      assert.equal(
        diagnostics[0]?.failureStage,
        fixture.failureStage,
      );
      assert.equal(diagnostics[0]?.maxToolCallsReached, true);
      assert.equal(diagnostics[0]?.outputParsedPresent, true);
    });
  }
});

test("OpenAI adapter fails required, failed, and unverifiable web research deterministically", async (t) => {
  const fixtures = [
    {
      name: "model claim cannot replace required search evidence",
      webMode: "required" as const,
      output: [],
      outputParsed: validOutput,
      code: "TERRA_WEB_REQUIRED_NOT_USED",
      failureStage: "no_web_call",
    },
    {
      name: "web call failed",
      webMode: "auto" as const,
      output: [{
        type: "web_search_call",
        status: "failed",
        action: { type: "search" },
      }],
      code: "TERRA_WEB_FAILED",
      failureStage: "web_call_failed",
    },
    {
      name: "completed research does not hide a provider failure",
      webMode: "auto" as const,
      output: [{
        type: "web_search_call",
        status: "completed",
        action: {
          type: "search",
          sources: [{
            type: "url",
            url: "https://completed-before-failure.example/report",
          }],
        },
      }, {
        type: "web_search_call",
        status: "failed",
        action: { type: "search" },
      }],
      code: "TERRA_WEB_FAILED",
      failureStage: "web_call_failed",
    },
    {
      name: "web call never completed",
      webMode: "auto" as const,
      output: [{
        type: "web_search_call",
        status: "in_progress",
        action: { type: "search" },
      }],
      code: "TERRA_WEB_FAILED",
      failureStage: "no_completed_web_call",
    },
    {
      name: "completed search has no valid source URL",
      webMode: "auto" as const,
      output: [{
        type: "web_search_call",
        status: "completed",
        action: {
          type: "search",
          sources: [{
            type: "url",
            url: "not a valid URL",
          }],
        },
      }],
      code: "TERRA_WEB_FAILED",
      failureStage: "no_verified_sources",
    },
  ];

  for (const fixture of fixtures) {
    await t.test(fixture.name, async () => {
      const diagnostics: TerraWebFailureDiagnostic[] = [];
      const adapter = new OpenAITerraAdapter({
        ...config,
        webEnabled: true,
      }, {
        client: asClient(async () => ({
          id: `resp_${fixture.name}`,
          model: config.model,
          status: "completed",
          error: null,
          incomplete_details: null,
          output: fixture.output,
          output_parsed:
            "outputParsed" in fixture
              ? fixture.outputParsed
              : validOutput,
        })),
        diagnosticLogger: (diagnostic) => {
          diagnostics.push(diagnostic);
        },
      });

      await assert.rejects(
        adapter.analyze({
          request: {
            ...request,
            webMode: fixture.webMode,
          },
          context,
          signal: new AbortController().signal,
        }),
        (error) => error instanceof TerraError &&
          error.code === fixture.code,
      );

      assert.equal(diagnostics.length, 1);
      assert.equal(
        diagnostics[0]?.failureStage,
        fixture.failureStage,
      );
      assert.equal(
        diagnostics[0]?.webSearchCallCount,
        fixture.output.length,
      );
      assert.equal(
        diagnostics[0]?.maxToolCallsConfigured,
        4,
      );
      assert.equal(
        diagnostics[0]?.maxToolCallsReached,
        fixture.output.length >= 4,
      );
      assert.equal(
        diagnostics[0]?.sdkCallReturnedResponse,
        true,
      );
      assert.equal(
        diagnostics[0]?.outputParsedPresent,
        true,
      );
      assert.equal(
        diagnostics[0]?.structuredValidationFailureKind,
        "none",
      );

      const diagnosticJson = JSON.stringify(diagnostics[0]);
      assert.doesNotMatch(
        diagnosticJson,
        /Compare the fixture projects|Fixture project|output_parsed|not a valid URL|https:\/\//,
      );
    });
  }
});

test("OpenAI adapter identifies structured-output failure after the hosted-tool cap is reached", async () => {
  const diagnostics: TerraWebFailureDiagnostic[] = [];
  const output = Array.from({ length: 4 }, (_, index) => ({
    type: "web_search_call",
    status: "completed",
    action: {
      type: index === 0
        ? "search"
        : index === 1
          ? "open_page"
          : "find_in_page",
      sources: index === 0
        ? [{
            type: "url",
            url: "https://diagnostic.example/source",
          }]
        : undefined,
    },
  }));
  const adapter = new OpenAITerraAdapter({
    ...config,
    webEnabled: true,
  }, {
    client: asClient(async () => ({
      id: "resp_tool_cap_without_structured_output",
      model: config.model,
      status: "completed",
      error: null,
      incomplete_details: null,
      output,
      output_parsed: null,
    })),
    diagnosticLogger: (diagnostic) => {
      diagnostics.push(diagnostic);
    },
  });

  await assert.rejects(
    adapter.analyze({
      request: { ...request, webMode: "required" },
      context,
      signal: new AbortController().signal,
    }),
    (error) => error instanceof TerraError &&
      error.code === "TERRA_INVALID_OUTPUT",
  );

  assert.deepEqual(diagnostics, [{
    event: "terra_web_failure",
    failureStage: "structured_output",
    errorCode: "TERRA_INVALID_OUTPUT",
    webMode: "required",
    responseStatus: "completed",
    sdkCallReturnedResponse: true,
    sdkParseThrew: false,
    responseOutputItemCount: 4,
    outputParsedPresent: false,
    outputTextPresent: false,
    refusalPresent: false,
    assistantMessageCount: 0,
    responseIncompleteReason: null,
    structuredValidationFailureKind:
      "missing_parsed_output",
    structuredValidationIssuePaths: [],
    structuredValidationIssueCodes: [],
    webSearchCallCount: 4,
    completedWebSearchCallCount: 4,
    failedWebSearchCallCount: 0,
    nonCompletedWebSearchCallCount: 0,
    inProgressWebSearchCallCount: 0,
    searchingWebSearchCallCount: 0,
    unknownStatusWebSearchCallCount: 0,
    searchActionCount: 1,
    openPageActionCount: 1,
    findInPageActionCount: 2,
    rawWebSourceCount: 1,
    urlCitationCount: 0,
    verifiedSourceCount: 1,
    rejectedSourceCount: 0,
    duplicateSourceCount: 0,
    maxToolCallsConfigured: 4,
    maxToolCallsReached: true,
  }]);
});

test("OpenAI adapter blocks enabled web modes before any request when the safety switch is off", async () => {
  let calls = 0;
  const adapter = new OpenAITerraAdapter(config, {
    client: asClient(async () => {
      calls += 1;
      throw new Error("must not be called");
    }),
  });

  await assert.rejects(
    adapter.analyze({
      request: { ...request, webMode: "auto" },
      context,
      signal: new AbortController().signal,
    }),
    (error) => error instanceof TerraError &&
      error.code === "TERRA_WEB_DISABLED",
  );
  assert.equal(calls, 0);
});
