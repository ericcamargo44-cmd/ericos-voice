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
    TERRA_MAX_WEB_TOOL_CALLS: "4",
    TERRA_DAILY_RUN_LIMIT: "30",
    TERRA_MONTHLY_RUN_LIMIT: "300",
    TERRA_DAILY_WEB_RUN_LIMIT: "6",
    TERRA_MONTHLY_WEB_RUN_LIMIT: "60",
    TERRA_DAILY_TOKEN_LIMIT: "300000",
    TERRA_MONTHLY_TOKEN_LIMIT: "3000000",
    TERRA_DAILY_WEB_TOKEN_LIMIT: "180000",
    TERRA_MONTHLY_WEB_TOKEN_LIMIT: "1200000",
    TERRA_MAX_PERSISTED_SOURCES: "15",
    TERRA_STALE_RUN_MS: "210000",
    TERRA_USAGE_TIME_ZONE: "UTC",
  }), {
    model: "fixture-terra-model",
    reasoningEffort: "xhigh",
    timeoutMs: 90_000,
    maxOutputTokens: 6_000,
    webEnabled: true,
    maxWebToolCalls: 4,
    dailyRunLimit: 30,
    monthlyRunLimit: 300,
    dailyWebRunLimit: 6,
    monthlyWebRunLimit: 60,
    dailyTokenLimit: 300_000,
    monthlyTokenLimit: 3_000_000,
    dailyWebTokenLimit: 180_000,
    monthlyWebTokenLimit: 1_200_000,
    maxPersistedSources: 15,
    staleRunMs: 210_000,
    usageTimeZone: "UTC",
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
    dailyRunLimit: 20,
    monthlyRunLimit: 200,
    dailyWebRunLimit: 5,
    monthlyWebRunLimit: 40,
    dailyTokenLimit: 250_000,
    monthlyTokenLimit: 2_000_000,
    dailyWebTokenLimit: 150_000,
    monthlyWebTokenLimit: 1_000_000,
    maxPersistedSources: 20,
    staleRunMs: 240_000,
    usageTimeZone: "America/New_York",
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
    TERRA_MAX_WEB_TOOL_CALLS: "5",
  }],
  ["non-integer web tool limit", {
    TERRA_MODEL: "fixture-model",
    TERRA_MAX_WEB_TOOL_CALLS: "many",
  }],
  ["non-positive daily run limit", {
    TERRA_MODEL: "fixture-model",
    TERRA_DAILY_RUN_LIMIT: "0",
  }],
  ["web limit above total limit", {
    TERRA_MODEL: "fixture-model",
    TERRA_DAILY_RUN_LIMIT: "4",
    TERRA_DAILY_WEB_RUN_LIMIT: "5",
  }],
  ["token limit above sane maximum", {
    TERRA_MODEL: "fixture-model",
    TERRA_DAILY_TOKEN_LIMIT: "10000001",
  }],
  ["stale threshold at timeout", {
    TERRA_MODEL: "fixture-model",
    TERRA_STALE_RUN_MS: "120000",
  }],
  ["invalid accounting timezone", {
    TERRA_MODEL: "fixture-model",
    TERRA_USAGE_TIME_ZONE: "Not/A_Time_Zone",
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
