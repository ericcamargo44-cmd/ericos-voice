import {
  and,
  desc,
  eq,
} from "drizzle-orm";

import type {
  AssembledContext,
} from "../analysis/context/types.js";
import {
  TerraError,
} from "../ai/terra/index.js";
import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import {
  workoutSessionExercises,
  workoutSessions,
  workoutTemplateExercises,
  workoutTemplates,
} from "../db/schema.js";
import {
  getCurrentWorkout,
} from "./activeWorkout.js";
import {
  fitnessCoachContextBundleSchema,
  fitnessCoachRequestSchema,
  type FitnessCoachContextBundle,
  type FitnessCoachMode,
  type FitnessCoachRequest,
} from "./fitnessCoachContracts.js";
import {
  evaluateTemplateProgression,
} from "./progressionService.js";
import {
  getWorkoutSession,
  resolveExerciseIdentity,
  type WorkoutSessionRead,
} from "./repository.js";
import {
  evaluateCurrentWorkoutReadiness,
} from "./recoveryService.js";
import {
  getWorkoutTemplate,
} from "./templateRepository.js";
import {
  normalizeWorkoutTemplateName,
} from "./templateContracts.js";

export const fitnessCoachContextLimits = {
  maxSameTemplateSessions: 8,
  maxExerciseAttempts: 10,
  maxTemplateExercises: 20,
  maxExercisesPerSession: 20,
  maxSetsPerExercise: 12,
  maxContextBytes: 24 * 1024,
} as const;

const defaultHistoryLimits: Record<FitnessCoachMode, number> = {
  SESSION_COACHING: 5,
  PLATEAU_ANALYSIS: 10,
  PROGRAM_REVIEW: 5,
  RECOVERY_ANALYSIS: 8,
  PROGRESS_REVIEW: 8,
};

export class FitnessCoachContextError extends Error {
  readonly code:
    | "FITNESS_COACH_TEMPLATE_NOT_FOUND"
    | "FITNESS_COACH_TEMPLATE_AMBIGUOUS"
    | "FITNESS_COACH_EXERCISE_NOT_FOUND";

  constructor(
    code: FitnessCoachContextError["code"],
    message: string,
  ) {
    super(message);
    this.name = "FitnessCoachContextError";
    this.code = code;
  }
}

function numericRecovery(session: WorkoutSessionRead) {
  return {
    readiness: session.readiness,
    energyBefore: session.energyBefore,
    energyAfter: session.energyAfter,
    sorenessLevel: session.sorenessLevel,
    painLevel: session.painLevel,
    sleepQuality: session.sleepQuality,
  };
}

function evidenceLabel(session: WorkoutSessionRead) {
  const name = session.sessionName ?? session.workoutType;
  return `${name} — ${session.performedAt.toISOString().slice(0, 10)}`;
}

function projectSession(
  session: WorkoutSessionRead,
  exerciseId?: string,
) {
  const relevantExercises = exerciseId
    ? session.exercises.filter((exercise) =>
        exercise.exerciseId === exerciseId)
    : session.exercises;
  const selectedExercises = relevantExercises.slice(
    0,
    fitnessCoachContextLimits.maxExercisesPerSession,
  );

  return {
    evidenceLabel: evidenceLabel(session),
    performedAt: session.performedAt.toISOString(),
    sessionName: session.sessionName,
    workoutType: session.workoutType,
    status: session.status,
    durationMinutes: session.durationMinutes,
    recovery: numericRecovery(session),
    exercises: selectedExercises.map((exercise) => ({
      exerciseOrder: exercise.exerciseOrder,
      exerciseName: exercise.exercise.canonicalName,
      plannedTarget: exercise.plannedTarget,
      sets: exercise.sets.slice(
        0,
        fitnessCoachContextLimits.maxSetsPerExercise,
      ).map((set) => ({
        setOrder: set.setOrder,
        setType: set.setType,
        status: set.status,
        reps: set.reps,
        weight: set.weight,
        weightUnit: set.weightUnit,
        rpe: set.rpe,
        rir: set.rir,
        durationSeconds: set.durationSeconds,
        distance: set.distance,
        distanceUnit: set.distanceUnit,
      })),
      setsTruncated:
        exercise.sets.length >
          fitnessCoachContextLimits.maxSetsPerExercise,
    })),
    exercisesTruncated:
      relevantExercises.length >
        fitnessCoachContextLimits.maxExercisesPerSession,
  };
}

function findTemplateRow(
  templateName: string,
  database: EricOSDatabase,
) {
  const normalized = normalizeWorkoutTemplateName(templateName);

  return database.select().from(workoutTemplates)
    .where(eq(workoutTemplates.normalizedName, normalized))
    .limit(1).all()[0] ?? null;
}

function inferTemplateForExercise(
  exerciseId: string,
  database: EricOSDatabase,
) {
  const rows = database.select({ template: workoutTemplates })
    .from(workoutTemplateExercises)
    .innerJoin(
      workoutTemplates,
      eq(workoutTemplateExercises.templateId, workoutTemplates.id),
    )
    .where(and(
      eq(workoutTemplateExercises.exerciseId, exerciseId),
      eq(workoutTemplates.status, "active"),
    ))
    .limit(2).all();

  if (rows.length > 1) {
    throw new FitnessCoachContextError(
      "FITNESS_COACH_TEMPLATE_AMBIGUOUS",
      "That exercise belongs to more than one active template. Name the template to analyze.",
    );
  }

  return rows[0]?.template ?? null;
}

function resolveTargets(
  request: FitnessCoachRequest,
  active: WorkoutSessionRead | null,
  database: EricOSDatabase,
) {
  const exercise = request.exerciseName
    ? resolveExerciseIdentity(request.exerciseName, database)
    : null;

  if (request.exerciseName && !exercise) {
    throw new FitnessCoachContextError(
      "FITNESS_COACH_EXERCISE_NOT_FOUND",
      "The requested exercise was not found. Use an exact canonical name or saved alias.",
    );
  }

  let template = request.templateName
    ? findTemplateRow(request.templateName, database)
    : null;

  if (request.templateName && !template) {
    throw new FitnessCoachContextError(
      "FITNESS_COACH_TEMPLATE_NOT_FOUND",
      "The requested workout template was not found.",
    );
  }

  if (!template && request.mode === "SESSION_COACHING" &&
      active?.sourceTemplateId) {
    template = database.select().from(workoutTemplates)
      .where(eq(workoutTemplates.id, active.sourceTemplateId))
      .limit(1).all()[0] ?? null;
  }

  if (!template && request.mode === "PLATEAU_ANALYSIS" && exercise) {
    template = inferTemplateForExercise(exercise.id, database);
  }

  return { exercise, template };
}

function selectHistoricalSessions(
  input: {
    templateId?: string;
    exerciseId?: string;
    limit: number;
  },
  database: EricOSDatabase,
) {
  const predicates = [eq(workoutSessions.status, "completed")];

  if (input.templateId) {
    predicates.push(eq(workoutSessions.sourceTemplateId, input.templateId));
  }

  if (input.exerciseId) {
    predicates.push(eq(workoutSessionExercises.exerciseId, input.exerciseId));
  }

  const query = input.exerciseId
    ? database.selectDistinct({ id: workoutSessions.id })
        .from(workoutSessions)
        .innerJoin(
          workoutSessionExercises,
          eq(
            workoutSessionExercises.workoutSessionId,
            workoutSessions.id,
          ),
        )
    : database.selectDistinct({ id: workoutSessions.id })
        .from(workoutSessions);
  const rows = query.where(and(...predicates))
    .orderBy(desc(workoutSessions.performedAt))
    .limit(input.limit + 1)
    .all();

  return {
    sessions: rows.slice(0, input.limit).flatMap(({ id }) => {
      const session = getWorkoutSession(id, database);
      return session ? [session] : [];
    }).reverse(),
    truncated: rows.length > input.limit,
  };
}

function projectTemplate(
  templateName: string,
  database: EricOSDatabase,
) {
  const template = getWorkoutTemplate({ templateName }, database);

  if (!template) {
    throw new FitnessCoachContextError(
      "FITNESS_COACH_TEMPLATE_NOT_FOUND",
      "The requested workout template was not found.",
    );
  }

  const selectedExercises = template.exercises.slice(
    0,
    fitnessCoachContextLimits.maxTemplateExercises,
  );

  return {
    evidenceLabel: `Current template — ${template.name}`,
    name: template.name,
    workoutType: template.workoutType,
    status: template.status,
    exercises: selectedExercises.map((exercise) => ({
      exerciseOrder: exercise.exerciseOrder,
      exerciseName: exercise.exerciseName,
      plannedTarget: exercise.plannedTarget,
      progressionPolicy: exercise.progressionPolicy,
    })),
    exercisesTruncated:
      template.exercises.length >
        fitnessCoachContextLimits.maxTemplateExercises,
  };
}

function projectProgression(
  templateName: string,
  exerciseNames: string[],
  historyLimit: number,
  database: EricOSDatabase,
) {
  return exerciseNames.slice(
    0,
    fitnessCoachContextLimits.maxTemplateExercises,
  ).map((exerciseName) => {
    const evaluation = evaluateTemplateProgression({
      templateName,
      exerciseName,
      historyLimit,
      includeArchived: true,
    }, database);

    return {
      evidenceLabel: `Current progression state — ${evaluation.exerciseName}`,
      templateName: evaluation.templateName,
      exerciseName: evaluation.exerciseName,
      decision: evaluation.decision,
      reasonCode: evaluation.reasonCode,
      currentTarget: evaluation.currentTarget,
      ...("proposedTarget" in evaluation
        ? { proposedTarget: evaluation.proposedTarget }
        : {}),
      completedLineageSessionCount:
        evaluation.completedLineageSessionCount,
    };
  });
}

function projectRecovery(database: EricOSDatabase) {
  const recovery = evaluateCurrentWorkoutReadiness(database);

  if (!recovery.active) {
    return {
      evidenceLabel: "Today's recovery check-in",
      state: "NO_ACTIVE_WORKOUT" as const,
      decision: null,
      reasonCodes: [],
      missingRequiredSignals: [],
      signals: null,
    };
  }

  return {
    evidenceLabel: "Today's recovery check-in",
    state: "ACTIVE_WORKOUT" as const,
    decision: recovery.evaluation.decision,
    reasonCodes: recovery.evaluation.reasonCodes,
    missingRequiredSignals:
      recovery.evaluation.missingRequiredSignals,
    signals: recovery.evaluation.signals,
  };
}

function bundleBytes(bundle: FitnessCoachContextBundle) {
  return Buffer.byteLength(JSON.stringify(bundle), "utf8");
}

export class FitnessCoachContextAssembler {
  constructor(
    private readonly database: EricOSDatabase = getDatabase(),
  ) {}

  async assemble(input: unknown): Promise<AssembledContext> {
    const request = fitnessCoachRequestSchema.parse(input);
    const active = getCurrentWorkout(this.database);
    const { exercise, template } = resolveTargets(
      request,
      active,
      this.database,
    );
    const requestedLimit = Math.min(
      request.historyLimit ?? defaultHistoryLimits[request.mode],
      request.mode === "PLATEAU_ANALYSIS"
        ? fitnessCoachContextLimits.maxExerciseAttempts
        : fitnessCoachContextLimits.maxSameTemplateSessions,
    );
    const templateProjection = template
      ? projectTemplate(template.name, this.database)
      : null;
    const progressionNames = request.mode === "PLATEAU_ANALYSIS" && exercise
      ? [exercise.canonicalName]
      : templateProjection?.exercises.map((item) => item.exerciseName) ?? [];
    const includeProgression = [
      "SESSION_COACHING",
      "PLATEAU_ANALYSIS",
      "PROGRAM_REVIEW",
      "PROGRESS_REVIEW",
    ].includes(request.mode);
    const historySelection = selectHistoricalSessions({
      templateId: template?.id,
      exerciseId: exercise?.id,
      limit: requestedLimit,
    }, this.database);
    const history = historySelection.sessions.map((session) =>
      projectSession(session, exercise?.id));
    const bundle = fitnessCoachContextBundleSchema.parse({
      mode: request.mode,
      userQuestion: request.question,
      deterministicFacts: {
        activeSession: request.mode === "SESSION_COACHING" && active
          ? projectSession(active)
          : null,
        template: templateProjection,
        progression: includeProgression && template
          ? projectProgression(
              template.name,
              progressionNames,
              requestedLimit,
              this.database,
            )
          : [],
        recovery: ["SESSION_COACHING", "RECOVERY_ANALYSIS"]
          .includes(request.mode)
          ? projectRecovery(this.database)
          : null,
      },
      historicalEvidence: history,
      constraints: [
        "Deterministic facts are authoritative; interpretation is advisory.",
        "Recorded and planned performance must remain distinct.",
        "Progression and recovery decisions must not be upgraded or rewritten.",
        "Recommendations require a separate explicit user-approved local action.",
        "No diagnosis, medical clearance, hidden score, web fallback, or template mutation.",
      ],
      contextTruncated:
        historySelection.truncated ||
        Boolean(templateProjection?.exercisesTruncated),
    });

    while (
      bundleBytes(bundle) > fitnessCoachContextLimits.maxContextBytes &&
      bundle.historicalEvidence.length > 0
    ) {
      bundle.historicalEvidence.shift();
      bundle.contextTruncated = true;
    }

    if (bundleBytes(bundle) > fitnessCoachContextLimits.maxContextBytes) {
      throw new TerraError(
        "TERRA_CONTEXT_ERROR",
        "The bounded Fitness Coach context exceeded its byte ceiling.",
      );
    }

    const labels = [
      bundle.deterministicFacts.activeSession?.evidenceLabel,
      bundle.deterministicFacts.template?.evidenceLabel,
      bundle.deterministicFacts.recovery?.evidenceLabel,
      ...bundle.deterministicFacts.progression.map((item) =>
        item.evidenceLabel),
      ...bundle.historicalEvidence.map((item) => item.evidenceLabel),
    ].filter((label): label is string => Boolean(label));
    const manifest = [...new Set(labels)].map((label) => ({
      provider: "fitness_coach",
      label,
    }));
    const payload = {
      domains: ["workouts"] as const,
      sections: [{
        provider: "fitness_coach",
        data: [bundle],
      }],
      manifest,
    };
    const serializedBytes = Buffer.byteLength(
      JSON.stringify(payload),
      "utf8",
    );

    return {
      ...payload,
      domains: ["workouts"],
      metadata: {
        recordCount: 1,
        serializedBytes,
        truncated: bundle.contextTruncated,
        providers: [{
          provider: "fitness_coach",
          recordCount: 1,
          serializedBytes: bundleBytes(bundle),
          truncated: bundle.contextTruncated,
        }],
      },
    };
  }
}
