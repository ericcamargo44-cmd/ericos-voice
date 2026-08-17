export const TEXT_MESSAGE_LIMIT = 4_000;
export const TEXT_HISTORY_LIMIT = 20;

export function normalizeTextMessage(value: string) {
  const text = value.trim();
  return text.length > 0 && text.length <= TEXT_MESSAGE_LIMIT ? text : null;
}

export function looksLikeWorkoutImport(value: string) {
  const lines = value.trim().split(/\r?\n/).filter(Boolean);
  if (value.length < 120 && lines.length < 4) return false;

  const workoutSignals = [
    /\b(?:bench|press|squat|deadlift|row|curl|pulldown|raise|run|bike)\b/i,
    /\b\d+(?:\.\d+)?\s*(?:lb|lbs|kg|reps?|sets?)\b/i,
    /\b\d+\s*[x×]\s*\d+\b/i,
    /\b(?:rpe|rir|warmup|working set|workout)\b/i,
  ];

  return workoutSignals.filter((pattern) => pattern.test(value)).length >= 2;
}
