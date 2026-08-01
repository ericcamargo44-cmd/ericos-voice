import {
    integer,
    sqliteTable,
    text,
  } from "drizzle-orm/sqlite-core";
  
  export const workouts = sqliteTable("workouts", {
    id: text("id").primaryKey(),
  
    performedAt: integer("performed_at", {
      mode: "timestamp_ms",
    }),
  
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
  
    status: text("status").notNull().default("captured"),
  
    currentMilestone: text("current_milestone"),
  
    nextAction: text("next_action"),
  
    rawTranscript: text("raw_transcript"),
  
    source: text("source").notNull().default("voice"),
  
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