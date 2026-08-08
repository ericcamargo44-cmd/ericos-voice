import {
    index,
    integer,
    sqliteTable,
    text,
    uniqueIndex,
  } from "drizzle-orm/sqlite-core";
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
