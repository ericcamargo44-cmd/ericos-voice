import type {
  PlannedExerciseTarget,
  WorkoutSetType,
} from "./contracts.js";
import {
  progressionAttemptSchema,
  progressionPolicySchema,
  progressionTargetSchema,
  progressionTargetSummarySchema,
  type ProgressionAttempt,
  type ProgressionDecision,
  type ProgressionPolicy,
  type ProgressionReason,
  type ProgressionTarget,
  type ProgressionTargetSummary,
} from "./progressionContracts.js";

const MAX_WEIGHT = 5_000;
const unsupportedSetTypes = new Set<WorkoutSetType>([
  "warmup",
  "timed",
]);

export type ProgressionEvaluation = {
  decision: ProgressionDecision;
  reasonCode: ProgressionReason;
  currentTarget: ProgressionTargetSummary;
  policy: ProgressionPolicy | null;
  proposedTarget?: ProgressionTarget;
  latestAttempt?: ProgressionAttempt;
  completedLineageSessionCount: number;
};

export type EvaluateProgressionInput = {
  currentTarget: PlannedExerciseTarget;
  progressionPolicy: ProgressionPolicy | null;
  completedLineageSessionCount: number;
  latestMatchingAttempt?: ProgressionAttempt;
};

export function progressionTargetSummary(
  target: PlannedExerciseTarget,
): ProgressionTargetSummary {
  return progressionTargetSummarySchema.parse({
    setType: target.setType ?? "working",
    sets: target.sets,
    repsMin: target.repsMin,
    repsMax: target.repsMax,
    weight: target.weight,
    weightUnit: target.weightUnit,
    durationSeconds: target.durationSeconds,
    distance: target.distance,
    distanceUnit: target.distanceUnit,
  });
}

export function eligibleProgressionTarget(
  target: PlannedExerciseTarget,
): ProgressionTarget | null {
  const setType = target.setType ?? "working";

  if (unsupportedSetTypes.has(setType) ||
      target.durationSeconds !== undefined ||
      target.distance !== undefined ||
      target.distanceUnit !== undefined) {
    return null;
  }

  const parsed = progressionTargetSchema.safeParse({
    setType,
    sets: target.sets,
    repsMin: target.repsMin,
    repsMax: target.repsMax,
    weight: target.weight,
    weightUnit: target.weightUnit,
  });

  return parsed.success ? parsed.data : null;
}

export function progressionTargetsMatch(
  historical: PlannedExerciseTarget | null,
  current: PlannedExerciseTarget,
) {
  if (!historical) {
    return false;
  }

  const historicalTarget = eligibleProgressionTarget(historical);
  const currentTarget = eligibleProgressionTarget(current);

  return historicalTarget !== null &&
    currentTarget !== null &&
    JSON.stringify(historicalTarget) === JSON.stringify(currentTarget);
}

function baseEvaluation(
  input: EvaluateProgressionInput,
  decision: ProgressionDecision,
  reasonCode: ProgressionReason,
): ProgressionEvaluation {
  return {
    decision,
    reasonCode,
    currentTarget: progressionTargetSummary(input.currentTarget),
    policy: input.progressionPolicy,
    completedLineageSessionCount: input.completedLineageSessionCount,
    ...(input.latestMatchingAttempt
      ? { latestAttempt: input.latestMatchingAttempt }
      : {}),
  };
}

export function evaluateProgression(
  rawInput: EvaluateProgressionInput,
): ProgressionEvaluation {
  const policy = rawInput.progressionPolicy === null
    ? null
    : progressionPolicySchema.parse(rawInput.progressionPolicy);
  const attempt = rawInput.latestMatchingAttempt
    ? progressionAttemptSchema.parse(rawInput.latestMatchingAttempt)
    : undefined;
  const input = {
    ...rawInput,
    progressionPolicy: policy,
    latestMatchingAttempt: attempt,
  };

  if (!policy) {
    return baseEvaluation(
      input,
      "PROGRESSION_NOT_CONFIGURED",
      "progression_policy_not_configured",
    );
  }

  const target = eligibleProgressionTarget(input.currentTarget);

  if (!target) {
    const setType = input.currentTarget.setType ?? "working";

    return baseEvaluation(
      input,
      "UNSUPPORTED_TARGET",
      unsupportedSetTypes.has(setType)
        ? "target_set_type_unsupported"
        : "weighted_rep_range_required",
    );
  }

  if (!attempt) {
    return baseEvaluation(
      input,
      input.completedLineageSessionCount > 0
        ? "AWAITING_ATTEMPT_AT_CURRENT_TARGET"
        : "INSUFFICIENT_HISTORY",
      input.completedLineageSessionCount > 0
        ? "current_target_not_attempted"
        : "no_completed_lineage_history",
    );
  }

  if (attempt.targetSets.length !== target.sets) {
    return baseEvaluation(
      input,
      "REVIEW_REQUIRED",
      "target_set_count_mismatch",
    );
  }

  if (attempt.targetSets.some((set) => set.status !== "completed")) {
    return baseEvaluation(
      input,
      "REVIEW_REQUIRED",
      "target_set_incomplete",
    );
  }

  if (attempt.targetSets.some((set) => set.reps === null)) {
    return baseEvaluation(
      input,
      "REVIEW_REQUIRED",
      "target_set_reps_missing",
    );
  }

  if (attempt.targetSets.some((set) => set.weight !== target.weight)) {
    return baseEvaluation(
      input,
      "REVIEW_REQUIRED",
      "target_set_weight_mismatch",
    );
  }

  if (attempt.targetSets.some((set) =>
    set.weightUnit !== target.weightUnit)) {
    return baseEvaluation(
      input,
      "REVIEW_REQUIRED",
      "target_set_unit_mismatch",
    );
  }

  if (attempt.targetSets.some((set) =>
    (set.reps as number) < target.repsMin)) {
    return baseEvaluation(
      input,
      "REVIEW_REQUIRED",
      "target_set_below_rep_floor",
    );
  }

  if (!attempt.targetSets.every((set) =>
    (set.reps as number) >= target.repsMax)) {
    return baseEvaluation(
      input,
      "HOLD",
      "target_sets_remain_within_rep_range",
    );
  }

  const nextWeight = target.weight + policy.loadIncrement;

  if (!Number.isFinite(nextWeight) || nextWeight > MAX_WEIGHT) {
    return baseEvaluation(
      input,
      "REVIEW_REQUIRED",
      "next_weight_out_of_range",
    );
  }

  return {
    ...baseEvaluation(
      input,
      "INCREASE",
      "all_target_sets_reached_rep_ceiling",
    ),
    currentTarget: target,
    proposedTarget: {
      ...target,
      weight: nextWeight,
    },
  };
}
