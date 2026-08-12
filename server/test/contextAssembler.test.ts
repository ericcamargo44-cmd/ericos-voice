import assert from "node:assert/strict";
import test from "node:test";

import type {
  AnalysisRequest,
  RequestedDomains,
} from "../src/analysis/contracts.js";
import {
  ContextAssembler,
  createDefaultContextAssembler,
  ProjectContextProvider,
  WorkoutContextProvider,
} from "../src/analysis/context/index.js";
import {
  getActiveProjectsForContext,
  getRecentWorkoutsForContext,
} from "../src/db/repository.js";
import {
  addWorkoutExercise,
  addWorkoutSet,
  completeWorkoutSession,
  createExerciseIdentity,
  createWorkoutSession,
  getRecentNormalizedWorkoutsForContext,
} from "../src/fitness/index.js";
import {
  projects,
  toolRuns,
  workouts,
} from "../src/db/schema.js";
import {
  createTemporaryAnalysisDatabase,
  type TemporaryAnalysisDatabase,
} from "./support/temporaryAnalysisDatabase.js";

const fixedNow = new Date("2026-08-08T03:30:00.000Z");

function createRequest(
  domains: RequestedDomains,
  operationId: string,
): AnalysisRequest {
  return {
    request: "Analyze deterministic context fixtures.",
    analysisType: "analysis",
    domains,
    webMode: "off",
    operationId,
  };
}

function seedContextFixtures(
  temporary: TemporaryAnalysisDatabase,
) {
  const workoutRecords: Array<
    typeof workouts.$inferInsert
  > = Array.from({ length: 7 }, (_, index) => {
    const number = index + 1;
    const date = new Date(
      Date.parse("2026-08-01T12:00:00.000Z") +
        index * 86_400_000,
    );

    return {
      id: `fixture-workout-${number}`,
      performedAt: date,
      workoutType: number === 7 ? "push" : "other",
      durationMinutes: 30 + number,
      basketballMinutes: number === 6 ? 20 : null,
      exercises: [
        {
          name: `Fixture exercise ${number}`,
          sets: 3,
          reps: "8-10",
          notes: `Structured exercise note ${number}`,
        },
      ],
      energyBefore: 5,
      energyAfter: 7,
      sorenessNotes: `Fixture soreness ${number}`,
      painNotes: `Fixture pain ${number}`,
      summary:
        `Deterministic workout summary ${number}. ` +
        "x".repeat(220),
      rawTranscript: `RAW_WORKOUT_SECRET_${number}`,
      source: "test",
      createdAt: date,
    };
  });

  temporary.database
    .insert(workouts)
    .values(workoutRecords)
    .run();

  const projectRecords: Array<
    typeof projects.$inferInsert
  > = [
    {
      id: "fixture-project-active-new",
      name: "Active fixture",
      objective: "Newest active objective.",
      status: "active",
      currentMilestone: "Active milestone",
      nextAction: "Active next action",
      rawTranscript: "RAW_PROJECT_SECRET_ACTIVE",
      source: "test",
      createdAt: new Date("2026-08-01T12:00:00.000Z"),
      updatedAt: new Date("2026-08-07T12:00:00.000Z"),
    },
    {
      id: "fixture-project-captured",
      name: "Captured fixture",
      objective: "Captured objective.",
      status: "captured",
      currentMilestone: null,
      nextAction: "Captured next action",
      rawTranscript: "RAW_PROJECT_SECRET_CAPTURED",
      source: "test",
      createdAt: new Date("2026-08-02T12:00:00.000Z"),
      updatedAt: new Date("2026-08-06T12:00:00.000Z"),
    },
    {
      id: "fixture-project-active-old",
      name: "Older active fixture",
      objective: "Older active objective.",
      status: "active",
      currentMilestone: null,
      nextAction: "Older next action",
      rawTranscript: "RAW_PROJECT_SECRET_OLD",
      source: "test",
      createdAt: new Date("2026-08-03T12:00:00.000Z"),
      updatedAt: new Date("2026-08-05T12:00:00.000Z"),
    },
    {
      id: "fixture-project-paused",
      name: "Paused fixture",
      objective: "Paused objective.",
      status: "paused",
      rawTranscript: "RAW_PROJECT_SECRET_PAUSED",
      source: "test",
      createdAt: new Date("2026-08-04T12:00:00.000Z"),
      updatedAt: new Date("2026-08-08T12:00:00.000Z"),
    },
    {
      id: "fixture-project-completed",
      name: "Completed fixture",
      objective: "Completed objective.",
      status: "completed",
      rawTranscript: "RAW_PROJECT_SECRET_COMPLETED",
      source: "test",
      createdAt: new Date("2026-08-05T12:00:00.000Z"),
      updatedAt: new Date("2026-08-09T12:00:00.000Z"),
    },
    {
      id: "fixture-project-archived",
      name: "Archived fixture",
      objective: "Archived objective.",
      status: "archived",
      rawTranscript: "RAW_PROJECT_SECRET_ARCHIVED",
      source: "test",
      createdAt: new Date("2026-08-06T12:00:00.000Z"),
      updatedAt: new Date("2026-08-10T12:00:00.000Z"),
    },
  ];

  temporary.database
    .insert(projects)
    .values(projectRecords)
    .run();

  temporary.database
    .insert(toolRuns)
    .values({
      id: "fixture-private-tool-run",
      toolName: "fixture_tool",
      access: "read",
      approvalRequired: false,
      source: "test",
      status: "success",
      inputJson: "TOOL_RUN_PRIVATE_INPUT",
      outputJson: "TOOL_RUN_PRIVATE_OUTPUT",
      durationMs: 1,
      startedAt: fixedNow,
      completedAt: fixedNow,
    })
    .run();
}

function createTemporaryContextDatabase() {
  const temporary = createTemporaryAnalysisDatabase();
  seedContextFixtures(temporary);

  return temporary;
}

function getSection(
  sections: Array<{
    provider: string;
    data: unknown[];
  }>,
  provider: string,
) {
  return sections.find((section) =>
    section.provider === provider);
}

test("workout provider returns newest bounded structured records", () => {
  const temporary = createTemporaryContextDatabase();

  try {
    const provider = new WorkoutContextProvider(
      (limit) => getRecentWorkoutsForContext(
        limit,
        temporary.database,
      ),
      "UTC",
    );
    const result = provider.getContext({
      analysisRequest: createRequest(
        ["workouts"],
        "fixture-workout-provider",
      ),
      maxRecords: 2,
    });

    assert.equal(result.items.length, 2);
    assert.equal(result.truncated, true);
    assert.deepEqual(
      result.items.map((item) =>
        (item.data as { id: string }).id),
      ["fixture-workout-7", "fixture-workout-6"],
    );

    const newest = result.items[0]?.data as {
      exercises: Array<{ notes?: string }>;
      sorenessNotes: string;
      painNotes: string;
    };

    assert.equal(
      newest.exercises[0]?.notes,
      "Structured exercise note 7",
    );
    assert.equal(newest.sorenessNotes, "Fixture soreness 7");
    assert.equal(newest.painNotes, "Fixture pain 7");
    assert.doesNotMatch(JSON.stringify(result), /rawTranscript/i);
    assert.doesNotMatch(JSON.stringify(result), /RAW_WORKOUT_SECRET/);
  } finally {
    temporary.close();
  }
});

test("workout provider merges normalized sets with legacy history safely", () => {
  const temporary = createTemporaryContextDatabase();
  const performedAt = new Date("2026-08-09T12:00:00.000Z");

  try {
    createExerciseIdentity({
      canonicalName: "Incline Dumbbell Press",
      aliases: ["DB Incline Press"],
    }, temporary.database, performedAt);
    const session = createWorkoutSession({
      operationId: "fixture-context-session",
      performedAt: performedAt.toISOString(),
      workoutType: "push",
      sessionName: "Normalized Push",
      readiness: 8,
      sorenessLevel: 2,
      painLevel: 0,
      recoveryNotes: "Bounded recovery context.",
      notes: "NORMALIZED_PRIVATE_SESSION_NOTE",
    }, temporary.database, performedAt);
    const exercise = addWorkoutExercise({
      operationId: "fixture-context-exercise",
      workoutSessionId: session.session.id,
      exerciseName: "DB Incline Press",
      exerciseOrder: 1,
      plannedTarget: {
        sets: 2,
        repsMin: 8,
        repsMax: 10,
        weight: 60,
        weightUnit: "lb",
      },
      notes: "NORMALIZED_PRIVATE_EXERCISE_NOTE",
    }, temporary.database, performedAt);

    addWorkoutSet({
      operationId: "fixture-context-set-1",
      workoutExerciseId: exercise.exercise.id,
      setOrder: 1,
      setType: "warmup",
      reps: 12,
      weight: 30,
      weightUnit: "lb",
      notes: "NORMALIZED_PRIVATE_SET_NOTE",
    }, temporary.database, performedAt);
    addWorkoutSet({
      operationId: "fixture-context-set-2",
      workoutExerciseId: exercise.exercise.id,
      setOrder: 2,
      setType: "working",
      reps: 9,
      weight: 60,
      weightUnit: "lb",
      rpe: 9,
      rir: 1,
    }, temporary.database, performedAt);
    completeWorkoutSession({
      workoutSessionId: session.session.id,
      completedAt: performedAt.toISOString(),
    }, temporary.database, performedAt);

    const provider = new WorkoutContextProvider(
      (limit) => getRecentWorkoutsForContext(
        limit,
        temporary.database,
      ),
      "UTC",
      (limit) => getRecentNormalizedWorkoutsForContext(
        limit,
        temporary.database,
      ),
    );
    const result = provider.getContext({
      analysisRequest: createRequest(
        ["workouts"],
        "fixture-normalized-workout-provider",
      ),
      maxRecords: 2,
    });
    const normalized = result.items[0]?.data as {
      format: string;
      readiness: number;
      recoveryNotes: string;
      exercises: Array<{
        exerciseKey: string;
        canonicalName: string;
        sets: Array<{
          order: number;
          type: string;
          reps: number;
          weight: number;
          weightUnit: string;
          rpe: number | null;
          rir: number | null;
        }>;
      }>;
    };
    const serialized = JSON.stringify(result);

    assert.equal(result.items.length, 2);
    assert.equal(result.truncated, true);
    assert.equal(normalized.format, "normalized");
    assert.equal(normalized.readiness, 8);
    assert.equal(normalized.recoveryNotes, "Bounded recovery context.");
    assert.equal(
      normalized.exercises[0]?.exerciseKey,
      "incline dumbbell press",
    );
    assert.equal(
      normalized.exercises[0]?.canonicalName,
      "Incline Dumbbell Press",
    );
    assert.deepEqual(
      normalized.exercises[0]?.sets.map((set) => set.type),
      ["warmup", "working"],
    );
    assert.equal(normalized.exercises[0]?.sets[1]?.rpe, 9);
    assert.equal(normalized.exercises[0]?.sets[1]?.rir, 1);

    for (const forbidden of [
      "operationId",
      "legacyWorkoutId",
      "rawTranscript",
      "NORMALIZED_PRIVATE_SESSION_NOTE",
      "NORMALIZED_PRIVATE_EXERCISE_NOTE",
      "NORMALIZED_PRIVATE_SET_NOTE",
    ]) {
      assert.equal(serialized.includes(forbidden), false);
    }
  } finally {
    temporary.close();
  }
});

test("default workout context remains legacy-compatible before migration", async () => {
  const temporary = createTemporaryAnalysisDatabase({
    currentSchema: true,
    migrate: false,
  });

  try {
    const assembler = createDefaultContextAssembler({
      database: temporary.database,
      now: () => fixedNow,
      timeZone: "UTC",
    });
    const context = await assembler.assemble(
      createRequest(["workouts"], "fixture-pre-migration-context"),
    );
    const section = getSection(context.sections, "workouts");

    assert.equal(section?.data.length, 1);
    assert.equal(
      (section?.data[0] as { id?: string }).id,
      "fixture-workout-001",
    );
  } finally {
    temporary.close();
  }
});

test("project provider returns only newest active or captured records", () => {
  const temporary = createTemporaryContextDatabase();

  try {
    const provider = new ProjectContextProvider(
      (limit) => getActiveProjectsForContext(
        limit,
        temporary.database,
      ),
    );
    const result = provider.getContext({
      analysisRequest: createRequest(
        ["projects"],
        "fixture-project-provider",
      ),
      maxRecords: 2,
    });
    const records = result.items.map((item) =>
      item.data as {
        id: string;
        status: string;
      });

    assert.equal(result.truncated, true);
    assert.deepEqual(
      records.map((record) => record.id),
      [
        "fixture-project-active-new",
        "fixture-project-captured",
      ],
    );
    assert.ok(records.every((record) =>
      record.status === "active" ||
      record.status === "captured"));
    assert.doesNotMatch(JSON.stringify(result), /rawTranscript/i);
    assert.doesNotMatch(JSON.stringify(result), /RAW_PROJECT_SECRET/);
  } finally {
    temporary.close();
  }
});

test("domain selection invokes only requested stored-data providers", async () => {
  const temporary = createTemporaryContextDatabase();

  try {
    const assembler = createDefaultContextAssembler({
      database: temporary.database,
      now: () => fixedNow,
      timeZone: "UTC",
    });
    const workoutContext = await assembler.assemble(
      createRequest(["workouts"], "fixture-domains-workouts"),
    );
    const projectContext = await assembler.assemble(
      createRequest(["projects"], "fixture-domains-projects"),
    );
    const combinedContext = await assembler.assemble(
      createRequest(
        ["workouts", "projects"],
        "fixture-domains-combined",
      ),
    );
    const generalContext = await assembler.assemble(
      createRequest(["general"], "fixture-domains-general"),
    );

    assert.deepEqual(
      workoutContext.sections.map((section) => section.provider),
      ["date_time", "workouts"],
    );
    assert.deepEqual(
      projectContext.sections.map((section) => section.provider),
      ["date_time", "projects"],
    );
    assert.deepEqual(
      combinedContext.sections.map((section) => section.provider),
      ["date_time", "workouts", "projects"],
    );
    assert.deepEqual(
      generalContext.sections.map((section) => section.provider),
      ["date_time"],
    );
  } finally {
    temporary.close();
  }
});

test("manifest identifies records without copying private bodies", async () => {
  const temporary = createTemporaryContextDatabase();

  try {
    const assembler = createDefaultContextAssembler({
      database: temporary.database,
      now: () => fixedNow,
      timeZone: "UTC",
      limits: {
        maxRecordsPerProvider: 1,
      },
    });
    const context = await assembler.assemble(
      createRequest(
        ["workouts", "projects"],
        "fixture-manifest",
      ),
    );

    assert.deepEqual(
      context.manifest.map((entry) => ({
        provider: entry.provider,
        recordId: entry.recordId,
      })),
      [
        {
          provider: "workouts",
          recordId: "fixture-workout-7",
        },
        {
          provider: "projects",
          recordId: "fixture-project-active-new",
        },
      ],
    );

    const labels = context.manifest
      .map((entry) => entry.label)
      .join(" ");

    assert.doesNotMatch(labels, /Deterministic workout summary/);
    assert.doesNotMatch(labels, /Newest active objective/);
    assert.doesNotMatch(labels, /RAW_/);
  } finally {
    temporary.close();
  }
});

test("global byte budget truncates deterministically without partial JSON", async () => {
  const temporary = createTemporaryContextDatabase();

  try {
    const assembler = createDefaultContextAssembler({
      database: temporary.database,
      now: () => fixedNow,
      timeZone: "UTC",
      limits: {
        maxRecordsPerProvider: 5,
        maxBytesPerProvider: 8_000,
        maxTotalBytes: 1_200,
      },
    });
    const request = createRequest(
      ["workouts", "projects"],
      "fixture-budget",
    );
    const first = await assembler.assemble(request);
    const second = await assembler.assemble(request);
    const payload = {
      domains: first.domains,
      sections: first.sections,
      manifest: first.manifest,
    };

    assert.deepEqual(second, first);
    assert.equal(first.metadata.truncated, true);
    assert.ok(first.metadata.serializedBytes <= 1_200);
    assert.equal(
      first.metadata.serializedBytes,
      Buffer.byteLength(JSON.stringify(payload), "utf8"),
    );
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(first)));
    assert.ok(
      first.metadata.providers.some((provider) =>
        provider.truncated),
    );
  } finally {
    temporary.close();
  }
});

test("per-provider byte budget rejects an oversized newest record", async () => {
  const temporary = createTemporaryContextDatabase();

  try {
    const assembler = createDefaultContextAssembler({
      database: temporary.database,
      now: () => fixedNow,
      timeZone: "UTC",
      limits: {
        maxRecordsPerProvider: 5,
        maxBytesPerProvider: 300,
        maxTotalBytes: 4_000,
      },
    });
    const context = await assembler.assemble(
      createRequest(["workouts"], "fixture-provider-budget"),
    );
    const workoutStats = context.metadata.providers.find(
      (provider) => provider.provider === "workouts",
    );

    assert.equal(
      context.sections.some((section) =>
        section.provider === "workouts"),
      false,
    );
    assert.equal(workoutStats?.recordCount, 0);
    assert.equal(workoutStats?.truncated, true);
    assert.equal(context.metadata.truncated, true);
  } finally {
    temporary.close();
  }
});

test("context output excludes transcripts, secrets, and tool-run payloads", async () => {
  const temporary = createTemporaryContextDatabase();
  const previousApiKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "ENVIRONMENT_API_SECRET";

  try {
    const assembler = createDefaultContextAssembler({
      database: temporary.database,
      now: () => fixedNow,
      timeZone: "UTC",
    });
    const context = await assembler.assemble(
      createRequest(
        ["workouts", "projects", "daily_context", "general"],
        "fixture-privacy",
      ),
    );
    const serialized = JSON.stringify(context);

    for (const forbidden of [
      "rawTranscript",
      "RAW_WORKOUT_SECRET",
      "RAW_PROJECT_SECRET",
      "ENVIRONMENT_API_SECRET",
      "OPENAI_API_KEY",
      "TOOL_RUN_PRIVATE_INPUT",
      "TOOL_RUN_PRIVATE_OUTPUT",
      "inputJson",
      "outputJson",
    ]) {
      assert.equal(serialized.includes(forbidden), false);
    }
  } finally {
    if (previousApiKey === undefined) {
      delete process.env.OPENAI_API_KEY;
    } else {
      process.env.OPENAI_API_KEY = previousApiKey;
    }

    temporary.close();
  }
});

test("analysis requests reject raw transcript fields before providers", async () => {
  let receivedRequest: Record<string, unknown> | undefined;
  const assembler = new ContextAssembler([
    {
      name: "privacy_probe",
      domains: ["general"],
      getContext: (request) => {
        receivedRequest = request.analysisRequest;

        return {
          items: [],
          truncated: false,
        };
      },
    },
  ]);

  await assert.rejects(
    assembler.assemble({
      ...createRequest(["general"], "fixture-provider-privacy"),
      rawTranscript: "ANALYSIS_RAW_TRANSCRIPT_SECRET",
    }),
  );
  assert.equal(receivedRequest, undefined);
});

test("injected clock and timezone produce deterministic temporal context", async () => {
  const assembler = createDefaultContextAssembler({
    now: () => fixedNow,
    timeZone: "America/New_York",
  });
  const context = await assembler.assemble(
    createRequest(["general"], "fixture-date-time"),
  );
  const dateTime = getSection(
    context.sections,
    "date_time",
  )?.data[0] as {
    currentTimestamp: string;
    currentDate: string;
    dayOfWeek: string;
    timeZone: string;
    utcOffset: string;
  };

  assert.deepEqual(dateTime, {
    currentTimestamp: "2026-08-08T03:30:00.000Z",
    currentDate: "2026-08-07",
    dayOfWeek: "Friday",
    timeZone: "America/New_York",
    utcOffset: "GMT-04:00",
  });
});
