import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluateProgression,
  progressionTargetsMatch,
} from "../src/fitness/progressionEngine.js";
import {
  progressionPolicySchema,
  type ProgressionAttempt,
} from "../src/fitness/progressionContracts.js";

const target = {
  setType: "working" as const,
  sets: 3,
  repsMin: 8,
  repsMax: 10,
  weight: 70,
  weightUnit: "lb" as const,
};
const policy = {
  strategy: "double_progression" as const,
  loadIncrement: 5,
};

function attempt(
  reps: Array<number | null>,
  options: {
    weights?: number[];
    units?: Array<"lb" | "kg">;
    statuses?: Array<"completed" | "skipped">;
    rpe?: number | null;
  } = {},
): ProgressionAttempt {
  return {
    performedAt: "2026-08-16T12:00:00.000Z",
    targetSets: reps.map((value, index) => ({
      setOrder: index + 1,
      setType: "working",
      status: options.statuses?.[index] ?? "completed",
      reps: value,
      weight: options.weights?.[index] ?? 70,
      weightUnit: options.units?.[index] ?? "lb",
      rpe: options.rpe ?? null,
      rir: null,
    })),
  };
}

function evaluate(
  latestMatchingAttempt: ProgressionAttempt | undefined,
  completedLineageSessionCount = latestMatchingAttempt ? 1 : 0,
) {
  return evaluateProgression({
    currentTarget: target,
    progressionPolicy: policy,
    completedLineageSessionCount,
    latestMatchingAttempt,
  });
}

test("double-progression policy is explicit strict and positively bounded", () => {
  assert.equal(progressionPolicySchema.safeParse(policy).success, true);
  assert.equal(progressionPolicySchema.safeParse({
    strategy: "double_progression",
    loadIncrement: 0,
  }).success, false);
  assert.equal(progressionPolicySchema.safeParse({
    strategy: "double_progression",
    loadIncrement: -5,
  }).success, false);
  assert.equal(progressionPolicySchema.safeParse({
    strategy: "double_progression",
    loadIncrement: 5,
    instruction: "add weight if it feels easy",
  }).success, false);
  assert.equal(progressionPolicySchema.safeParse({
    strategy: "percentage",
    loadIncrement: 5,
  }).success, false);
});

test("unconfigured and missing history states remain explicit", () => {
  assert.equal(evaluateProgression({
    currentTarget: target,
    progressionPolicy: null,
    completedLineageSessionCount: 1,
    latestMatchingAttempt: attempt([10, 10, 10]),
  }).decision, "PROGRESSION_NOT_CONFIGURED");
  assert.equal(evaluate(undefined).decision, "INSUFFICIENT_HISTORY");
  assert.equal(
    evaluate(undefined, 2).decision,
    "AWAITING_ATTEMPT_AT_CURRENT_TARGET",
  );
});

test("clean weighted rep outcomes map to increase hold and review", () => {
  const increase = evaluate(attempt([10, 10, 10]));

  assert.equal(increase.decision, "INCREASE");
  assert.equal(increase.proposedTarget?.weight, 75);
  assert.equal(increase.proposedTarget?.weightUnit, "lb");
  assert.equal(evaluate(attempt([10, 9, 8])).decision, "HOLD");
  assert.equal(evaluate(attempt([8, 8, 8])).decision, "HOLD");
  assert.equal(evaluate(attempt([8, 7, 6])).decision, "REVIEW_REQUIRED");
  assert.equal(
    evaluate(attempt([8, 7, 6])).reasonCode,
    "target_set_below_rep_floor",
  );
});

test("set count completion load and unit mismatches require review", () => {
  assert.equal(evaluate(attempt([10, 10])).reasonCode,
    "target_set_count_mismatch");
  assert.equal(evaluate(attempt([10, 10, 10, 10])).reasonCode,
    "target_set_count_mismatch");
  assert.equal(evaluate(attempt([10, 10, 10], {
    statuses: ["completed", "skipped", "completed"],
  })).reasonCode, "target_set_incomplete");
  assert.equal(evaluate(attempt([10, null, 10])).reasonCode,
    "target_set_reps_missing");
  assert.equal(evaluate(attempt([10, 10, 10], {
    weights: [70, 75, 70],
  })).reasonCode, "target_set_weight_mismatch");
  assert.equal(evaluate(attempt([10, 10, 10], {
    units: ["lb", "kg", "lb"],
  })).reasonCode, "target_set_unit_mismatch");
});

test("RPE and RIR are supporting data rather than progression requirements", () => {
  assert.equal(evaluate(attempt([10, 10, 10])).decision, "INCREASE");
  assert.equal(evaluate(attempt([10, 10, 10], { rpe: 9 })).decision,
    "INCREASE");
});

test("timed distance bodyweight and warmup targets are unsupported", () => {
  for (const currentTarget of [
    { setType: "timed" as const, sets: 3, durationSeconds: 60 },
    { setType: "working" as const, sets: 3, distance: 400, distanceUnit: "m" as const },
    { setType: "working" as const, sets: 3, repsMin: 8, repsMax: 10 },
    { ...target, setType: "warmup" as const },
  ]) {
    assert.equal(evaluateProgression({
      currentTarget,
      progressionPolicy: policy,
      completedLineageSessionCount: 0,
    }).decision, "UNSUPPORTED_TARGET");
  }
});

test("current-target matching uses only stable progression dimensions", () => {
  assert.equal(progressionTargetsMatch({
    ...target,
    targetRpe: 8,
    notes: "Historical note does not control progression matching.",
  }, {
    ...target,
    targetRpe: 9,
  }), true);
  assert.equal(progressionTargetsMatch({ ...target, weight: 65 }, target), false);
  assert.equal(progressionTargetsMatch({ ...target, repsMax: 12 }, target), false);
  assert.equal(progressionTargetsMatch({ ...target, sets: 4 }, target), false);
  assert.equal(progressionTargetsMatch({ ...target, setType: "backoff" }, target), false);
});

test("an increment that exceeds target bounds returns deterministic review", () => {
  const evaluation = evaluateProgression({
    currentTarget: { ...target, weight: 5_000 },
    progressionPolicy: { ...policy, loadIncrement: 5_000 },
    completedLineageSessionCount: 1,
    latestMatchingAttempt: attempt([10, 10, 10], {
      weights: [5_000, 5_000, 5_000],
    }),
  });

  assert.equal(evaluation.decision, "REVIEW_REQUIRED");
  assert.equal(evaluation.reasonCode, "next_weight_out_of_range");
});
