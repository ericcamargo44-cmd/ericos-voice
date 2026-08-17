export type PlannedTarget = Record<string, unknown> | null;
export type CompactSet = {
  setOrder: number; setType: string; status: string; reps: number | null;
  weight: number | null; weightUnit: string | null; rpe: number | null;
  rir: number | null; durationSeconds: number | null; distance: number | null;
  distanceUnit: string | null;
};
export type CompactWorkout = {
  workoutType: string; sessionName: string | null; status: string;
  performedAt: string; durationMinutes: number | null; readiness: number | null;
  energyBefore: number | null; energyAfter: number | null;
  sorenessLevel: number | null; painLevel: number | null; sleepQuality: number | null;
  exercises: Array<{ exerciseOrder: number; name: string; plannedTarget: PlannedTarget; sets: CompactSet[] }>;
};

export function formatSet(set: CompactSet) {
  const performance = set.status === "skipped" ? "Skipped" : [
    set.weight === null ? "" : `${set.weight} ${set.weightUnit ?? ""}`.trim(),
    set.reps === null ? "" : `${set.reps} reps`,
    set.durationSeconds === null ? "" : `${set.durationSeconds}s`,
    set.distance === null ? "" : `${set.distance} ${set.distanceUnit ?? ""}`.trim(),
  ].filter(Boolean).join(" × ") || "Recorded";
  const effort = [
    set.rpe === null ? "" : `RPE ${set.rpe}`,
    set.rir === null ? "" : `RIR ${set.rir}`,
  ].filter(Boolean).join(" · ");
  return `${set.setType} · ${performance}${effort ? ` · ${effort}` : ""}`;
}

export function formatPlannedTarget(target: PlannedTarget) {
  if (!target) return "No planned target";
  const values = [
    typeof target.sets === "number" ? `${target.sets} sets` : "",
    typeof target.repsMin === "number" ?
      `${target.repsMin}${typeof target.repsMax === "number" ? `–${target.repsMax}` : ""} reps` : "",
    typeof target.weight === "number" ? `${target.weight} ${String(target.weightUnit ?? "")}`.trim() : "",
    typeof target.durationSeconds === "number" ? `${target.durationSeconds}s` : "",
  ].filter(Boolean);
  return values.join(" · ") || "Planned target recorded";
}

export function friendlyReason(value: string) {
  return value.toLowerCase().replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}
