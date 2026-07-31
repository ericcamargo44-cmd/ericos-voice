import { randomUUID } from "node:crypto";

import { desc } from "drizzle-orm";

import { db } from "./client.js";
import { projects, workouts } from "./schema.js";

export type SaveWorkoutInput = {
  summary: string;
  rawTranscript?: string;
};

export type SaveProjectInput = {
  name: string;
  objective: string;
  rawTranscript?: string;
};

export function saveWorkout(input: SaveWorkoutInput) {
  const now = new Date();

  const record: typeof workouts.$inferInsert = {
    id: randomUUID(),
    performedAt: now,
    summary: input.summary,
    rawTranscript: input.rawTranscript ?? null,
    source: "voice",
    createdAt: now,
  };

  db.insert(workouts).values(record).run();

  return record;
}

export function saveProject(input: SaveProjectInput) {
  const now = new Date();

  const record: typeof projects.$inferInsert = {
    id: randomUUID(),
    name: input.name,
    objective: input.objective,
    status: "captured",
    currentMilestone: null,
    nextAction: null,
    rawTranscript: input.rawTranscript ?? null,
    source: "voice",
    createdAt: now,
    updatedAt: now,
  };

  db.insert(projects).values(record).run();

  return record;
}

export function getRecentWorkouts(limit = 20) {
  return db
    .select()
    .from(workouts)
    .orderBy(desc(workouts.createdAt))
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