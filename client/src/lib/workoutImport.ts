export type WorkoutImportType =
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

export type WorkoutImportIssue = {
  code: string;
  lineNumber: number | null;
  fragment: string | null;
  message: string;
};

export type WorkoutImportSet = {
  setOrder: number;
  setType: "warmup" | "working" | "backoff" | "drop" |
    "failure" | "timed" | "other";
  reps: number | null;
  weight: number | null;
  weightUnit: "lb" | "kg" | null;
  rpe: number | null;
  rir: number | null;
  durationSeconds: number | null;
  distance: number | null;
  distanceUnit: "m" | "km" | "ft" | "mi" | null;
};

export type WorkoutImportPreview = {
  mode: "new_completed";
  session: {
    workoutType: WorkoutImportType | null;
    sessionName: string | null;
    performedAt: string;
    readiness: number | null;
    energyBefore: number | null;
    energyAfter: number | null;
    sorenessLevel: number | null;
    painLevel: number | null;
    sleepQuality: number | null;
    painNotes: string | null;
  };
  exercises: Array<{
    exerciseOrder: number;
    sourceName: string;
    canonicalName: string | null;
    matched: boolean;
    sets: WorkoutImportSet[];
  }>;
  warnings: WorkoutImportIssue[];
  ambiguities: WorkoutImportIssue[];
  validationErrors: WorkoutImportIssue[];
  exerciseCount: number;
  setCount: number;
  unmatchedExerciseCount: number;
  warningCount: number;
  unresolvedCount: number;
  canConfirm: boolean;
};

export type WorkoutImportConfirmation = {
  ok: boolean;
  code?: string;
  message?: string;
  duplicate?: boolean;
  status?: string;
  workoutType?: WorkoutImportType;
  sessionName?: string | null;
  performedAt?: string;
  exerciseCount?: number;
  setCount?: number;
};

export type WorkoutImportState = {
  rawNote: string;
  performedAt: string;
  workoutTypeOverride: WorkoutImportType | "";
  preview: WorkoutImportPreview | null;
  operationId: string | null;
  confirmUnmatchedExercises: boolean;
  parsing: boolean;
  confirming: boolean;
  error: string | null;
  success: WorkoutImportConfirmation | null;
};

export const initialWorkoutImportState: WorkoutImportState = {
  rawNote: "",
  performedAt: "",
  workoutTypeOverride: "",
  preview: null,
  operationId: null,
  confirmUnmatchedExercises: false,
  parsing: false,
  confirming: false,
  error: null,
  success: null,
};

export type WorkoutImportAction =
  | { type: "edit"; rawNote: string }
  | { type: "set_performed_at"; performedAt: string }
  | { type: "set_workout_type"; workoutType: WorkoutImportType | "" }
  | { type: "parse_start" }
  | { type: "parse_success"; preview: WorkoutImportPreview; operationId: string }
  | { type: "parse_error"; message: string }
  | { type: "set_confirm_unmatched"; value: boolean }
  | { type: "confirm_start" }
  | { type: "confirm_success"; result: WorkoutImportConfirmation }
  | { type: "confirm_error"; message: string }
  | { type: "reset" };

export function workoutImportReducer(
  state: WorkoutImportState,
  action: WorkoutImportAction,
): WorkoutImportState {
  switch (action.type) {
    case "edit":
      return {
        ...state,
        rawNote: action.rawNote,
        preview: null,
        operationId: null,
        confirmUnmatchedExercises: false,
        error: null,
        success: null,
      };
    case "set_performed_at":
      return {
        ...state,
        performedAt: action.performedAt,
        preview: null,
        operationId: null,
        confirmUnmatchedExercises: false,
        error: null,
        success: null,
      };
    case "set_workout_type":
      return {
        ...state,
        workoutTypeOverride: action.workoutType,
        preview: null,
        operationId: null,
        confirmUnmatchedExercises: false,
        error: null,
        success: null,
      };
    case "parse_start":
      return { ...state, parsing: true, error: null, success: null };
    case "parse_success":
      return {
        ...state,
        preview: action.preview,
        operationId: action.operationId,
        confirmUnmatchedExercises: false,
        parsing: false,
        error: null,
      };
    case "parse_error":
      return { ...state, parsing: false, error: action.message };
    case "set_confirm_unmatched":
      return { ...state, confirmUnmatchedExercises: action.value };
    case "confirm_start":
      return { ...state, confirming: true, error: null };
    case "confirm_success":
      return {
        ...state,
        confirming: false,
        success: action.result,
        error: null,
      };
    case "confirm_error":
      return { ...state, confirming: false, error: action.message };
    case "reset":
      return initialWorkoutImportState;
  }
}

export function canConfirmWorkoutImport(state: WorkoutImportState) {
  return Boolean(
    state.preview?.canConfirm &&
      state.operationId &&
      !state.parsing &&
      !state.confirming &&
      !state.success &&
      (state.preview.unmatchedExerciseCount === 0 ||
        state.confirmUnmatchedExercises),
  );
}
