import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  AnalysisActivityGate,
  AnalysisOperationIdStore,
  hasSufficientAnalysisWindow,
} from "../../client/src/lib/analysis.js";

const input = {
  request: "Analyze my recent workouts.",
  analysisType: "analysis" as const,
  domains: ["workouts"] as const,
  webMode: "off" as const,
};

test("analysis operation IDs are stable within one logical request and fresh across requests", () => {
  let nextId = 0;
  const store = new AnalysisOperationIdStore(
    () => `fixture-analysis-operation-${++nextId}`,
  );

  const first = store.getOrCreate("user-message-1", {
    ...input,
    domains: [...input.domains],
  });
  const retry = store.getOrCreate("user-message-1", {
    ...input,
    request: "  ANALYZE   MY RECENT WORKOUTS. ",
    domains: [...input.domains],
  });
  const separate = store.getOrCreate("user-message-2", {
    ...input,
    domains: [...input.domains],
  });

  assert.equal(retry, first);
  assert.notEqual(separate, first);
  assert.equal(nextId, 2);
});

test("analysis activity suspends idle scheduling and resumes it after success or failure", () => {
  const gate = new AnalysisActivityGate();
  let idleClears = 0;
  let idleSchedules = 0;
  let hardTimerClears = 0;

  gate.scheduleIdleTimer(() => {
    idleSchedules += 1;
  });
  gate.begin(() => {
    idleClears += 1;
  });
  gate.scheduleIdleTimer(() => {
    idleSchedules += 1;
  });

  assert.equal(gate.isInFlight, true);
  assert.equal(idleClears, 1);
  assert.equal(idleSchedules, 1);
  assert.equal(hardTimerClears, 0);

  gate.finish(() => {
    idleSchedules += 1;
  });
  assert.equal(gate.isInFlight, false);
  assert.equal(idleSchedules, 2);

  gate.begin(() => {
    idleClears += 1;
  });
  gate.finish(() => {
    idleSchedules += 1;
  });
  assert.equal(idleClears, 2);
  assert.equal(idleSchedules, 3);
  assert.equal(hardTimerClears, 0);
});

test("overlapping duplicate analysis calls keep idle suspended until both finish", () => {
  const gate = new AnalysisActivityGate();
  let idleClears = 0;
  let idleResumes = 0;

  gate.begin(() => {
    idleClears += 1;
  });
  gate.begin(() => {
    idleClears += 1;
  });
  gate.finish(() => {
    idleResumes += 1;
  });

  assert.equal(gate.isInFlight, true);
  assert.equal(idleClears, 1);
  assert.equal(idleResumes, 0);

  gate.finish(() => {
    idleResumes += 1;
  });

  assert.equal(gate.isInFlight, false);
  assert.equal(idleResumes, 1);
});

test("analysis start requires enough remaining hard-session time", () => {
  assert.equal(
    hasSufficientAnalysisWindow(
      180_000,
      50_000,
      120_000,
      5_000,
    ),
    true,
  );
  assert.equal(
    hasSufficientAnalysisWindow(
      180_000,
      56_000,
      120_000,
      5_000,
    ),
    false,
  );
  assert.equal(
    hasSufficientAnalysisWindow(
      null,
      0,
      120_000,
    ),
    false,
  );
});

test("Luna's global prompt does not inject Calendar status into unrelated analysis failures", () => {
  const instructionsSource = readFileSync(
    new URL("../src/luna/instructions.ts", import.meta.url),
    "utf8",
  );

  assert.doesNotMatch(
    instructionsSource,
    /Clearly mention that Google Calendar is not connected yet/,
  );
});

test("guard rejection cleanup restores analysis activity and forbids a substitute answer", () => {
  const realtimeToolsSource = readFileSync(
    new URL("../../client/src/lib/analysisRealtimeTools.ts", import.meta.url),
    "utf8",
  );
  const instructionsSource = readFileSync(
    new URL("../src/luna/instructions.ts", import.meta.url),
    "utf8",
  );

  assert.match(
    realtimeToolsSource,
    /finally\s*\{\s*options\.finishAnalysis\(\)/,
  );
  assert.match(
    instructionsSource,
    /usage guards are final[\s\S]*Do not provide substitute analysis/,
  );
});
