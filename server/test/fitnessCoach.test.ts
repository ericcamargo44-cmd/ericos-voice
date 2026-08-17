import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import type OpenAI from "openai";
import { eq } from "drizzle-orm";

import {
  loadTerraConfig,
  OpenAITerraAdapter,
  TerraError,
  type TerraModelAdapter,
} from "../src/ai/terra/index.js";
import type {
  AssembledContext,
} from "../src/analysis/context/types.js";
import {
  getAnalysisByOperationId,
} from "../src/db/analysisRepository.js";
import {
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
  workoutTemplates,
} from "../src/db/schema.js";
import {
  addTemplateExercise,
  archiveWorkoutTemplate,
  createWorkoutTemplate,
  FitnessCoachContextAssembler,
  fitnessCoachContextBundleSchema,
  fitnessCoachModelOutputSchema,
  fitnessCoachRequestSchema,
  fitnessCoachTerraProfile,
  FitnessCoachService,
  resolveExerciseIdentity,
  serializeFitnessCoachRequest,
  setTemplateProgressionPolicy,
  updateWorkoutTemplate,
  type FitnessCoachMode,
} from "../src/fitness/index.js";
import {
  createFitnessCoachToolDefinitions,
} from "../src/tools/fitnessCoachTools.js";
import {
  executeToolDefinition,
  type ToolAuditWriter,
} from "../src/tools/executor.js";
import {
  createTemporaryAnalysisDatabase,
  type TemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

const now = new Date("2026-08-16T12:00:00.000Z");
const target = {
  setType: "working" as const,
  sets: 3,
  repsMin: 8,
  repsMax: 10,
  weight: 75,
  weightUnit: "lb" as const,
};

const validFitnessOutput = fitnessCoachModelOutputSchema.parse({
  mode: "PLATEAU_ANALYSIS",
  headline: "Hold the current load",
  summary: "The matching attempts support holding the current load while collecting another clean attempt.",
  findings: [{
    finding: "The latest matching working set was 75 pounds for 8 reps.",
    evidenceLabels: ["Push A — 2026-08-12"],
    confidence: "high",
  }],
  recommendations: [{
    recommendation: "Repeat the current target.",
    rationale: "The deterministic progression state is HOLD.",
    priority: "high",
    requiresExplicitUserAction: true,
  }],
  cautions: ["This is training guidance, not medical clearance."],
  unknowns: ["RPE was not recorded."],
  confidence: "medium",
});

function createTemplateFixture(
  temporary: TemporaryAnalysisDatabase,
  name = "Push A",
  exerciseName = "Incline Fixture Press",
) {
  createWorkoutTemplate({
    operationId: `create-${name.replaceAll(" ", "-").toLowerCase()}`,
    name,
    workoutType: "push",
    notes: "PRIVATE_TEMPLATE_NOTE_SENTINEL",
  }, temporary.database, now);
  addTemplateExercise({
    operationId: `add-${name.replaceAll(" ", "-").toLowerCase()}-${exerciseName.replaceAll(" ", "-").toLowerCase()}`,
    templateName: name,
    exerciseName,
    plannedTarget: target,
    notes: "PRIVATE_EXERCISE_NOTE_SENTINEL",
    confirmExerciseCreation: true,
  }, temporary.database, now);
  setTemplateProgressionPolicy({
    operationId: `policy-${name.replaceAll(" ", "-").toLowerCase()}`,
    templateName: name,
    exerciseName,
    progressionPolicy: {
      strategy: "double_progression",
      loadIncrement: 5,
    },
  }, temporary.database, now);
}

function insertSession(
  temporary: TemporaryAnalysisDatabase,
  input: {
    templateName: string;
    exerciseName: string;
    performedAt: Date;
    status?: "completed" | "in_progress";
    reps?: number;
    weight?: number;
    readiness?: number | null;
    energyBefore?: number | null;
    energyAfter?: number | null;
    sleepQuality?: number | null;
    sorenessLevel?: number | null;
    painLevel?: number | null;
  },
) {
  const template = temporary.database.select().from(workoutTemplates)
    .where(eq(workoutTemplates.normalizedName,
      input.templateName.toLowerCase()))
    .all()[0];
  const exercise = resolveExerciseIdentity(
    input.exerciseName,
    temporary.database,
  );
  assert.ok(template);
  assert.ok(exercise);
  const sessionId = randomUUID();
  const workoutExerciseId = randomUUID();
  const suffix = sessionId.slice(0, 8);

  temporary.database.insert(workoutSessions).values({
    id: sessionId,
    operationId: `session-${suffix}`,
    sourceTemplateId: template.id,
    performedAt: input.performedAt,
    workoutType: "push",
    sessionName: input.templateName,
    status: input.status ?? "completed",
    readiness: input.readiness ?? null,
    energyBefore: input.energyBefore ?? null,
    energyAfter: input.energyAfter ?? null,
    sleepQuality: input.sleepQuality ?? null,
    sorenessLevel: input.sorenessLevel ?? null,
    painLevel: input.painLevel ?? null,
    sorenessNotes: "PRIVATE_SORENESS_NOTE_SENTINEL",
    painNotes: "PRIVATE_PAIN_NOTE_SENTINEL",
    recoveryNotes: "PRIVATE_RECOVERY_NOTE_SENTINEL",
    notes: "PRIVATE_WORKOUT_NOTE_SENTINEL",
    source: "fixture",
    completedAt: input.status === "in_progress" ? null : input.performedAt,
    createdAt: input.performedAt,
    updatedAt: input.performedAt,
  }).run();
  temporary.database.insert(workoutSessionExercises).values({
    id: workoutExerciseId,
    operationId: `exercise-${suffix}`,
    workoutSessionId: sessionId,
    exerciseId: exercise.id,
    displayName: exercise.canonicalName,
    exerciseOrder: 1,
    plannedTarget: target,
    notes: "PRIVATE_SESSION_EXERCISE_NOTE_SENTINEL",
    createdAt: input.performedAt,
    updatedAt: input.performedAt,
  }).run();
  temporary.database.insert(workoutSets).values(
    [1, 2, 3].map((setOrder) => ({
      id: randomUUID(),
      operationId: `set-${suffix}-${setOrder}`,
      workoutExerciseId,
      setOrder,
      setType: "working" as const,
      status: "completed" as const,
      reps: input.reps ?? 8,
      weight: input.weight ?? 75,
      weightUnit: "lb" as const,
      rpe: null,
      rir: null,
      notes: "PRIVATE_SET_NOTE_SENTINEL",
      createdAt: input.performedAt,
      updatedAt: input.performedAt,
    })),
  ).run();

  return { sessionId, templateId: template.id, exerciseId: exercise.id };
}

async function assemble(
  temporary: TemporaryAnalysisDatabase,
  input: {
    mode: FitnessCoachMode;
    question?: string;
    templateName?: string;
    exerciseName?: string;
    historyLimit?: number;
  },
) {
  return new FitnessCoachContextAssembler(temporary.database).assemble({
    question: input.question ?? "Review the deterministic fixture.",
    operationId: `coach-${randomUUID()}`,
    ...input,
  });
}

function bundle(context: AssembledContext) {
  return fitnessCoachContextBundleSchema.parse(
    context.sections[0]?.data[0],
  );
}

test("Fitness Coach request contract is strict and mode-specific", () => {
  assert.equal(fitnessCoachRequestSchema.safeParse({
    question: "Why has incline stalled?",
    mode: "PLATEAU_ANALYSIS",
    exerciseName: "Incline Fixture Press",
    operationId: "fitness-contract-1",
  }).success, true);
  assert.equal(fitnessCoachRequestSchema.safeParse({
    question: "Review Push A.",
    mode: "PROGRAM_REVIEW",
    operationId: "fitness-contract-2",
  }).success, false);
  assert.equal(fitnessCoachRequestSchema.safeParse({
    question: "Review Push A.",
    mode: "PROGRAM_REVIEW",
    templateName: "Push A",
    webMode: "auto",
    rawContext: {},
    model: "forbidden",
    operationId: "fitness-contract-3",
  }).success, false);
});

test("session coaching includes active plan, recovery, progression, and only same-lineage history", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    createTemplateFixture(temporary);
    createTemplateFixture(temporary, "Push B");
    insertSession(temporary, {
      templateName: "Push A",
      exerciseName: "Incline Fixture Press",
      performedAt: new Date("2026-08-12T12:00:00.000Z"),
    });
    insertSession(temporary, {
      templateName: "Push B",
      exerciseName: "Incline Fixture Press",
      performedAt: new Date("2026-08-13T12:00:00.000Z"),
      weight: 999,
    });
    insertSession(temporary, {
      templateName: "Push A",
      exerciseName: "Incline Fixture Press",
      performedAt: now,
      status: "in_progress",
      readiness: 6,
      energyBefore: 5,
      sleepQuality: 4,
      sorenessLevel: 3,
      painLevel: 0,
    });
    const context = await assemble(temporary, {
      mode: "SESSION_COACHING",
      question: "How should I approach today's workout?",
    });
    const result = bundle(context);
    const serialized = JSON.stringify(result);

    assert.equal(result.deterministicFacts.activeSession?.sessionName, "Push A");
    assert.equal(
      result.deterministicFacts.activeSession?.exercises[0]?.plannedTarget?.weight,
      75,
    );
    assert.equal(result.deterministicFacts.recovery?.decision, "CAUTION");
    assert.equal(result.deterministicFacts.progression[0]?.decision, "HOLD");
    assert.equal(result.historicalEvidence.length, 1);
    assert.doesNotMatch(serialized, /999/);
  } finally {
    temporary.close();
  }
});

test("authoritative context preserves INCREASE load, REVIEW_REQUIRED pain, exact sets, and missing RPE", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    createTemplateFixture(temporary);
    insertSession(temporary, {
      templateName: "Push A",
      exerciseName: "Incline Fixture Press",
      performedAt: new Date("2026-08-12T12:00:00.000Z"),
      reps: 10,
      weight: 75,
    });
    insertSession(temporary, {
      templateName: "Push A",
      exerciseName: "Incline Fixture Press",
      performedAt: now,
      status: "in_progress",
      readiness: 8,
      energyBefore: 8,
      sleepQuality: 8,
      sorenessLevel: 2,
      painLevel: 8,
    });
    const result = bundle(await assemble(temporary, {
      mode: "SESSION_COACHING",
    }));
    const progression = result.deterministicFacts.progression[0];
    const recordedSet = result.historicalEvidence[0]
      ?.exercises[0]?.sets[0];

    assert.equal(progression?.decision, "INCREASE");
    assert.equal(progression?.proposedTarget?.weight, 80);
    assert.equal(result.deterministicFacts.recovery?.decision, "REVIEW_REQUIRED");
    assert.deepEqual(
      result.deterministicFacts.recovery?.reasonCodes,
      ["HIGH_PAIN"],
    );
    assert.equal(recordedSet?.weight, 75);
    assert.equal(recordedSet?.reps, 10);
    assert.equal(recordedSet?.rpe, null);
  } finally {
    temporary.close();
  }
});

test("plateau context follows stable template lineage across rename and excludes another template", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    createTemplateFixture(temporary);
    createTemplateFixture(temporary, "Push B");
    insertSession(temporary, {
      templateName: "Push A",
      exerciseName: "Incline Fixture Press",
      performedAt: new Date("2026-08-10T12:00:00.000Z"),
      reps: 8,
      weight: 75,
    });
    insertSession(temporary, {
      templateName: "Push B",
      exerciseName: "Incline Fixture Press",
      performedAt: new Date("2026-08-11T12:00:00.000Z"),
      reps: 10,
      weight: 999,
    });
    updateWorkoutTemplate({
      operationId: "rename-push-a",
      templateName: "Push A",
      name: "Push Prime",
    }, temporary.database, now);
    const context = await assemble(temporary, {
      mode: "PLATEAU_ANALYSIS",
      templateName: "Push Prime",
      exerciseName: "Incline Fixture Press",
    });
    const result = bundle(context);

    assert.equal(result.historicalEvidence.length, 1);
    assert.equal(result.historicalEvidence[0]?.exercises[0]?.sets[0]?.reps, 8);
    assert.equal(result.historicalEvidence[0]?.exercises[0]?.sets[0]?.weight, 75);
    assert.doesNotMatch(JSON.stringify(result), /999/);
  } finally {
    temporary.close();
  }
});

test("program review preserves archived status and bounds exercises and history", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    createTemplateFixture(temporary);
    for (let index = 0; index < 10; index += 1) {
      insertSession(temporary, {
        templateName: "Push A",
        exerciseName: "Incline Fixture Press",
        performedAt: new Date(now.getTime() - index * 86_400_000),
      });
    }
    archiveWorkoutTemplate({
      operationId: "archive-for-review",
      templateName: "Push A",
    }, temporary.database, now);
    const result = bundle(await assemble(temporary, {
      mode: "PROGRAM_REVIEW",
      templateName: "Push A",
      historyLimit: 10,
    }));

    assert.equal(result.deterministicFacts.template?.status, "archived");
    assert.equal(result.deterministicFacts.progression.length, 1);
    assert.equal(result.historicalEvidence.length, 8);
    assert.equal(result.contextTruncated, true);
  } finally {
    temporary.close();
  }
});

test("recovery analysis retains current question and numeric history but excludes notes and prior-current reuse", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    createTemplateFixture(temporary);
    insertSession(temporary, {
      templateName: "Push A",
      exerciseName: "Incline Fixture Press",
      performedAt: new Date("2026-08-12T12:00:00.000Z"),
      readiness: 4,
      energyBefore: 3,
      energyAfter: 2,
      sleepQuality: 4,
      sorenessLevel: 7,
      painLevel: 2,
    });
    const currentQuestion = "My shoulder concern is in this current question only.";
    const result = bundle(await assemble(temporary, {
      mode: "RECOVERY_ANALYSIS",
      question: currentQuestion,
    }));
    const serialized = JSON.stringify(result);

    assert.equal(result.userQuestion, currentQuestion);
    assert.equal(result.historicalEvidence[0]?.recovery.readiness, 4);
    assert.equal(result.deterministicFacts.recovery?.state, "NO_ACTIVE_WORKOUT");
    assert.doesNotMatch(serialized, /PRIVATE_.*NOTE_SENTINEL/);
  } finally {
    temporary.close();
  }
});

test("fitness context and serialized model input exclude internal IDs, operations, hashes, transcripts, and notes", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    createTemplateFixture(temporary);
    const inserted = insertSession(temporary, {
      templateName: "Push A",
      exerciseName: "Incline Fixture Press",
      performedAt: new Date("2026-08-12T12:00:00.000Z"),
    });
    const context = await assemble(temporary, {
      mode: "PLATEAU_ANALYSIS",
      templateName: "Push A",
      exerciseName: "Incline Fixture Press",
    });
    const modelInput = serializeFitnessCoachRequest({
      request: "Why has incline stalled?",
      analysisType: "recommendation",
      domains: ["workouts"],
      webMode: "off",
      operationId: "PRIVATE_OPERATION_SENTINEL",
    }, context);

    assert.doesNotMatch(modelInput, new RegExp(inserted.sessionId));
    assert.doesNotMatch(modelInput, new RegExp(inserted.templateId));
    assert.doesNotMatch(modelInput, new RegExp(inserted.exerciseId));
    assert.doesNotMatch(modelInput, /PRIVATE_OPERATION_SENTINEL/);
    assert.doesNotMatch(modelInput, /requestHash|rawTranscript|PRIVATE_.*NOTE_SENTINEL/);
    assert.doesNotMatch(modelInput, /projects/);
    assert.ok(context.metadata.serializedBytes <= 24 * 1024);
    assert.ok(context.manifest.every((entry) => entry.recordId === undefined));
  } finally {
    temporary.close();
  }
});

test("fitness profile accepts strict advisory output, maps evidence, and rejects wrong mode", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    createTemplateFixture(temporary);
    const context = await assemble(temporary, {
      mode: "PLATEAU_ANALYSIS",
      templateName: "Push A",
      exerciseName: "Incline Fixture Press",
    });
    const adapterInput = {
      request: {
        request: "Why has incline stalled?",
        analysisType: "recommendation" as const,
        domains: ["workouts"] as const,
        webMode: "off" as const,
        operationId: "not-sent-to-model",
      },
      context,
      signal: new AbortController().signal,
    };
    const mapped = fitnessCoachTerraProfile.mapOutput(
      validFitnessOutput,
      adapterInput,
    ) as { title: string; keyFindings: string[]; recommendations: Array<{ rationale: string }> };

    assert.match(mapped.title, /^Fitness Coach · PLATEAU_ANALYSIS/);
    assert.match(mapped.keyFindings[0] ?? "", /Evidence: Push A/);
    assert.match(mapped.recommendations[0]?.rationale ?? "", /Explicit user action/);
    assert.throws(
      () => fitnessCoachTerraProfile.mapOutput({
        ...validFitnessOutput,
        mode: "PROGRAM_REVIEW",
      }, adapterInput),
      (error: unknown) => error instanceof TerraError &&
        error.code === "TERRA_INVALID_OUTPUT",
    );
    assert.equal(fitnessCoachModelOutputSchema.safeParse({
      ...validFitnessOutput,
      recommendations: [{
        ...validFitnessOutput.recommendations[0],
        requiresExplicitUserAction: false,
      }],
    }).success, false);
  } finally {
    temporary.close();
  }
});

test("profiled OpenAI adapter supplies authority instructions, web-off payload, no write tools, and store=false", async () => {
  const temporary = createTemporaryAnalysisDatabase();

  try {
    createTemplateFixture(temporary);
    const context = await assemble(temporary, {
      mode: "PLATEAU_ANALYSIS",
      templateName: "Push A",
      exerciseName: "Incline Fixture Press",
    });
    let requestBody: Record<string, unknown> | null = null;
    const adapter = new OpenAITerraAdapter(loadTerraConfig({
      TERRA_MODEL: "fixture-model",
    }), {
      profile: fitnessCoachTerraProfile,
      client: {
        responses: {
          create: async (body: unknown) => {
            requestBody = body as Record<string, unknown>;
            return {
              id: "response-fixture",
              model: "fixture-model",
              status: "completed",
              reasoning: { effort: "high" },
              output: [{
                type: "message",
                content: [{
                  type: "output_text",
                  text: JSON.stringify(validFitnessOutput),
                }],
              }],
            };
          },
        },
      } as unknown as Pick<OpenAI, "responses">,
    });
    await adapter.analyze({
      request: {
        request: "Why has incline stalled?",
        analysisType: "recommendation",
        domains: ["workouts"],
        webMode: "off",
        operationId: "adapter-operation-sentinel",
      },
      context,
      signal: new AbortController().signal,
    });
    assert.ok(requestBody);
    assert.equal(requestBody.store, false);
    assert.equal("tools" in requestBody, false);
    assert.match(String(requestBody.instructions), /deterministicFacts.*authoritative/);
    assert.match(String(requestBody.instructions), /no write tools/i);
    assert.doesNotMatch(String(requestBody.input), /adapter-operation-sentinel/);
  } finally {
    temporary.close();
  }
});

class FakeAdapter implements TerraModelAdapter {
  calls = 0;
  inputs: Parameters<TerraModelAdapter["analyze"]>[0][] = [];

  async analyze(input: Parameters<TerraModelAdapter["analyze"]>[0]) {
    this.calls += 1;
    this.inputs.push(input);
    return {
      output: {
        title: "Fitness Coach · PROGRESS_REVIEW · Fixture progress",
        spokenSummary: "The bounded fixture shows one completed attempt.",
        answerMarkdown: "## Fixture progress\n\nOne completed attempt.",
        keyFindings: ["One completed attempt."],
        recommendations: [{
          action: "Collect another attempt.",
          rationale: "More evidence would improve confidence.",
        }],
        assumptions: ["Only supplied history was considered."],
        confidence: "low" as const,
      },
      model: "fixture-model",
      reasoningEffort: "high" as const,
      actualWebUsed: false,
      verifiedSources: [],
      usage: {
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
        reasoningTokens: 20,
      },
    };
  }
}

test("Fitness Coach service reuses Terra persistence, operation idempotency, and daily guard", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const adapter = new FakeAdapter();
  const service = new FitnessCoachService({
    database: temporary.database,
    adapter,
    config: loadTerraConfig({
      TERRA_MODEL: "fixture-model",
      TERRA_DAILY_RUN_LIMIT: "1",
      TERRA_MONTHLY_RUN_LIMIT: "10",
      TERRA_DAILY_WEB_RUN_LIMIT: "1",
      TERRA_MONTHLY_WEB_RUN_LIMIT: "10",
    }),
    now: () => now,
  });

  try {
    const request = {
      question: "How has the fixture progressed?",
      mode: "PROGRESS_REVIEW" as const,
      operationId: "fitness-service-1",
    };
    const first = await service.runFitnessCoachAnalysis(request);
    const duplicate = await service.runFitnessCoachAnalysis(request);
    const blocked = await service.runFitnessCoachAnalysis({
      ...request,
      operationId: "fitness-service-2",
    });
    const persisted = getAnalysisByOperationId(
      request.operationId,
      temporary.database,
    );

    assert.equal(first.state, "succeeded");
    assert.equal(duplicate.state, "succeeded");
    assert.equal(duplicate.duplicate, true);
    assert.equal(blocked.state, "rejected");
    assert.equal(blocked.error.code, "TERRA_DAILY_LIMIT_REACHED");
    assert.equal(adapter.calls, 1);
    assert.equal(adapter.inputs[0]?.request.webMode, "off");
    assert.equal(persisted?.status, "succeeded");
    assert.match(persisted?.title ?? "", /^Fitness Coach/);
  } finally {
    temporary.close();
  }
});

test("unresolved and ambiguous fitness targets fail before the Terra adapter", async () => {
  const missingTemporary = createTemporaryAnalysisDatabase();
  const missingAdapter = new FakeAdapter();
  const config = loadTerraConfig({ TERRA_MODEL: "fixture-model" });

  try {
    const missingService = new FitnessCoachService({
      database: missingTemporary.database,
      adapter: missingAdapter,
      config,
      now: () => now,
    });
    const missing = await missingService.runFitnessCoachAnalysis({
      question: "Why has the unknown exercise stalled?",
      mode: "PLATEAU_ANALYSIS",
      exerciseName: "Unknown Fixture Exercise",
      operationId: "fitness-missing-target",
    });

    assert.equal(missing.state, "failed");
    assert.equal(missing.error.code, "TERRA_CONTEXT_ERROR");
    assert.equal(missingAdapter.calls, 0);
  } finally {
    missingTemporary.close();
  }

  const ambiguousTemporary = createTemporaryAnalysisDatabase();
  const ambiguousAdapter = new FakeAdapter();

  try {
    createTemplateFixture(ambiguousTemporary, "Push A");
    createTemplateFixture(ambiguousTemporary, "Push B");
    const ambiguousService = new FitnessCoachService({
      database: ambiguousTemporary.database,
      adapter: ambiguousAdapter,
      config,
      now: () => now,
    });
    const ambiguous = await ambiguousService.runFitnessCoachAnalysis({
      question: "Why has incline stalled?",
      mode: "PLATEAU_ANALYSIS",
      exerciseName: "Incline Fixture Press",
      operationId: "fitness-ambiguous-target",
    });

    assert.equal(ambiguous.state, "failed");
    assert.equal(ambiguous.error.code, "TERRA_CONTEXT_ERROR");
    assert.equal(ambiguousAdapter.calls, 0);
  } finally {
    ambiguousTemporary.close();
  }
});

test("malformed Fitness Coach adapter output fails closed without a substitute result", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  let calls = 0;
  const adapter: TerraModelAdapter = {
    async analyze() {
      calls += 1;
      return {
        output: {
          title: "Unstructured coaching should not persist",
        },
        model: "fixture-model",
        reasoningEffort: "high",
        actualWebUsed: false,
        verifiedSources: [],
      };
    },
  };
  const service = new FitnessCoachService({
    database: temporary.database,
    adapter,
    config: loadTerraConfig({ TERRA_MODEL: "fixture-model" }),
    now: () => now,
  });

  try {
    const outcome = await service.runFitnessCoachAnalysis({
      question: "Review the empty fixture history.",
      mode: "PROGRESS_REVIEW",
      operationId: "fitness-malformed-output",
    });

    assert.equal(calls, 1);
    assert.equal(outcome.state, "failed");
    assert.equal(outcome.error.code, "TERRA_INVALID_OUTPUT");
    assert.equal(outcome.analysis?.title, null);
  } finally {
    temporary.close();
  }
});

test("dedicated tool audit omits question and operation ID and failures stay failure-only", async () => {
  const writes: Array<{ input: unknown; output: unknown }> = [];
  const auditWriter: ToolAuditWriter = (entry) => {
    writes.push({
      input: entry.inputJson,
      output: entry.outputJson,
    });
  };
  const tool = createFitnessCoachToolDefinitions({
    runFitnessCoachAnalysis: async () => ({
      state: "rejected",
      duplicate: false,
      analysis: null,
      error: {
        code: "TERRA_DAILY_RUN_LIMIT",
        message: "The daily Terra limit prevented this analysis.",
      },
    }),
  }).run_fitness_coach_analysis;
  assert.ok(tool);
  const execution = await executeToolDefinition(tool, {
    question: "PRIVATE_CURRENT_QUESTION_SENTINEL",
    mode: "PROGRESS_REVIEW",
    operationId: "PRIVATE_OPERATION_SENTINEL",
  }, "test", auditWriter);
  const result = execution.result as Record<string, unknown>;

  assert.equal(result.responseMode, "failure_only");
  assert.equal(result.doNotAnswerFromGeneralKnowledge, true);
  assert.doesNotMatch(JSON.stringify(writes), /PRIVATE_CURRENT_QUESTION_SENTINEL/);
  assert.doesNotMatch(JSON.stringify(writes), /PRIVATE_OPERATION_SENTINEL/);
});

test("client routing and presentation distinguish local, Fitness Coach, and research paths", () => {
  const instructionsSource = readFileSync(
    new URL("../src/luna/instructions.ts", import.meta.url),
    "utf8",
  );
  const realtimeSource = readFileSync(
    new URL("../../client/src/lib/fitnessCoachRealtimeTools.ts", import.meta.url),
    "utf8",
  );
  const presentationSource = readFileSync(
    new URL("../../client/src/lib/analysisPresentation.ts", import.meta.url),
    "utf8",
  );

  assert.match(instructionsSource, /"What did I do last time\?" uses get_previous_exercise_performance/);
  assert.match(instructionsSource, /"Did I earn 75\?" uses evaluate_template_progression/);
  assert.match(instructionsSource, /"How recovered am I\?" uses evaluate_workout_readiness/);
  assert.match(instructionsSource, /"Why has incline stalled\?" uses run_fitness_coach_analysis/);
  assert.match(instructionsSource, /"What does current research say about X\?" uses run_deep_analysis with required web research/);
  assert.match(realtimeSource, /name: "run_fitness_coach_analysis"/);
  assert.match(realtimeSource, /responseMode: "failure_only"/);
  assert.match(presentationSource, /Fitness Coach · \(\[A-Z_\]\+\)/);
});
