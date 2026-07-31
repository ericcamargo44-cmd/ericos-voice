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