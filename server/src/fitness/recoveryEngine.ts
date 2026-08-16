import type {
  ProgressionDecision,
} from "./progressionContracts.js";
import {
  defaultRecoveryPolicy,
  recoveryPolicySchema,
  recoverySignalSchema,
  type RecoveryCombinedDecision,
  type RecoveryDecision,
  type RecoveryPolicy,
  type RecoveryReason,
  type RecoverySignals,
} from "./recoveryContracts.js";

export type RecoveryEvaluation = {
  decision: RecoveryDecision;
  reasonCodes: RecoveryReason[];
  missingRequiredSignals: Array<"readiness" | "painLevel">;
  signals: RecoverySignals;
  policy: RecoveryPolicy;
};

export function evaluateRecovery(
  rawSignals: RecoverySignals,
  rawPolicy: RecoveryPolicy = defaultRecoveryPolicy,
): RecoveryEvaluation {
  const signals = recoverySignalSchema.parse(rawSignals);
  const policy = recoveryPolicySchema.parse(rawPolicy);
  const reviewReasons: RecoveryReason[] = [];

  if (signals.readiness !== null &&
      signals.readiness <= policy.readinessReviewAtOrBelow) {
    reviewReasons.push("VERY_LOW_READINESS");
  }
  if (signals.energyBefore !== null &&
      signals.energyBefore <= policy.energyReviewAtOrBelow) {
    reviewReasons.push("VERY_LOW_ENERGY");
  }
  if (signals.sleepQuality !== null &&
      signals.sleepQuality <= policy.sleepReviewAtOrBelow) {
    reviewReasons.push("VERY_LOW_SLEEP");
  }
  if (signals.sorenessLevel !== null &&
      signals.sorenessLevel >= policy.sorenessReviewAtOrAbove) {
    reviewReasons.push("HIGH_SORENESS");
  }
  if (signals.painLevel !== null &&
      signals.painLevel >= policy.painReviewAtOrAbove) {
    reviewReasons.push("HIGH_PAIN");
  }

  const missingRequiredSignals = policy.requiredSignals.filter(
    (signal) => signals[signal] === null,
  );

  if (reviewReasons.length > 0) {
    return {
      decision: "REVIEW_REQUIRED",
      reasonCodes: reviewReasons,
      missingRequiredSignals,
      signals,
      policy,
    };
  }

  if (missingRequiredSignals.length > 0) {
    return {
      decision: "INSUFFICIENT_DATA",
      reasonCodes: missingRequiredSignals.map((signal) =>
        signal === "readiness" ? "MISSING_READINESS" : "MISSING_PAIN"),
      missingRequiredSignals,
      signals,
      policy,
    };
  }

  const cautionReasons: RecoveryReason[] = [];

  if ((signals.readiness as number) < policy.minimumReadinessForProceed) {
    cautionReasons.push("LOW_READINESS");
  }
  if (signals.energyBefore !== null &&
      signals.energyBefore < policy.minimumEnergyForProceed) {
    cautionReasons.push("LOW_ENERGY");
  }
  if (signals.sleepQuality !== null &&
      signals.sleepQuality < policy.minimumSleepForProceed) {
    cautionReasons.push("LOW_SLEEP");
  }
  if (signals.sorenessLevel !== null &&
      signals.sorenessLevel > policy.maximumSorenessForProceed) {
    cautionReasons.push("ELEVATED_SORENESS");
  }
  if ((signals.painLevel as number) > policy.maximumPainForProceed) {
    cautionReasons.push("ELEVATED_PAIN");
  }

  return {
    decision: cautionReasons.length > 0 ? "CAUTION" : "PROCEED",
    reasonCodes: cautionReasons.length > 0
      ? cautionReasons
      : ["WITHIN_NORMAL_THRESHOLDS"],
    missingRequiredSignals,
    signals,
    policy,
  };
}

export function overlayRecoveryOnProgression(
  progressionDecision: ProgressionDecision,
  recoveryDecision: RecoveryDecision | "NO_ACTIVE_WORKOUT",
): {
  combinedDecision: RecoveryCombinedDecision;
  recoveryAwareApplyGuidance:
    | "ELIGIBLE"
    | "CAUTION"
    | "BLOCKED"
    | "NOT_APPLICABLE";
} {
  if (progressionDecision !== "INCREASE") {
    return {
      combinedDecision: progressionDecision,
      recoveryAwareApplyGuidance: "NOT_APPLICABLE",
    };
  }

  switch (recoveryDecision) {
    case "PROCEED":
      return {
        combinedDecision: "PROGRESSION_AVAILABLE",
        recoveryAwareApplyGuidance: "ELIGIBLE",
      };
    case "CAUTION":
      return {
        combinedDecision: "PROGRESSION_AVAILABLE_BUT_CAUTION",
        recoveryAwareApplyGuidance: "CAUTION",
      };
    case "REVIEW_REQUIRED":
      return {
        combinedDecision: "RECOVERY_REVIEW_REQUIRED",
        recoveryAwareApplyGuidance: "BLOCKED",
      };
    case "INSUFFICIENT_DATA":
      return {
        combinedDecision: "RECOVERY_DATA_REQUIRED",
        recoveryAwareApplyGuidance: "BLOCKED",
      };
    case "NO_ACTIVE_WORKOUT":
      return {
        combinedDecision: "NO_ACTIVE_WORKOUT",
        recoveryAwareApplyGuidance: "BLOCKED",
      };
  }
}
