import { sql } from "drizzle-orm";
import {
    check,
    index,
    integer,
    real,
    sqliteTable,
    text,
    uniqueIndex,
  } from "drizzle-orm/sqlite-core";
import type {
  DistanceUnit,
  PlannedExerciseTarget,
  WeightUnit,
  WorkoutSessionStatus,
  WorkoutSetStatus,
  WorkoutSetType,
  WorkoutTemplateStatus,
} from "../fitness/contracts.js";
import type {
  ProgressionPolicy,
} from "../fitness/progressionContracts.js";
import type {
  AnalysisStatus,
  AnalysisType,
  Confidence,
  ContextManifestEntry,
  Recommendation,
  RequestedDomains,
  WebMode,
} from "../analysis/contracts.js";
  export type ProjectStatus =
  | "captured"
  | "active"
  | "paused"
  | "completed"
  | "archived";

  export type WorkoutType =
  | "push"
  | "pull"
  | "legs"
  | "upper"
  | "lower"
  | "basketball"
  | "cardio"
  | "recovery"
  | "mobility"
  | "mixed"
  | "other";

export type WorkoutExercise = {
  name: string;
  sets?: number;
  reps?: string;
  weight?: number;
  weightUnit?: "lb" | "kg";
  notes?: string;
};
export const workouts = sqliteTable("workouts", {
    id: text("id").primaryKey(),
  
    performedAt: integer("performed_at", {
      mode: "timestamp_ms",
    }),
  
    workoutType: text("workout_type")
      .$type<WorkoutType>()
      .notNull()
      .default("other"),
  
    durationMinutes: integer("duration_minutes"),
  
    basketballMinutes: integer("basketball_minutes"),
  
    exercises: text("exercises", {
      mode: "json",
    }).$type<WorkoutExercise[]>(),
  
    energyBefore: integer("energy_before"),
  
    energyAfter: integer("energy_after"),
  
    sorenessNotes: text("soreness_notes"),
  
    painNotes: text("pain_notes"),
  
    summary: text("summary").notNull(),
  
    rawTranscript: text("raw_transcript"),
  
    source: text("source").notNull().default("voice"),
  
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
  });
  
export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),

  name: text("name").notNull(),

  objective: text("objective").notNull(),

  status: text("status")
    .$type<ProjectStatus>()
    .notNull()
    .default("captured"),

  currentMilestone: text("current_milestone"),

  nextAction: text("next_action"),

  rawTranscript: text("raw_transcript"),

  operationId: text("operation_id").unique(),

  source: text("source")
    .notNull()
    .default("voice"),

  createdAt: integer("created_at", {
    mode: "timestamp_ms",
  }).notNull(),

  updatedAt: integer("updated_at", {
    mode: "timestamp_ms",
  }).notNull(),
});
  export const toolRuns = sqliteTable("tool_runs", {
    id: text("id").primaryKey(),
  
    toolName: text("tool_name").notNull(),
  
    access: text("access").notNull(),
  
    approvalRequired: integer("approval_required", {
      mode: "boolean",
    }).notNull(),
  
    source: text("source").notNull().default("voice"),
  
    status: text("status").notNull(),
  
    inputJson: text("input_json").notNull(),
  
    outputJson: text("output_json"),
  
    errorMessage: text("error_message"),
  
    durationMs: integer("duration_ms").notNull(),
  
    startedAt: integer("started_at", {
      mode: "timestamp_ms",
    }).notNull(),
  
    completedAt: integer("completed_at", {
      mode: "timestamp_ms",
    }).notNull(),
  });

export const analysisRuns = sqliteTable(
  "analysis_runs",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id").notNull().unique(),
    request: text("request").notNull(),
    analysisType: text("analysis_type")
      .$type<AnalysisType>()
      .notNull(),
    domains: text("domains_json", {
      mode: "json",
    }).$type<RequestedDomains>().notNull(),
    webMode: text("web_mode")
      .$type<WebMode>()
      .notNull(),
    status: text("status")
      .$type<AnalysisStatus>()
      .notNull(),
    title: text("title"),
    model: text("model"),
    reasoningEffort: text("reasoning_effort"),
    spokenSummary: text("spoken_summary"),
    answerMarkdown: text("answer_markdown"),
    keyFindings: text("key_findings_json", {
      mode: "json",
    }).$type<string[]>(),
    recommendations: text("recommendations_json", {
      mode: "json",
    }).$type<Recommendation[]>(),
    assumptions: text("assumptions_json", {
      mode: "json",
    }).$type<string[]>(),
    confidence: text("confidence").$type<Confidence>(),
    usedWeb: integer("used_web", {
      mode: "boolean",
    }).notNull().default(false),
    contextManifest: text("context_manifest_json", {
      mode: "json",
    }).$type<ContextManifestEntry[]>(),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    totalTokens: integer("total_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    startedAt: integer("started_at", {
      mode: "timestamp_ms",
    }).notNull(),
    completedAt: integer("completed_at", {
      mode: "timestamp_ms",
    }),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
    updatedAt: integer("updated_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    index("analysis_runs_created_at_idx").on(table.createdAt),
    index("analysis_runs_status_idx").on(table.status),
  ],
);

export const analysisSources = sqliteTable(
  "analysis_sources",
  {
    id: text("id").primaryKey(),
    analysisRunId: text("analysis_run_id")
      .notNull()
      .references(() => analysisRuns.id, {
        onDelete: "cascade",
      }),
    title: text("title").notNull(),
    url: text("url").notNull(),
    domain: text("domain"),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    index("analysis_sources_run_id_idx").on(
      table.analysisRunId,
    ),
    uniqueIndex("analysis_sources_run_url_unique").on(
      table.analysisRunId,
      table.url,
    ),
  ],
);

export type LunaTextRunStatus =
  | "running"
  | "succeeded"
  | "failed";

export const lunaTextRuns = sqliteTable(
  "luna_text_runs",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id").notNull().unique(),
    status: text("status")
      .$type<LunaTextRunStatus>()
      .notNull(),
    model: text("model").notNull(),
    modelRequestCount: integer("model_request_count")
      .notNull()
      .default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    totalTokens: integer("total_tokens").notNull().default(0),
    errorCode: text("error_code"),
    startedAt: integer("started_at", {
      mode: "timestamp_ms",
    }).notNull(),
    completedAt: integer("completed_at", {
      mode: "timestamp_ms",
    }),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
    updatedAt: integer("updated_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    index("luna_text_runs_created_at_idx").on(table.createdAt),
    index("luna_text_runs_status_idx").on(table.status),
    check(
      "luna_text_runs_status_check",
      sql`${table.status} in ('running', 'succeeded', 'failed')`,
    ),
    check(
      "luna_text_runs_model_request_count_check",
      sql`${table.modelRequestCount} >= 0`,
    ),
    check(
      "luna_text_runs_input_tokens_check",
      sql`${table.inputTokens} >= 0`,
    ),
    check(
      "luna_text_runs_output_tokens_check",
      sql`${table.outputTokens} >= 0`,
    ),
    check(
      "luna_text_runs_total_tokens_check",
      sql`${table.totalTokens} >= 0`,
    ),
  ],
);

export const exerciseCatalog = sqliteTable(
  "exercise_catalog",
  {
    id: text("id").primaryKey(),
    canonicalName: text("canonical_name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    category: text("category"),
    muscleGroups: text("muscle_groups_json", {
      mode: "json",
    }).$type<string[]>().notNull().default([]),
    equipment: text("equipment"),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
    updatedAt: integer("updated_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    uniqueIndex("exercise_catalog_normalized_name_unique").on(
      table.normalizedName,
    ),
  ],
);

export const exerciseAliases = sqliteTable(
  "exercise_aliases",
  {
    id: text("id").primaryKey(),
    exerciseId: text("exercise_id")
      .notNull()
      .references(() => exerciseCatalog.id, {
        onDelete: "cascade",
      }),
    alias: text("alias").notNull(),
    normalizedAlias: text("normalized_alias").notNull(),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    uniqueIndex("exercise_aliases_normalized_alias_unique").on(
      table.normalizedAlias,
    ),
    index("exercise_aliases_exercise_id_idx").on(table.exerciseId),
  ],
);

export const workoutTemplates = sqliteTable(
  "workout_templates",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    workoutType: text("workout_type").$type<WorkoutType>(),
    status: text("status")
      .$type<WorkoutTemplateStatus>()
      .notNull()
      .default("active"),
    notes: text("notes"),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
    updatedAt: integer("updated_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    uniqueIndex("workout_templates_normalized_name_unique").on(
      table.normalizedName,
    ),
    index("workout_templates_status_idx").on(table.status),
    check(
      "workout_templates_status_check",
      sql`${table.status} in ('active', 'archived')`,
    ),
  ],
);

export const workoutTemplateExercises = sqliteTable(
  "workout_template_exercises",
  {
    id: text("id").primaryKey(),
    templateId: text("template_id")
      .notNull()
      .references(() => workoutTemplates.id, {
        onDelete: "cascade",
      }),
    exerciseId: text("exercise_id")
      .notNull()
      .references(() => exerciseCatalog.id, {
        onDelete: "restrict",
      }),
    exerciseOrder: integer("exercise_order").notNull(),
    plannedTarget: text("planned_target_json", {
      mode: "json",
    }).$type<PlannedExerciseTarget>().notNull(),
    progressionPolicy: text("progression_policy_json", {
      mode: "json",
    }).$type<ProgressionPolicy>(),
    notes: text("notes"),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
    updatedAt: integer("updated_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    uniqueIndex("workout_template_exercises_order_unique").on(
      table.templateId,
      table.exerciseOrder,
    ),
    uniqueIndex("workout_template_exercises_identity_unique").on(
      table.templateId,
      table.exerciseId,
    ),
    index("workout_template_exercises_exercise_id_idx").on(
      table.exerciseId,
    ),
    check(
      "workout_template_exercises_order_check",
      sql`${table.exerciseOrder} between 1 and 100`,
    ),
  ],
);

export const workoutTemplateOperations = sqliteTable(
  "workout_template_operations",
  {
    operationId: text("operation_id").primaryKey(),
    operationType: text("operation_type").notNull(),
    requestHash: text("request_hash").notNull(),
    templateId: text("template_id")
      .notNull()
      .references(() => workoutTemplates.id, {
        onDelete: "restrict",
      }),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    index("workout_template_operations_template_id_idx").on(
      table.templateId,
    ),
  ],
);

export const workoutSessions = sqliteTable(
  "workout_sessions",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id").notNull().unique(),
    legacyWorkoutId: text("legacy_workout_id")
      .unique()
      .references(() => workouts.id, {
        onDelete: "set null",
      }),
    sourceTemplateId: text("source_template_id")
      .references(() => workoutTemplates.id, {
        onDelete: "restrict",
      }),
    performedAt: integer("performed_at", {
      mode: "timestamp_ms",
    }).notNull(),
    workoutType: text("workout_type")
      .$type<WorkoutType>()
      .notNull()
      .default("other"),
    sessionName: text("session_name"),
    status: text("status")
      .$type<WorkoutSessionStatus>()
      .notNull()
      .default("in_progress"),
    durationMinutes: integer("duration_minutes"),
    basketballMinutes: integer("basketball_minutes"),
    readiness: integer("readiness"),
    energyBefore: integer("energy_before"),
    energyAfter: integer("energy_after"),
    sorenessLevel: integer("soreness_level"),
    painLevel: integer("pain_level"),
    sleepQuality: integer("sleep_quality"),
    sorenessNotes: text("soreness_notes"),
    painNotes: text("pain_notes"),
    recoveryNotes: text("recovery_notes"),
    notes: text("notes"),
    source: text("source").notNull().default("voice"),
    completedAt: integer("completed_at", {
      mode: "timestamp_ms",
    }),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
    updatedAt: integer("updated_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    index("workout_sessions_performed_at_idx").on(table.performedAt),
    index("workout_sessions_status_idx").on(table.status),
    index("workout_sessions_source_template_id_idx").on(
      table.sourceTemplateId,
    ),
    check(
      "workout_sessions_status_check",
      sql`${table.status} in ('planned', 'in_progress', 'completed', 'cancelled')`,
    ),
    check(
      "workout_sessions_duration_check",
      sql`${table.durationMinutes} is null or (${table.durationMinutes} between 1 and 600)`,
    ),
    check(
      "workout_sessions_basketball_duration_check",
      sql`${table.basketballMinutes} is null or (${table.basketballMinutes} between 1 and 600)`,
    ),
    check(
      "workout_sessions_readiness_check",
      sql`${table.readiness} is null or (${table.readiness} between 1 and 10)`,
    ),
    check(
      "workout_sessions_energy_before_check",
      sql`${table.energyBefore} is null or (${table.energyBefore} between 1 and 10)`,
    ),
    check(
      "workout_sessions_energy_after_check",
      sql`${table.energyAfter} is null or (${table.energyAfter} between 1 and 10)`,
    ),
    check(
      "workout_sessions_soreness_check",
      sql`${table.sorenessLevel} is null or (${table.sorenessLevel} between 0 and 10)`,
    ),
    check(
      "workout_sessions_pain_check",
      sql`${table.painLevel} is null or (${table.painLevel} between 0 and 10)`,
    ),
    check(
      "workout_sessions_sleep_check",
      sql`${table.sleepQuality} is null or (${table.sleepQuality} between 1 and 10)`,
    ),
  ],
);

export const workoutRecoveryOperations = sqliteTable(
  "workout_recovery_operations",
  {
    operationId: text("operation_id").primaryKey(),
    workoutSessionId: text("workout_session_id")
      .notNull()
      .references(() => workoutSessions.id, {
        onDelete: "restrict",
      }),
    requestHash: text("request_hash").notNull(),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    index("workout_recovery_operations_session_id_idx").on(
      table.workoutSessionId,
    ),
  ],
);

export const workoutSessionExercises = sqliteTable(
  "workout_session_exercises",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id").notNull().unique(),
    workoutSessionId: text("workout_session_id")
      .notNull()
      .references(() => workoutSessions.id, {
        onDelete: "cascade",
      }),
    exerciseId: text("exercise_id")
      .notNull()
      .references(() => exerciseCatalog.id, {
        onDelete: "restrict",
      }),
    displayName: text("display_name").notNull(),
    exerciseOrder: integer("exercise_order").notNull(),
    plannedTarget: text("planned_target_json", {
      mode: "json",
    }).$type<PlannedExerciseTarget>(),
    notes: text("notes"),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
    updatedAt: integer("updated_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    uniqueIndex("workout_session_exercises_order_unique").on(
      table.workoutSessionId,
      table.exerciseOrder,
    ),
    index("workout_session_exercises_exercise_id_idx").on(
      table.exerciseId,
    ),
    check(
      "workout_session_exercises_order_check",
      sql`${table.exerciseOrder} between 1 and 1000`,
    ),
  ],
);

export const workoutSets = sqliteTable(
  "workout_sets",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id").notNull().unique(),
    workoutExerciseId: text("workout_exercise_id")
      .notNull()
      .references(() => workoutSessionExercises.id, {
        onDelete: "cascade",
      }),
    setOrder: integer("set_order").notNull(),
    setType: text("set_type")
      .$type<WorkoutSetType>()
      .notNull()
      .default("working"),
    status: text("status")
      .$type<WorkoutSetStatus>()
      .notNull()
      .default("completed"),
    reps: integer("reps"),
    weight: real("weight"),
    weightUnit: text("weight_unit").$type<WeightUnit>(),
    rpe: real("rpe"),
    rir: real("rir"),
    durationSeconds: integer("duration_seconds"),
    distance: real("distance"),
    distanceUnit: text("distance_unit").$type<DistanceUnit>(),
    performedAt: integer("performed_at", {
      mode: "timestamp_ms",
    }),
    notes: text("notes"),
    createdAt: integer("created_at", {
      mode: "timestamp_ms",
    }).notNull(),
    updatedAt: integer("updated_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (table) => [
    uniqueIndex("workout_sets_order_unique").on(
      table.workoutExerciseId,
      table.setOrder,
    ),
    index("workout_sets_exercise_id_idx").on(table.workoutExerciseId),
    check(
      "workout_sets_order_check",
      sql`${table.setOrder} between 1 and 1000`,
    ),
    check(
      "workout_sets_type_check",
      sql`${table.setType} in ('warmup', 'working', 'backoff', 'drop', 'failure', 'timed', 'other')`,
    ),
    check(
      "workout_sets_status_check",
      sql`${table.status} in ('completed', 'skipped')`,
    ),
    check(
      "workout_sets_reps_check",
      sql`${table.reps} is null or (${table.reps} between 1 and 1000)`,
    ),
    check(
      "workout_sets_weight_check",
      sql`${table.weight} is null or (${table.weight} between 0 and 5000)`,
    ),
    check(
      "workout_sets_weight_unit_check",
      sql`((${table.weight} is null and ${table.weightUnit} is null) or (${table.weight} is not null and ${table.weightUnit} in ('lb', 'kg')))`,
    ),
    check(
      "workout_sets_rpe_check",
      sql`${table.rpe} is null or (${table.rpe} between 1 and 10)`,
    ),
    check(
      "workout_sets_rir_check",
      sql`${table.rir} is null or (${table.rir} between 0 and 10)`,
    ),
    check(
      "workout_sets_duration_check",
      sql`${table.durationSeconds} is null or (${table.durationSeconds} between 1 and 86400)`,
    ),
    check(
      "workout_sets_distance_check",
      sql`${table.distance} is null or (${table.distance} > 0 and ${table.distance} <= 1000000)`,
    ),
    check(
      "workout_sets_distance_unit_check",
      sql`((${table.distance} is null and ${table.distanceUnit} is null) or (${table.distance} is not null and ${table.distanceUnit} in ('m', 'km', 'ft', 'mi')))`,
    ),
    check(
      "workout_sets_completed_metric_check",
      sql`${table.status} != 'completed' or ${table.reps} is not null or ${table.durationSeconds} is not null or ${table.distance} is not null`,
    ),
  ],
);
