import type {
  ContextProvider,
  ContextProviderRequest,
  ContextProviderResult,
  JsonValue,
} from "../types.js";
import {
  getRecentWorkoutsForContext,
} from "../../../db/repository.js";

export type WorkoutContextRecord = ReturnType<
  typeof getRecentWorkoutsForContext
>[number];

export type WorkoutContextSource = (
  limit: number,
) => WorkoutContextRecord[];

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

export class WorkoutContextProvider implements ContextProvider {
  readonly name = "workouts";
  readonly domains = ["workouts"] as const;

  constructor(
    private readonly source: WorkoutContextSource,
    private readonly timeZone = "America/New_York",
  ) {}

  getContext(
    request: ContextProviderRequest,
  ): ContextProviderResult {
    const records = this.source(request.maxRecords + 1);
    const selected = records.slice(0, request.maxRecords);

    return {
      items: selected.map((record) => ({
        data: toWorkoutContext(record),
        manifest: {
          provider: this.name,
          recordId: record.id,
          label: formatWorkoutLabel(record, this.timeZone),
        },
      })),
      truncated: records.length > selected.length,
    };
  }
}
