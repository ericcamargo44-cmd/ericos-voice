import type {
  ContextProvider,
  ContextProviderRequest,
  ContextProviderResult,
  JsonValue,
} from "../types.js";
import {
  getRecentWorkoutsForContext,
} from "../../../db/repository.js";
import type {
  WorkoutSessionRead,
} from "../../../fitness/repository.js";

export type WorkoutContextRecord = ReturnType<
  typeof getRecentWorkoutsForContext
>[number];

export type WorkoutContextSource = (
  limit: number,
) => WorkoutContextRecord[];

export type NormalizedWorkoutContextSource = (
  limit: number,
) => WorkoutSessionRead[];

function formatWorkoutLabel(
  record: WorkoutContextRecord,
  timeZone: string,
) {
  const date = record.performedAt ?? record.createdAt;
  const formattedDate = new Intl.DateTimeFormat(
    "en-US",
    {
      timeZone,
      month: "short",
      day: "numeric",
      year: "numeric",
    },
  ).format(date);
  const type = record.workoutType
    .replaceAll("_", " ")
    .replace(/^./, (character) => character.toUpperCase());

  return `${type} workout — ${formattedDate}`;
}

function toWorkoutContext(
  record: WorkoutContextRecord,
): JsonValue {
  return {
    id: record.id,
    performedAt: record.performedAt?.toISOString() ?? null,
    workoutType: record.workoutType,
    durationMinutes: record.durationMinutes,
    basketballMinutes: record.basketballMinutes,
    exercises: record.exercises ?? [],
    energyBefore: record.energyBefore,
    energyAfter: record.energyAfter,
    sorenessNotes: record.sorenessNotes,
    painNotes: record.painNotes,
    summary: record.summary,
    createdAt: record.createdAt.toISOString(),
  };
}

function toNormalizedWorkoutContext(
  session: WorkoutSessionRead,
): JsonValue {
  return {
    format: "normalized",
    performedAt: session.performedAt.toISOString(),
    workoutType: session.workoutType,
    sessionName: session.sessionName,
    status: session.status,
    durationMinutes: session.durationMinutes,
    basketballMinutes: session.basketballMinutes,
    readiness: session.readiness,
    energyBefore: session.energyBefore,
    energyAfter: session.energyAfter,
    sorenessLevel: session.sorenessLevel,
    painLevel: session.painLevel,
    sleepQuality: session.sleepQuality,
    sorenessNotes: session.sorenessNotes,
    painNotes: session.painNotes,
    recoveryNotes: session.recoveryNotes,
    exercises: session.exercises.map((exercise) => ({
      exerciseKey: exercise.exercise.normalizedName,
      canonicalName: exercise.exercise.canonicalName,
      displayName: exercise.displayName,
      order: exercise.exerciseOrder,
      plannedTarget: exercise.plannedTarget,
      sets: exercise.sets.map((set) => ({
        order: set.setOrder,
        type: set.setType,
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
    })),
    completedAt: session.completedAt?.toISOString() ?? null,
  };
}

function formatNormalizedWorkoutLabel(
  session: WorkoutSessionRead,
  timeZone: string,
) {
  const formattedDate = new Intl.DateTimeFormat(
    "en-US",
    {
      timeZone,
      month: "short",
      day: "numeric",
      year: "numeric",
    },
  ).format(session.performedAt);
  const label = session.sessionName ?? session.workoutType
    .replaceAll("_", " ")
    .replace(/^./, (character) => character.toUpperCase());

  return `${label} workout — ${formattedDate}`;
}

export class WorkoutContextProvider implements ContextProvider {
  readonly name = "workouts";
  readonly domains = ["workouts"] as const;

  constructor(
    private readonly source: WorkoutContextSource,
    private readonly timeZone = "America/New_York",
    private readonly normalizedSource:
      NormalizedWorkoutContextSource = () => [],
  ) {}

  getContext(
    request: ContextProviderRequest,
  ): ContextProviderResult {
    const candidates = [
      ...this.source(request.maxRecords + 1).map((record) => ({
        occurredAt: record.performedAt ?? record.createdAt,
        sortKey: `legacy:${record.id}`,
        item: {
          data: toWorkoutContext(record),
          manifest: {
            provider: this.name,
            recordId: record.id,
            label: formatWorkoutLabel(record, this.timeZone),
          },
        },
      })),
      ...this.normalizedSource(request.maxRecords + 1).map(
        (session) => ({
          occurredAt: session.performedAt,
          sortKey: `normalized:${session.id}`,
          item: {
            data: toNormalizedWorkoutContext(session),
            manifest: {
              provider: this.name,
              recordId: session.id,
              label: formatNormalizedWorkoutLabel(
                session,
                this.timeZone,
              ),
            },
          },
        }),
      ),
    ].sort((left, right) =>
      right.occurredAt.getTime() - left.occurredAt.getTime() ||
      left.sortKey.localeCompare(right.sortKey));
    const selected = candidates.slice(0, request.maxRecords);

    return {
      items: selected.map((candidate) => candidate.item),
      truncated: candidates.length > selected.length,
    };
  }
}
