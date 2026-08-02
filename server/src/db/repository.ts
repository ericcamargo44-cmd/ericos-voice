import { randomUUID } from "node:crypto";

import {
    desc,
    eq,
    inArray,
  } from "drizzle-orm";

import { db } from "./client.js";
import {
    projects,
    toolRuns,
    workouts,
    type ProjectStatus,
    type WorkoutExercise,
    type WorkoutType,
  } from "./schema.js";

  export type SaveWorkoutInput = {
    workoutType?: WorkoutType;
    durationMinutes?: number;
    basketballMinutes?: number;
    exercises?: WorkoutExercise[];
    energyBefore?: number;
    energyAfter?: number;
    sorenessNotes?: string;
    painNotes?: string;
    summary: string;
    rawTranscript?: string;
  };
export type RecordToolRunInput = {
    id: string;
    toolName: string;
    access: "read" | "write";
    approvalRequired: boolean;
    source: string;
    status: "success" | "error";
    inputJson: string;
    outputJson?: string;
    errorMessage?: string;
    durationMs: number;
    startedAt: Date;
    completedAt: Date;
  };
  export type SaveProjectInput = {
    name: string;
    objective: string;
    status?: ProjectStatus;
    currentMilestone?: string;
    nextAction?: string;
    rawTranscript?: string;
    operationId?: string;
  };

export function saveWorkout(input: SaveWorkoutInput) {
    const now = new Date();
  
    const record: typeof workouts.$inferInsert = {
      id: randomUUID(),
      performedAt: now,
      workoutType: input.workoutType ?? "other",
      durationMinutes: input.durationMinutes ?? null,
      basketballMinutes: input.basketballMinutes ?? null,
      exercises: input.exercises ?? [],
      energyBefore: input.energyBefore ?? null,
      energyAfter: input.energyAfter ?? null,
      sorenessNotes: input.sorenessNotes ?? null,
      painNotes: input.painNotes ?? null,
      summary: input.summary,
      rawTranscript: input.rawTranscript ?? null,
      source: "voice",
      createdAt: now,
    };
  
    db.insert(workouts).values(record).run();
  
    return record;
  }
  export function findProjectByOperationId(
    operationId: string,
  ) {
    const records = db
      .select()
      .from(projects)
      .where(eq(projects.operationId, operationId))
      .limit(1)
      .all();
  
    return records[0] ?? null;
  }

export function saveProject(input: SaveProjectInput) {
  if (input.operationId) {
    const existingProject =
      findProjectByOperationId(input.operationId);

    if (existingProject) {
      return {
        record: existingProject,
        created: false,
      };
    }
  }

  const now = new Date();

  const record: typeof projects.$inferInsert = {
    id: randomUUID(),
    name: input.name,
    objective: input.objective,
    status: input.status ?? "captured",
    currentMilestone:
      input.currentMilestone ?? null,
    nextAction: input.nextAction ?? null,
    rawTranscript: input.rawTranscript ?? null,
    operationId: input.operationId ?? null,
    source: "voice",
    createdAt: now,
    updatedAt: now,
  };

  db.insert(projects).values(record).run();

  return {
    record,
    created: true,
  };
}

export function getRecentWorkouts(limit = 20) {
  return db
    .select()
    .from(workouts)
    .orderBy(desc(workouts.createdAt))
    .limit(limit)
    .all();
}
export function getActiveProjects(limit = 20) {
    const activeStatuses: ProjectStatus[] = [
      "captured",
      "active",
    ];
  
    return db
      .select()
      .from(projects)
      .where(
        inArray(projects.status, activeStatuses),
      )
      .orderBy(desc(projects.updatedAt))
      .limit(limit)
      .all();
  }
  
export function getRecentProjects(limit = 20) {
  return db
    .select()
    .from(projects)
    .orderBy(desc(projects.createdAt))
    .limit(limit)
    .all();
}
export function recordToolRun(
    input: RecordToolRunInput,
  ) {
    const record: typeof toolRuns.$inferInsert = {
      id: input.id,
      toolName: input.toolName,
      access: input.access,
      approvalRequired: input.approvalRequired,
      source: input.source,
      status: input.status,
      inputJson: input.inputJson,
      outputJson: input.outputJson ?? null,
      errorMessage: input.errorMessage ?? null,
      durationMs: input.durationMs,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
    };
  
    db.insert(toolRuns).values(record).run();
  
    return record;
  }
  
  export function getRecentToolRuns(limit = 50) {
    return db
      .select()
      .from(toolRuns)
      .orderBy(desc(toolRuns.startedAt))
      .limit(limit)
      .all();
  }