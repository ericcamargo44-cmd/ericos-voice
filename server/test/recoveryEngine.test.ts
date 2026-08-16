import assert from "node:assert/strict";
import test from "node:test";

import {
  defaultRecoveryPolicy,
  evaluateRecovery,
  overlayRecoveryOnProgression,
  recoveryPolicySchema,
  recoverySignalSchema,
  updateWorkoutRecoveryCheckinInputSchema,
} from "../src/fitness/index.js";

const normalSignals = {
  readiness: 8,
  energyBefore: 8,
  sleepQuality: 8,
  sorenessLevel: 2,
  painLevel: 0,
};

test("recovery contracts enforce strict explicit numeric inputs", () => {
  assert.equal(recoverySignalSchema.safeParse(normalSignals).success, true);
  assert.equal(recoverySignalSchema.safeParse({
    ...normalSignals,
    diagnosis: "overtrained",
  }).success, false);
  assert.equal(recoverySignalSchema.safeParse({
    ...normalSignals,
    painLevel: 11,
  }).success, false);
  assert.equal(updateWorkoutRecoveryCheckinInputSchema.safeParse({
    operationId: "recovery-valid-input",
    readiness: 7,
    sleepQuality: 5,
    sorenessLevel: 0,
    painLevel: 0,
  }).success, true);
  assert.equal(updateWorkoutRecoveryCheckinInputSchema.safeParse({
    operationId: "recovery-empty-input",
  }).success, false);
  assert.equal(updateWorkoutRecoveryCheckinInputSchema.safeParse({
    operationId: "recovery-prose-input",
    sleepQuality: "barely slept",
  }).success, false);
  assert.equal(recoveryPolicySchema.safeParse({
    ...defaultRecoveryPolicy,
    painReviewAtOrAbove: 2,
  }).success, false);
});

test("normal required signals proceed without fabricating optional values", () => {
  const evaluation = evaluateRecovery({
    readiness: 8,
    energyBefore: null,
    sleepQuality: null,
    sorenessLevel: null,
    painLevel: 0,
  });

  assert.equal(evaluation.decision, "PROCEED");
  assert.deepEqual(evaluation.reasonCodes, ["WITHIN_NORMAL_THRESHOLDS"]);
  assert.deepEqual(evaluation.missingRequiredSignals, []);
  assert.equal(evaluation.signals.energyBefore, null);
  assert.equal(evaluation.signals.sleepQuality, null);
  assert.equal(evaluation.signals.sorenessLevel, null);
});

test("moderate recovery signals produce transparent deterministic caution", () => {
  const oneSignal = evaluateRecovery({
    ...normalSignals,
    sleepQuality: 4,
  });
  const multipleSignals = evaluateRecovery({
    ...normalSignals,
    readiness: 5,
    energyBefore: 4,
    sleepQuality: 4,
    sorenessLevel: 6,
    painLevel: 1,
  });
  const moderatePain = evaluateRecovery({
    readiness: 10,
    energyBefore: 10,
    sleepQuality: 10,
    sorenessLevel: 0,
    painLevel: 3,
  });

  assert.equal(oneSignal.decision, "CAUTION");
  assert.deepEqual(oneSignal.reasonCodes, ["LOW_SLEEP"]);
  assert.equal(multipleSignals.decision, "CAUTION");
  assert.deepEqual(multipleSignals.reasonCodes, [
    "LOW_READINESS",
    "LOW_ENERGY",
    "LOW_SLEEP",
    "ELEVATED_SORENESS",
  ]);
  assert.equal(moderatePain.decision, "CAUTION");
  assert.deepEqual(moderatePain.reasonCodes, ["ELEVATED_PAIN"]);
});

test("elevated pain independently requires review despite strong signals", () => {
  const evaluation = evaluateRecovery({
    readiness: 10,
    energyBefore: 10,
    sleepQuality: 10,
    sorenessLevel: 0,
    painLevel: 7,
  });

  assert.equal(evaluation.decision, "REVIEW_REQUIRED");
  assert.deepEqual(evaluation.reasonCodes, ["HIGH_PAIN"]);
});

test("review thresholds remain per-signal rather than an opaque average", () => {
  const evaluation = evaluateRecovery({
    readiness: 2,
    energyBefore: 2,
    sleepQuality: 2,
    sorenessLevel: 8,
    painLevel: 5,
  });

  assert.equal(evaluation.decision, "REVIEW_REQUIRED");
  assert.deepEqual(evaluation.reasonCodes, [
    "VERY_LOW_READINESS",
    "VERY_LOW_ENERGY",
    "VERY_LOW_SLEEP",
    "HIGH_SORENESS",
    "HIGH_PAIN",
  ]);
  assert.equal("score" in evaluation, false);
});

test("missing readiness or pain remains explicit and conservative", () => {
  const evaluation = evaluateRecovery({
    readiness: null,
    energyBefore: 8,
    sleepQuality: null,
    sorenessLevel: null,
    painLevel: null,
  });

  assert.equal(evaluation.decision, "INSUFFICIENT_DATA");
  assert.deepEqual(evaluation.missingRequiredSignals, [
    "readiness",
    "painLevel",
  ]);
  assert.deepEqual(evaluation.reasonCodes, [
    "MISSING_READINESS",
    "MISSING_PAIN",
  ]);

  const independentlyHighPain = evaluateRecovery({
    readiness: null,
    energyBefore: null,
    sleepQuality: null,
    sorenessLevel: null,
    painLevel: 7,
  });

  assert.equal(independentlyHighPain.decision, "REVIEW_REQUIRED");
  assert.deepEqual(independentlyHighPain.reasonCodes, ["HIGH_PAIN"]);
  assert.deepEqual(independentlyHighPain.missingRequiredSignals, [
    "readiness",
  ]);
});

test("recovery overlay never upgrades or replaces performance decisions", () => {
  assert.deepEqual(overlayRecoveryOnProgression("INCREASE", "PROCEED"), {
    combinedDecision: "PROGRESSION_AVAILABLE",
    recoveryAwareApplyGuidance: "ELIGIBLE",
  });
  assert.deepEqual(overlayRecoveryOnProgression("INCREASE", "CAUTION"), {
    combinedDecision: "PROGRESSION_AVAILABLE_BUT_CAUTION",
    recoveryAwareApplyGuidance: "CAUTION",
  });
  assert.deepEqual(
    overlayRecoveryOnProgression("INCREASE", "REVIEW_REQUIRED"),
    {
      combinedDecision: "RECOVERY_REVIEW_REQUIRED",
      recoveryAwareApplyGuidance: "BLOCKED",
    },
  );
  assert.deepEqual(
    overlayRecoveryOnProgression("INCREASE", "INSUFFICIENT_DATA"),
    {
      combinedDecision: "RECOVERY_DATA_REQUIRED",
      recoveryAwareApplyGuidance: "BLOCKED",
    },
  );
  assert.deepEqual(
    overlayRecoveryOnProgression("INCREASE", "NO_ACTIVE_WORKOUT"),
    {
      combinedDecision: "NO_ACTIVE_WORKOUT",
      recoveryAwareApplyGuidance: "BLOCKED",
    },
  );
  assert.equal(
    overlayRecoveryOnProgression("HOLD", "PROCEED").combinedDecision,
    "HOLD",
  );
  assert.equal(
    overlayRecoveryOnProgression("REVIEW_REQUIRED", "PROCEED")
      .combinedDecision,
    "REVIEW_REQUIRED",
  );
  assert.equal(
    overlayRecoveryOnProgression(
      "PROGRESSION_NOT_CONFIGURED",
      "PROCEED",
    ).combinedDecision,
    "PROGRESSION_NOT_CONFIGURED",
  );
});
