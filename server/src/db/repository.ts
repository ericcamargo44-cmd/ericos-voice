import { randomUUID } from "node:crypto";

import {
    desc,
    eq,
    inArray,
  } from "drizzle-orm";

import {
  getDatabase,
  type EricOSDatabase,
} from "./client.js";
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

export function saveWorkout(
  input: SaveWorkoutInput,
  database: EricOSDatabase = getDatabase(),
) {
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
  
    database
      .insert(workouts)
      .values(record)
      .run();
  
    return record;
  }
export function findProjectByOperationId(
    operationId: string,
    database: EricOSDatabase = getDatabase(),
  ) {
    const records = database
      .select()
      .from(projects)
      .where(eq(projects.operationId, operationId))
      .limit(1)
      .all();
  
    return records[0] ?? null;
  }

export function saveProject(
  input: SaveProjectInput,
  database: EricOSDatabase = getDatabase(),
) {
  if (input.operationId) {
    const existingProject =
      findProjectByOperationId(
        input.operationId,
        database,
      );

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

  database
    .insert(projects)
    .values(record)
    .run();

  return {
    record,
    created: true,
  };
}

export function getRecentWorkouts(
  limit = 20,
  database: EricOSDatabase = getDatabase(),
) {
  return database
    .select()
    .from(workouts)
    .orderBy(
      desc(workouts.createdAt),
      desc(workouts.id),
    )
    .limit(limit)
    .all();
}
export function getRecentWorkoutsForContext(
  limit = 5,
  database: EricOSDatabase = getDatabase(),
) {
  return database
    .select({
      id: workouts.id,
      performedAt: workouts.performedAt,
      workoutType: workouts.workoutType,
      durationMinutes: workouts.durationMinutes,
      basketballMinutes: workouts.basketballMinutes,
      exercises: workouts.exercises,
      energyBefore: workouts.energyBefore,
      energyAfter: workouts.energyAfter,
      sorenessNotes: workouts.sorenessNotes,
      painNotes: workouts.painNotes,
      summary: workouts.summary,
      createdAt: workouts.createdAt,
    })
    .from(workouts)
    .orderBy(
      desc(workouts.createdAt),
      desc(workouts.id),
    )
    .limit(limit)
    .all();
}
export function getActiveProjects(
  limit = 20,
  database: EricOSDatabase = getDatabase(),
) {
    const activeStatuses: ProjectStatus[] = [
      "captured",
      "active",
    ];
  
    return database
      .select()
      .from(projects)
      .where(
        inArray(projects.status, activeStatuses),
      )
      .orderBy(
        desc(projects.updatedAt),
        desc(projects.id),
      )
      .limit(limit)
      .all();
  }

export function getActiveProjectsForContext(
  limit = 5,
  database: EricOSDatabase = getDatabase(),
) {
  const activeStatuses: ProjectStatus[] = [
    "captured",
    "active",
  ];

  return database
    .select({
      id: projects.id,
      name: projects.name,
      objective: projects.objective,
      status: projects.status,
      currentMilestone: projects.currentMilestone,
      nextAction: projects.nextAction,
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt,
    })
    .from(projects)
    .where(
      inArray(projects.status, activeStatuses),
    )
    .orderBy(
      desc(projects.updatedAt),
      desc(projects.id),
    )
    .limit(limit)
    .all();
}
  
export function getRecentProjects(
  limit = 20,
  database: EricOSDatabase = getDatabase(),
) {
  return database
    .select()
    .from(projects)
    .orderBy(desc(projects.createdAt))
    .limit(limit)
    .all();
}
export function recordToolRun(
    input: RecordToolRunInput,
    database: EricOSDatabase = getDatabase(),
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
  
    database
      .insert(toolRuns)
      .values(record)
      .run();
  
    return record;
  }
  
  export function getRecentToolRuns(
    limit = 50,
    database: EricOSDatabase = getDatabase(),
  ) {
    return database
      .select()
      .from(toolRuns)
      .orderBy(desc(toolRuns.startedAt))
      .limit(limit)
      .all();
  }
