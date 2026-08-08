import assert from "node:assert/strict";
import test from "node:test";

import type OpenAI from "openai";

import {
  OpenAITerraAdapter,
  TerraError,
  type TerraConfig,
  type TerraModelOutput,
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
  parse: (body: unknown, options: unknown) => Promise<unknown>,
) {
  return {
    responses: { parse },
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
    const adapter = new OpenAITerraAdapter(config, {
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
    });

    await assert.rejects(
      adapter.analyze({
        request,
        context,
        signal: new AbortController().signal,
      }),
      (error) => error instanceof TerraError &&
        error.code === "TERRA_REFUSAL",
    );
  });

  await t.test("missing output_parsed", async () => {
    const adapter = new OpenAITerraAdapter(config, {
      client: asClient(async () => ({
        id: "resp_empty",
        model: config.model,
        status: "completed",
        error: null,
        incomplete_details: null,
        output: [],
        output_parsed: null,
      })),
    });

    await assert.rejects(
      adapter.analyze({
        request,
        context,
        signal: new AbortController().signal,
      }),
      (error) => error instanceof TerraError &&
        error.code === "TERRA_INVALID_OUTPUT",
    );
  });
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

test("OpenAI adapter fails required, failed, and unverifiable web research deterministically", async (t) => {
  const fixtures = [
    {
      name: "model claim cannot replace required search evidence",
      webMode: "required" as const,
      output: [],
      outputParsed: {
        ...validOutput,
        usedWeb: true,
        sources: [{
          title: "Model-shaped source",
          url: "https://unverified.example/",
        }],
      },
      code: "TERRA_WEB_REQUIRED_NOT_USED",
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
    },
    {
      name: "completed search has no source title",
      webMode: "auto" as const,
      output: [{
        type: "web_search_call",
        status: "completed",
        action: {
          type: "search",
          sources: [{
            type: "url",
            url: "https://titleless.example/",
          }],
        },
      }],
      code: "TERRA_WEB_FAILED",
    },
    {
      name: "web call budget exceeded",
      webMode: "auto" as const,
      output: Array.from({ length: 5 }, (_, index) => ({
        type: "web_search_call",
        status: "completed",
        action: {
          type: "search",
          sources: [{
            type: "url",
            title: `Fixture source ${index}`,
            url: `https://source${index}.example/`,
          }],
        },
      })),
      code: "TERRA_WEB_FAILED",
    },
  ];

  for (const fixture of fixtures) {
    await t.test(fixture.name, async () => {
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
    });
  }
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
