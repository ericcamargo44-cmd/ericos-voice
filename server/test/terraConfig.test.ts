import assert from "node:assert/strict";
import test from "node:test";

import {
  loadTerraConfig,
  TerraError,
} from "../src/ai/terra/index.js";

test("Terra configuration accepts an explicit model and supported settings", () => {
  assert.deepEqual(loadTerraConfig({
    TERRA_MODEL: "fixture-terra-model",
    TERRA_REASONING_EFFORT: "xhigh",
    TERRA_TIMEOUT_MS: "90000",
    TERRA_MAX_OUTPUT_TOKENS: "6000",
    TERRA_WEB_ENABLED: "true",
    TERRA_MAX_WEB_TOOL_CALLS: "5",
  }), {
    model: "fixture-terra-model",
    reasoningEffort: "xhigh",
    timeoutMs: 90_000,
    maxOutputTokens: 6_000,
    webEnabled: true,
    maxWebToolCalls: 5,
  });
});

test("Terra configuration uses conservative non-model defaults", () => {
  assert.deepEqual(loadTerraConfig({
    TERRA_MODEL: "fixture-terra-model",
  }), {
    model: "fixture-terra-model",
    reasoningEffort: "high",
    timeoutMs: 120_000,
    maxOutputTokens: 8_000,
    webEnabled: false,
    maxWebToolCalls: 4,
  });
});

for (const [name, environment] of [
  ["missing model", {}],
  ["invalid reasoning effort", {
    TERRA_MODEL: "fixture-model",
    TERRA_REASONING_EFFORT: "extreme",
  }],
  ["invalid timeout", {
    TERRA_MODEL: "fixture-model",
    TERRA_TIMEOUT_MS: "180000",
  }],
  ["non-integer timeout", {
    TERRA_MODEL: "fixture-model",
    TERRA_TIMEOUT_MS: "soon",
  }],
  ["invalid output limit", {
    TERRA_MODEL: "fixture-model",
    TERRA_MAX_OUTPUT_TOKENS: "128",
  }],
  ["invalid web switch", {
    TERRA_MODEL: "fixture-model",
    TERRA_WEB_ENABLED: "yes",
  }],
  ["invalid web tool limit", {
    TERRA_MODEL: "fixture-model",
    TERRA_MAX_WEB_TOOL_CALLS: "11",
  }],
  ["non-integer web tool limit", {
    TERRA_MODEL: "fixture-model",
    TERRA_MAX_WEB_TOOL_CALLS: "many",
  }],
] as const) {
  test(`Terra configuration rejects ${name}`, () => {
    assert.throws(
      () => loadTerraConfig(environment),
      (error) => {
        assert.ok(error instanceof TerraError);
        assert.equal(
          error.code,
          "TERRA_CONFIGURATION_ERROR",
        );
        assert.equal(error.shouldFailRun, false);
        return true;
      },
    );
  });
}
