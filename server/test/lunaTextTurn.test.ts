import assert from "node:assert/strict";
import test from "node:test";

import { z } from "zod";

import {
  createLunaTextTurnService,
  lunaTextInputSchema,
} from "../src/luna/textTurn.js";
import type { ToolDefinition } from "../src/tools/registry.js";

function fakeClient(outputs: Array<Record<string, unknown>>, requests: unknown[]) {
  return {
    responses: {
      create: async (request: unknown) => {
        requests.push(request);
        const output = outputs.shift();
        if (!output) throw new Error("Unexpected fake request.");
        return output;
      },
    },
  } as never;
}

test("text input accepts only bounded natural language", () => {
  assert.equal(lunaTextInputSchema.safeParse({ text: "Hello" }).success, true);
  assert.equal(lunaTextInputSchema.safeParse({ text: "   " }).success, false);
  assert.equal(lunaTextInputSchema.safeParse({ text: "x".repeat(4_001) }).success, false);
  assert.equal(lunaTextInputSchema.safeParse({
    text: "Hello", model: "provider-model", tools: [], web: true,
  }).success, false);
});

test("direct typed conversation is store-free and server-model controlled", async () => {
  const requests: unknown[] = [];
  const diagnostics: unknown[] = [];
  const times = [1_000, 1_025];
  const run = createLunaTextTurnService({
    client: fakeClient([{
      output: [{ type: "message", role: "assistant", content: [] }],
      output_text: "A concise fixture answer.",
      usage: { input_tokens: 12, output_tokens: 7, total_tokens: 19 },
    }], requests),
    model: "fixture-luna",
    tools: [],
    now: () => times.shift()!,
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  });

  assert.deepEqual(await run({ text: "Explain the fixture." }), {
    reply: "A concise fixture answer.", skill: "General",
  });
  assert.equal((requests[0] as Record<string, unknown>).model, "fixture-luna");
  assert.equal((requests[0] as Record<string, unknown>).store, false);
  assert.deepEqual((requests[0] as Record<string, unknown>).input, [
    { role: "user", content: "Explain the fixture." },
  ]);
  assert.deepEqual(diagnostics, [{
    outcome: "succeeded",
    model: "fixture-luna",
    modelRequestCount: 1,
    toolNames: [],
    durationMs: 25,
    inputTokens: 12,
    outputTokens: 7,
    totalTokens: 19,
  }]);
});

test("provider failures emit only privacy-safe text diagnostics", async () => {
  const diagnostics: unknown[] = [];
  const providerError = Object.assign(new Error("private provider detail"), {
    status: 400,
    code: "invalid_request",
    type: "invalid_request_error",
  });
  const run = createLunaTextTurnService({
    client: {
      responses: { create: async () => { throw providerError; } },
    } as never,
    model: "fixture-luna",
    tools: [],
    now: (() => { const values = [10, 18]; return () => values.shift()!; })(),
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  });

  await assert.rejects(run({ text: "Private fixture request." }), providerError);
  assert.deepEqual(diagnostics, [{
    outcome: "failed",
    model: "fixture-luna",
    modelRequestCount: 1,
    toolNames: [],
    durationMs: 8,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    errorName: "Error",
    errorStatus: 400,
    errorCode: "invalid_request",
    errorType: "invalid_request_error",
  }]);
  assert.equal(JSON.stringify(diagnostics).includes("private provider detail"), false);
  assert.equal(JSON.stringify(diagnostics).includes("Private fixture request"), false);
});

test("typed tool loop replays output, injects operation IDs, and returns no raw tool data", async () => {
  const requests: unknown[] = [];
  const executions: Array<{ name: string; input: unknown; source: string }> = [];
  const diagnostics: Array<{ toolNames: string[]; modelRequestCount: number }> = [];
  const tool: ToolDefinition = {
    name: "start_workout_session",
    description: "Fixture write.",
    access: "write",
    approvalRequired: false,
    inputSchema: z.object({
      operationId: z.string().min(1),
      workoutType: z.literal("push"),
    }).strict(),
    execute: () => undefined,
  };
  const functionCall = {
    type: "function_call", id: "item-1", call_id: "call-1",
    name: "start_workout_session", arguments: JSON.stringify({
      workoutType: "push", operationId: "model-controlled-operation",
    }),
  };
  const run = createLunaTextTurnService({
    client: fakeClient([
      { output: [functionCall], output_text: "" },
      { output: [{ type: "message", role: "assistant", content: [] }], output_text: "Workout started." },
    ], requests),
    model: "fixture-luna",
    tools: [tool],
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    createOperationId: () => "text:fixture-operation",
    executeTool: (async (name: string, input: unknown, source: string) => {
      executions.push({ name, input, source });
      return {
        tool: name, access: "write", approvalRequired: false,
        result: { ok: true, privateFixture: "never returned to the browser" },
      };
    }) as never,
  });

  const result = await run({ text: "Start a push workout." });
  assert.deepEqual(result, { reply: "Workout started.", skill: "Workout Coach" });
  assert.deepEqual(executions, [{
    name: "start_workout_session",
    input: { operationId: "text:fixture-operation", workoutType: "push" },
    source: "text",
  }]);
  const secondInput = (requests[1] as { input: Array<Record<string, unknown>> }).input;
  assert.equal(secondInput.some((item) => item.type === "function_call"), true);
  assert.equal(secondInput.some((item) => item.type === "function_call_output" &&
    String(item.output).includes("privateFixture")), true);
  assert.equal(JSON.stringify(result).includes("privateFixture"), false);
  assert.deepEqual(diagnostics.map(({ toolNames, modelRequestCount }) => ({
    toolNames, modelRequestCount,
  })), [{ toolNames: ["start_workout_session"], modelRequestCount: 2 }]);
});
