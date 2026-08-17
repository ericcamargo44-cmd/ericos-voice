import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  looksLikeWorkoutImport,
  normalizeTextMessage,
  TEXT_HISTORY_LIMIT,
} from "../../client/src/lib/textComposer.js";
import {
  formatPlannedTarget,
  formatSet,
} from "../../client/src/lib/fitnessPresentation.js";
import { createFitnessToolDefinitions } from "../src/tools/fitnessTools.js";
import { createTemporaryAnalysisDatabase } from "./support/temporaryAnalysisDatabase.js";

test("text composer rejects blank/oversized input and identifies workout pastes", () => {
  assert.equal(normalizeTextMessage("  hello  "), "hello");
  assert.equal(normalizeTextMessage("   "), null);
  assert.equal(normalizeTextMessage("x".repeat(4_001)), null);
  assert.equal(TEXT_HISTORY_LIMIT, 20);
  assert.equal(looksLikeWorkoutImport("What is a REST API?"), false);
  assert.equal(looksLikeWorkoutImport(
    "Push workout\nIncline press 3x10 at 70 lb RPE 8\nCable row 3x12 at 90 lb\nLateral raise 3 sets 15 reps",
  ), true);
});

test("fitness presentation distinguishes planned targets and performed set types", () => {
  assert.equal(formatPlannedTarget({ sets: 3, repsMin: 8, repsMax: 10, weight: 70, weightUnit: "lb" }),
    "3 sets · 8–10 reps · 70 lb");
  assert.match(formatSet({
    setOrder: 1, setType: "warmup", status: "completed", reps: 10,
    weight: 30, weightUnit: "lb", rpe: 5, rir: 4,
    durationSeconds: null, distance: null, distanceUnit: null,
  }), /warmup · 30 lb × 10 reps · RPE 5 · RIR 4/);
  assert.match(formatSet({
    setOrder: 2, setType: "working", status: "skipped", reps: null,
    weight: null, weightUnit: null, rpe: null, rir: null,
    durationSeconds: null, distance: null, distanceUnit: null,
  }), /working · Skipped/);
});

test("normalized history tool is bounded, newest-first, and presentation safe", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  try {
    const tools = createFitnessToolDefinitions({
      database: temporary.database,
      now: () => new Date("2026-08-16T12:00:00.000Z"),
    });
    await tools.start_workout_session.execute({
      operationId: "child8-session", workoutType: "push", sessionName: "Fixture Push",
    });
    await tools.add_workout_exercise.execute({
      operationId: "child8-exercise", exerciseName: "Fixture Press",
      plannedTarget: { sets: 3, repsMin: 8, repsMax: 10, weight: 70, weightUnit: "lb" },
    });
    await tools.log_workout_set.execute({
      operationId: "child8-set", exerciseName: "Fixture Press",
      setType: "working", reps: 10, weight: 70, weightUnit: "lb", rpe: 8,
    });
    await tools.complete_workout_session.execute({
      operationId: "child8-complete",
    });
    const result = await tools.get_normalized_workout_history.execute({ limit: 12 }) as {
      workouts: Array<Record<string, unknown>>;
    };
    assert.equal(result.workouts.length, 1);
    assert.equal(result.workouts[0].sessionName, "Fixture Push");
    const serialized = JSON.stringify(result);
    assert.doesNotMatch(serialized, /child8-session|child8-exercise|child8-set|operationId|sessionId/);
  } finally { temporary.close(); }
});

test("Child 8 UI keeps provider controls server-side and Terra user-triggered", () => {
  const app = readFileSync(new URL("../../client/src/App.tsx", import.meta.url), "utf8");
  const appCss = readFileSync(new URL("../../client/src/App.css", import.meta.url), "utf8");
  const instructions = readFileSync(
    new URL("../src/luna/instructions.ts", import.meta.url), "utf8",
  );
  const composer = readFileSync(new URL("../../client/src/components/TextComposer.tsx", import.meta.url), "utf8");
  const workspace = readFileSync(new URL("../../client/src/components/FitnessWorkspace.tsx", import.meta.url), "utf8");
  assert.match(app, /lazy\([\s\S]*FitnessWorkspace/);
  assert.match(app, /postJson<TextTurnResponse>[\s\S]*\{ text, operationId \}/);
  assert.match(app, /source: "ui" \| "voice" = "ui"/);
  assert.match(app, /X-EricOS-Tool-Source": source/);
  assert.match(app, /callTool\(toolName, input, 8_000, "voice"\)/);
  assert.match(app, /instructions: data\.lunaInstructions/);
  assert.doesNotMatch(app, /You are EricOS, Eric's desktop voice assistant/);
  assert.match(instructions, /Start Push A/);
  assert.match(instructions, /What did I do last time/);
  assert.match(instructions, /Did I earn 75/);
  assert.match(instructions, /How recovered am I/);
  assert.match(instructions, /Why has incline stalled/);
  assert.match(instructions, /current public information/);
  assert.doesNotMatch(app, /postJson<TextTurnResponse>[\s\S]{0,150}\bmodel\b/);
  assert.match(composer, /event\.key === "Enter" && !event\.shiftKey/);
  assert.match(composer, /Import as workout/);
  assert.doesNotMatch(`${composer}\n${workspace}`, /dangerouslySetInnerHTML/);
  assert.match(workspace, /Apply exact increase/);
  assert.match(workspace, /aria-label="Recorded recovery"/);
  assert.match(workspace, /decision: recommendation\.decision[\s\S]*reasonCode: recommendation\.reasonCode[\s\S]*latestAttempt: recommendation\.latestAttempt/);
  assert.doesNotMatch(workspace, /\.\.\.expectedRecommendation/);
  assert.match(workspace, /role="dialog"/);
  assert.match(appCss, /\.assistant-card\s*\{[\s\S]*min-width: 0;[\s\S]*max-width: 100%;/);
  assert.doesNotMatch(workspace, /run_fitness_coach_analysis|run_deep_analysis/);
});
