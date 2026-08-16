import type { EricOSDatabase } from "../db/client.js";
import {
  resolveExerciseIdentity,
} from "./repository.js";
import {
  parseWorkoutImportInputSchema,
  workoutImportMaxExercises,
  workoutImportMaxLines,
  workoutImportMaxSets,
  workoutImportPreviewSchema,
  type ParseWorkoutImportInput,
  type WorkoutImportExercisePreview,
  type WorkoutImportIssue,
  type WorkoutImportPreview,
  type WorkoutImportSetPreview,
} from "./importContracts.js";
import type {
  DistanceUnit,
  WeightUnit,
  WorkoutSetType,
} from "./contracts.js";
import type { WorkoutType } from "../db/schema.js";

type ParserOptions = {
  database: EricOSDatabase;
  defaultWeightUnit: WeightUnit;
  now?: Date;
};

type ParsedSessionMetadata = {
  readiness: number | null;
  energyBefore: number | null;
  energyAfter: number | null;
  sorenessLevel: number | null;
  painLevel: number | null;
  sleepQuality: number | null;
  painNotes: string | null;
};

const sessionTypes = new Map<string, {
  workoutType: WorkoutType;
  sessionName: string | null;
}>([
  ["push", { workoutType: "push", sessionName: null }],
  ["pull", { workoutType: "pull", sessionName: null }],
  ["legs", { workoutType: "legs", sessionName: null }],
  ["upper", { workoutType: "upper", sessionName: null }],
  ["lower", { workoutType: "lower", sessionName: null }],
  ["full body", { workoutType: "mixed", sessionName: "Full Body" }],
  ["mixed", { workoutType: "mixed", sessionName: null }],
  ["basketball", { workoutType: "basketball", sessionName: null }],
  ["cardio", { workoutType: "cardio", sessionName: null }],
  ["recovery", { workoutType: "recovery", sessionName: null }],
  ["mobility", { workoutType: "mobility", sessionName: null }],
  ["other", { workoutType: "other", sessionName: null }],
]);

const setTypeMarkers = new Map<string, WorkoutSetType>([
  ["warmup", "warmup"],
  ["w", "warmup"],
  ["working", "working"],
  ["backoff", "backoff"],
  ["drop", "drop"],
  ["failure", "failure"],
  ["timed", "timed"],
]);

function issue(
  code: string,
  message: string,
  lineNumber: number | null,
  fragment: string | null,
): WorkoutImportIssue {
  return {
    code,
    message,
    lineNumber,
    fragment: fragment?.slice(0, 500) ?? null,
  };
}

function normalizedHeader(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeWeightUnit(value: string | undefined) {
  if (!value) {
    return null;
  }

  return value.toLowerCase().startsWith("kg") ? "kg" : "lb";
}

function consumeEffortSuffix(suffix: string) {
  let remaining = suffix.trim();
  let rpe: number | null = null;
  let rir: number | null = null;

  while (remaining.length > 0) {
    const rpeMatch = remaining.match(
      /^(?:@\s*(?:rpe\s*)?|rpe\s*)(\d+(?:\.\d+)?)(?:\s+|$)/i,
    );
    const rirMatch = remaining.match(
      /^rir\s*(\d+(?:\.\d+)?)(?:\s+|$)/i,
    );

    if (rpeMatch) {
      if (rpe !== null) {
        return { error: "RPE was supplied more than once." } as const;
      }

      rpe = Number(rpeMatch[1]);
      remaining = remaining.slice(rpeMatch[0].length).trim();
      continue;
    }

    if (rirMatch) {
      if (rir !== null) {
        return { error: "RIR was supplied more than once." } as const;
      }

      rir = Number(rirMatch[1]);
      remaining = remaining.slice(rirMatch[0].length).trim();
      continue;
    }

    return { error: "The set suffix is not supported." } as const;
  }

  if (rpe !== null && (rpe < 1 || rpe > 10)) {
    return { error: "RPE must be between 1 and 10." } as const;
  }

  if (rir !== null && (rir < 0 || rir > 10)) {
    return { error: "RIR must be between 0 and 10." } as const;
  }

  return { rpe, rir, error: null } as const;
}

function splitSetType(line: string) {
  const marker = line.match(
    /^(warmup|w|working|backoff|drop|failure|timed)\b\s*/i,
  );

  if (!marker) {
    return { setType: null, remainder: line };
  }

  return {
    setType: setTypeMarkers.get(marker[1].toLowerCase()) ?? null,
    remainder: line.slice(marker[0].length).trim(),
  };
}

function parseSetLine(
  line: string,
  defaultWeightUnit: WeightUnit,
): { set: Omit<WorkoutImportSetPreview, "setOrder"> | null; error: string | null } {
  const { setType: explicitSetType, remainder } = splitSetType(line);
  const bodyweight = remainder.match(
    /^(?:bw|bodyweight)\s*[x×]\s*(\d+)(.*)$/i,
  );

  if (bodyweight) {
    const effort = consumeEffortSuffix(bodyweight[2]);

    if (effort.error) {
      return { set: null, error: effort.error };
    }

    return {
      set: {
        setType: explicitSetType ?? "working",
        reps: Number(bodyweight[1]),
        weight: null,
        weightUnit: null,
        rpe: effort.rpe,
        rir: effort.rir,
        durationSeconds: null,
        distance: null,
        distanceUnit: null,
      },
      error: null,
    };
  }

  const weighted = remainder.match(
    /^(\d+(?:\.\d+)?)\s*(lb|lbs|kg|kgs)?\s*[x×]\s*(\d+)(.*)$/i,
  );

  if (weighted) {
    const effort = consumeEffortSuffix(weighted[4]);

    if (effort.error) {
      return { set: null, error: effort.error };
    }

    return {
      set: {
        setType: explicitSetType ?? "working",
        reps: Number(weighted[3]),
        weight: Number(weighted[1]),
        weightUnit: normalizeWeightUnit(weighted[2]) ?? defaultWeightUnit,
        rpe: effort.rpe,
        rir: effort.rir,
        durationSeconds: null,
        distance: null,
        distanceUnit: null,
      },
      error: null,
    };
  }

  const timed = remainder.match(
    /^(\d+)\s*(?:s|sec|secs|second|seconds)\b(.*)$/i,
  );

  if (timed) {
    const effort = consumeEffortSuffix(timed[2]);

    if (effort.error) {
      return { set: null, error: effort.error };
    }

    return {
      set: {
        setType: explicitSetType ?? "timed",
        reps: null,
        weight: null,
        weightUnit: null,
        rpe: effort.rpe,
        rir: effort.rir,
        durationSeconds: Number(timed[1]),
        distance: null,
        distanceUnit: null,
      },
      error: null,
    };
  }

  const distance = remainder.match(
    /^(\d+(?:\.\d+)?)\s*(m|km|ft|mi)\b(.*)$/i,
  );

  if (distance) {
    const effort = consumeEffortSuffix(distance[3]);

    if (effort.error) {
      return { set: null, error: effort.error };
    }

    return {
      set: {
        setType: explicitSetType ?? "working",
        reps: null,
        weight: null,
        weightUnit: null,
        rpe: effort.rpe,
        rir: effort.rir,
        durationSeconds: null,
        distance: Number(distance[1]),
        distanceUnit: distance[2].toLowerCase() as DistanceUnit,
      },
      error: null,
    };
  }

  return { set: null, error: null };
}

function looksAmbiguous(line: string) {
  return /\b(?:around|about|approximately|approx)\b|~|\?|\b\d+(?:\.\d+)?\s+or\s+\d/i
    .test(line);
}

function looksLikePerformance(line: string) {
  return /\d\s*[x×]\s*|\b(?:rep|reps|rpe|rir|sec|secs|second|seconds|mi|km|ft)\b|^\s*\d+\s+sets?\b/i
    .test(line);
}

function looksLikeFreeformNote(line: string) {
  return /\b(?:felt|feels|feeling|hard|easy|note)\b/i.test(line) ||
    /[.!]$/.test(line);
}

function assignMetadata(
  line: string,
  lineNumber: number,
  metadata: ParsedSessionMetadata,
  validationErrors: WorkoutImportIssue[],
) {
  const match = line.match(
    /^(readiness|energy(?:\s+(?:before|after))?|soreness|pain|sleep)\s*(\d+(?:\.\d+)?)\s*(?:\/\s*10)?$/i,
  );
  const detailedPain = line.match(
    /^(.+?)\s+pain\s+(\d+(?:\.\d+)?)\s*(?:\/\s*10)?$/i,
  );

  if (!match && !detailedPain) {
    return false;
  }

  const label = match?.[1].toLowerCase() ?? "pain";
  const numeric = Number(match?.[2] ?? detailedPain?.[2]);
  const integerRequired = !Number.isInteger(numeric);
  const allowsZero = label === "soreness" || label === "pain";
  const minimum = allowsZero ? 0 : 1;

  if (integerRequired || numeric < minimum || numeric > 10) {
    validationErrors.push(issue(
      "INVALID_SESSION_SCALE",
      `${label} must be a whole number between ${minimum} and 10.`,
      lineNumber,
      line,
    ));
    return true;
  }

  switch (label) {
    case "readiness":
      metadata.readiness = numeric;
      break;
    case "energy":
    case "energy before":
      metadata.energyBefore = numeric;
      break;
    case "energy after":
      metadata.energyAfter = numeric;
      break;
    case "soreness":
      metadata.sorenessLevel = numeric;
      break;
    case "pain":
      metadata.painLevel = numeric;
      if (detailedPain?.[1]) {
        metadata.painNotes = detailedPain[1].trim();
      }
      break;
    case "sleep":
      metadata.sleepQuality = numeric;
      break;
  }

  return true;
}

export function parseWorkoutImport(
  input: ParseWorkoutImportInput,
  options: ParserOptions,
): WorkoutImportPreview {
  const parsed = parseWorkoutImportInputSchema.parse(input);
  const lines = parsed.rawNote.replace(/\r\n?/g, "\n").split("\n");
  const warnings: WorkoutImportIssue[] = [];
  const ambiguities: WorkoutImportIssue[] = [];
  const validationErrors: WorkoutImportIssue[] = [];
  const exercises: WorkoutImportExercisePreview[] = [];
  const metadata: ParsedSessionMetadata = {
    readiness: null,
    energyBefore: null,
    energyAfter: null,
    sorenessLevel: null,
    painLevel: null,
    sleepQuality: null,
    painNotes: null,
  };
  let detectedSession: {
    workoutType: WorkoutType;
    sessionName: string | null;
  } | null = null;
  let currentExercise: WorkoutImportExercisePreview | null = null;
  let totalSets = 0;

  if (lines.length > workoutImportMaxLines) {
    validationErrors.push(issue(
      "TOO_MANY_LINES",
      `Workout notes may not exceed ${workoutImportMaxLines} lines.`,
      null,
      null,
    ));
  }

  for (const [index, rawLine] of lines.slice(0, workoutImportMaxLines).entries()) {
    const lineNumber = index + 1;
    const line = rawLine.trim();

    if (!line) {
      continue;
    }

    if (line.length > 500) {
      validationErrors.push(issue(
        "LINE_TOO_LONG",
        "A workout-note line may not exceed 500 characters.",
        lineNumber,
        line,
      ));
      continue;
    }

    const header = sessionTypes.get(normalizedHeader(line));

    if (header && exercises.length === 0 && currentExercise === null) {
      if (detectedSession) {
        warnings.push(issue(
          "DUPLICATE_SESSION_HEADER",
          "An additional session header was ignored.",
          lineNumber,
          line,
        ));
      } else {
        detectedSession = header;
      }
      continue;
    }

    if (assignMetadata(
      line,
      lineNumber,
      metadata,
      validationErrors,
    )) {
      continue;
    }

    if (/^\d+\s+sets?\b/i.test(line)) {
      ambiguities.push(issue(
        "AGGREGATE_SET_DATA",
        "Aggregate set counts cannot be converted into individual performed sets.",
        lineNumber,
        line,
      ));
      continue;
    }

    if (looksAmbiguous(line) && looksLikePerformance(line)) {
      ambiguities.push(issue(
        "AMBIGUOUS_PERFORMANCE",
        "This performance line contains uncertainty and must be rewritten or removed.",
        lineNumber,
        line,
      ));
      continue;
    }

    const parsedSet = parseSetLine(line, options.defaultWeightUnit);

    if (parsedSet.set || parsedSet.error) {
      if (!currentExercise) {
        validationErrors.push(issue(
          "SET_WITHOUT_EXERCISE",
          "A set must appear underneath an exercise heading.",
          lineNumber,
          line,
        ));
        continue;
      }

      if (parsedSet.error || !parsedSet.set) {
        ambiguities.push(issue(
          "INVALID_SET_SUFFIX",
          parsedSet.error ?? "The set could not be parsed.",
          lineNumber,
          line,
        ));
        continue;
      }

      if (totalSets >= workoutImportMaxSets) {
        validationErrors.push(issue(
          "TOO_MANY_SETS",
          `An import may not exceed ${workoutImportMaxSets} sets.`,
          lineNumber,
          line,
        ));
        continue;
      }

      const set = parsedSet.set;
      currentExercise.sets.push({
        ...set,
        setOrder: currentExercise.sets.length + 1,
      });
      totalSets += 1;
      continue;
    }

    if (looksLikePerformance(line)) {
      ambiguities.push(issue(
        "UNSUPPORTED_PERFORMANCE",
        "This line looks like performance data but does not match the supported shorthand.",
        lineNumber,
        line,
      ));
      continue;
    }

    if (looksLikeFreeformNote(line)) {
      warnings.push(issue(
        "UNSUPPORTED_NOTE",
        "This free-form note will not be imported as a performance value.",
        lineNumber,
        line,
      ));
      continue;
    }

    if (line.length > 200) {
      validationErrors.push(issue(
        "EXERCISE_NAME_TOO_LONG",
        "An exercise heading may not exceed 200 characters.",
        lineNumber,
        line,
      ));
      continue;
    }

    if (exercises.length >= workoutImportMaxExercises) {
      validationErrors.push(issue(
        "TOO_MANY_EXERCISES",
        `An import may not exceed ${workoutImportMaxExercises} exercises.`,
        lineNumber,
        line,
      ));
      continue;
    }

    const identity = resolveExerciseIdentity(line, options.database);
    currentExercise = {
      exerciseOrder: exercises.length + 1,
      sourceName: line,
      canonicalName: identity?.canonicalName ?? null,
      matched: identity !== null,
      sets: [],
    };
    exercises.push(currentExercise);
  }

  for (const exercise of exercises) {
    if (exercise.sets.length === 0) {
      validationErrors.push(issue(
        "EXERCISE_WITHOUT_SETS",
        `${exercise.sourceName} has no supported performed sets.`,
        null,
        exercise.sourceName,
      ));
    }

    if (!exercise.matched) {
      warnings.push(issue(
        "UNMATCHED_EXERCISE",
        `${exercise.sourceName} is not in the exercise catalog and requires explicit creation confirmation.`,
        null,
        exercise.sourceName,
      ));
    }
  }

  const workoutType = parsed.workoutTypeOverride ??
    detectedSession?.workoutType ?? null;

  if (!workoutType) {
    validationErrors.push(issue(
      "SESSION_TYPE_REQUIRED",
      "Add a supported session heading or choose a workout type override.",
      null,
      null,
    ));
  }

  if (exercises.length === 0) {
    validationErrors.push(issue(
      "EXERCISE_REQUIRED",
      "The note must contain at least one exercise with an individual set.",
      null,
      null,
    ));
  }

  if (parsed.workoutTypeOverride && detectedSession &&
      parsed.workoutTypeOverride !== detectedSession.workoutType) {
    warnings.push(issue(
      "TYPE_OVERRIDE_APPLIED",
      "The explicit workout type override replaced the note heading.",
      null,
      null,
    ));
  }

  const preview = {
    mode: "new_completed" as const,
    session: {
      workoutType,
      sessionName: detectedSession?.sessionName ?? null,
      performedAt: parsed.performedAt
        ? new Date(parsed.performedAt).toISOString()
        : (options.now ?? new Date()).toISOString(),
      ...metadata,
    },
    exercises,
    warnings,
    ambiguities,
    validationErrors,
    exerciseCount: exercises.length,
    setCount: totalSets,
    unmatchedExerciseCount: exercises.filter(
      (exercise) => !exercise.matched,
    ).length,
    warningCount: warnings.length,
    unresolvedCount: ambiguities.length + validationErrors.length,
    canConfirm: ambiguities.length === 0 && validationErrors.length === 0,
  };

  return workoutImportPreviewSchema.parse(preview);
}
