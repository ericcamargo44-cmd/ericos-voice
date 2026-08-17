import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";

import { executeToolDefinition } from "../src/tools/executor.js";
import {
  getRegisteredTool,
  listRegisteredToolDefinitions,
  type ToolDefinition,
} from "../src/tools/registry.js";

const privateMarker = "PRIVATE_FITNESS_VALUE_MUST_NOT_BE_AUDITED";

test("every registered tool has compact input and output audit projections", () => {
  const definitions = listRegisteredToolDefinitions();
  assert.equal(definitions.length, 39);
  for (const definition of definitions) {
    assert.equal(typeof definition.auditInput, "function", `${definition.name} input`);
    assert.equal(typeof definition.auditOutput, "function", `${definition.name} output`);
  }
});

test("legacy workout and project audit projections omit private values and IDs", () => {
  for (const [name, input] of [
    ["save_workout", {
      summary: privateMarker,
      rawTranscript: privateMarker,
      painNotes: privateMarker,
      sorenessNotes: privateMarker,
      exercises: [{ name: privateMarker }],
    }],
    ["create_project", {
      name: privateMarker,
      objective: privateMarker,
      nextAction: privateMarker,
      rawTranscript: privateMarker,
      operationId: "PRIVATE_OPERATION_ID",
    }],
  ] as const) {
    const definition = getRegisteredTool(name)!;
    const projectedInput = definition.auditInput!(input);
    const projectedOutput = definition.auditOutput!({
      id: "PRIVATE_DATABASE_ID",
      summary: privateMarker,
      rawTranscript: privateMarker,
      objective: privateMarker,
    });
    const serialized = JSON.stringify({ projectedInput, projectedOutput });
    assert.doesNotMatch(serialized, /PRIVATE_FITNESS|PRIVATE_OPERATION|PRIVATE_DATABASE/);
  }
});

test("analysis audit outputs omit database IDs and private model content", () => {
  for (const name of [
    "run_deep_analysis",
    "get_recent_analyses",
    "get_analysis",
    "run_fitness_coach_analysis",
  ]) {
    const definition = getRegisteredTool(name)!;
    const projection = definition.auditOutput!({
      ok: true,
      analysisId: "PRIVATE_DATABASE_ID",
      analysisIds: ["PRIVATE_DATABASE_ID"],
      spokenSummary: privateMarker,
      answerMarkdown: privateMarker,
      analyses: [{ analysisId: "PRIVATE_DATABASE_ID" }],
      analysis: {
        analysisId: "PRIVATE_DATABASE_ID",
        status: "succeeded",
      },
    });
    assert.doesNotMatch(
      JSON.stringify(projection),
      /PRIVATE_FITNESS|PRIVATE_DATABASE|spokenSummary|answerMarkdown/,
    );
  }
});

test("generic tool failure audits retain only a bounded code or error class", async () => {
  const records: Array<Record<string, unknown>> = [];
  const definition: ToolDefinition = {
    name: "fixture_failure",
    description: "Deterministic failure fixture.",
    access: "read",
    approvalRequired: false,
    inputSchema: z.object({}).strict(),
    auditInput: () => ({}),
    auditOutput: () => ({}),
    execute: () => {
      throw new Error(privateMarker);
    },
  };

  await assert.rejects(executeToolDefinition(
    definition,
    {},
    "ui",
    ((record: Record<string, unknown>) => records.push(record)) as never,
  ));
  assert.equal(records.length, 1);
  assert.equal(records[0]?.source, "ui");
  assert.equal(records[0]?.errorMessage, "Error");
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE_FITNESS/);
});
