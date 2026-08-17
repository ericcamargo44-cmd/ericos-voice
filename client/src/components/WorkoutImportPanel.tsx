import { useEffect, useReducer } from "react";

import {
  canConfirmWorkoutImport,
  initialWorkoutImportState,
  workoutImportReducer,
  type WorkoutImportConfirmation,
  type WorkoutImportPreview,
  type WorkoutImportSet,
  type WorkoutImportType,
} from "../lib/workoutImport";
import "./WorkoutImportPanel.css";

type WorkoutImportPanelProps = {
  initialRawNote?: string;
  onParse: (input: {
    rawNote: string;
    performedAt?: string;
    workoutTypeOverride?: WorkoutImportType;
  }) => Promise<WorkoutImportPreview>;
  onConfirm: (input: {
    rawNote: string;
    operationId: string;
    performedAt: string;
    workoutTypeOverride?: WorkoutImportType;
    confirmUnmatchedExercises: boolean;
  }) => Promise<WorkoutImportConfirmation>;
};

function formatSet(set: WorkoutImportSet) {
  const values: string[] = [];

  if (set.weight !== null && set.reps !== null) {
    values.push(`${set.weight} ${set.weightUnit} × ${set.reps}`);
  } else if (set.reps !== null) {
    values.push(`Bodyweight × ${set.reps}`);
  } else if (set.durationSeconds !== null) {
    values.push(`${set.durationSeconds} sec`);
  } else if (set.distance !== null) {
    values.push(`${set.distance} ${set.distanceUnit}`);
  }

  if (set.rpe !== null) {
    values.push(`RPE ${set.rpe}`);
  }

  if (set.rir !== null) {
    values.push(`RIR ${set.rir}`);
  }

  return values.join(" — ");
}

function friendlyError(error: unknown) {
  return error instanceof Error
    ? error.message
    : "The workout import could not be completed.";
}

export default function WorkoutImportPanel({
  initialRawNote = "",
  onParse,
  onConfirm,
}: WorkoutImportPanelProps) {
  const [state, dispatch] = useReducer(
    workoutImportReducer,
    initialWorkoutImportState,
  );

  useEffect(() => {
    if (initialRawNote) {
      dispatch({ type: "edit", rawNote: initialRawNote });
    }
  }, [initialRawNote]);

  async function parseNote() {
    dispatch({ type: "parse_start" });

    try {
      const preview = await onParse({
        rawNote: state.rawNote,
        performedAt: state.performedAt
          ? new Date(state.performedAt).toISOString()
          : undefined,
        workoutTypeOverride: state.workoutTypeOverride || undefined,
      });
      dispatch({
        type: "parse_success",
        preview,
        operationId: crypto.randomUUID(),
      });
    } catch (error) {
      dispatch({ type: "parse_error", message: friendlyError(error) });
    }
  }

  async function confirmImport() {
    if (!state.operationId || !canConfirmWorkoutImport(state)) {
      return;
    }

    dispatch({ type: "confirm_start" });

    try {
      const result = await onConfirm({
        rawNote: state.rawNote,
        operationId: state.operationId,
        performedAt: state.preview!.session.performedAt,
        workoutTypeOverride: state.workoutTypeOverride || undefined,
        confirmUnmatchedExercises: state.confirmUnmatchedExercises,
      });

      if (!result.ok) {
        dispatch({
          type: "confirm_error",
          message: result.message ?? result.code ?? "Import confirmation failed.",
        });
        return;
      }

      dispatch({ type: "confirm_success", result });
    } catch (error) {
      dispatch({ type: "confirm_error", message: friendlyError(error) });
    }
  }

  const preview = state.preview;
  const unresolvedIssues = preview
    ? [...preview.ambiguities, ...preview.validationErrors]
    : [];

  return (
    <section className="workout-import-panel" aria-labelledby="workout-import-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Local capture bridge</p>
          <h2 id="workout-import-heading">Import workout notes</h2>
        </div>
        <span className="local-only-badge">Local parser</span>
      </div>

      <p className="workout-import-description">
        Paste constrained gym shorthand, inspect every resolved unit and set,
        then explicitly confirm before anything is saved.
      </p>

      <label className="workout-import-label" htmlFor="workout-import-note">
        Workout scratchpad
      </label>
      <textarea
        id="workout-import-note"
        value={state.rawNote}
        onChange={(event) => dispatch({
          type: "edit",
          rawNote: event.target.value,
        })}
        maxLength={16_384}
        rows={12}
        placeholder={"Push\nreadiness 7\n\nIncline DB\nw 40x10\n70x9 @8"}
        disabled={state.parsing || state.confirming}
      />

      <div className="workout-import-options">
        <label>
          Performed date and time (optional)
          <input
            type="datetime-local"
            value={state.performedAt}
            onChange={(event) => dispatch({
              type: "set_performed_at",
              performedAt: event.target.value,
            })}
            disabled={state.parsing || state.confirming}
          />
        </label>
        <label>
          Workout type override (optional)
          <select
            value={state.workoutTypeOverride}
            onChange={(event) => dispatch({
              type: "set_workout_type",
              workoutType: event.target.value as WorkoutImportType | "",
            })}
            disabled={state.parsing || state.confirming}
          >
            <option value="">Use note heading</option>
            {[
              "push", "pull", "legs", "upper", "lower", "basketball",
              "cardio", "recovery", "mobility", "mixed", "other",
            ].map((type) => (
              <option key={type} value={type}>{type}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="controls">
        <button
          className="primary-button"
          type="button"
          onClick={() => void parseNote()}
          disabled={!state.rawNote.trim() || state.parsing || state.confirming}
        >
          {state.parsing ? "Parsing…" : "Parse and preview"}
        </button>
        <button
          className="secondary-button"
          type="button"
          onClick={() => dispatch({ type: "reset" })}
          disabled={state.parsing || state.confirming}
        >
          Reset
        </button>
      </div>

      {state.error && (
        <div className="error-message" role="alert">{state.error}</div>
      )}

      {state.success && (
        <div className="workout-import-success" role="status">
          Workout imported: {state.success.exerciseCount} exercises and{" "}
          {state.success.setCount} sets.
        </div>
      )}

      {preview && !state.success && (
        <div className="workout-import-preview" aria-live="polite">
          <div className="workout-import-summary">
            <div>
              <strong>{preview.session.sessionName ?? preview.session.workoutType}</strong>
              <span>{new Date(preview.session.performedAt).toLocaleString()}</span>
            </div>
            <span>{preview.setCount} sets</span>
          </div>

          <dl className="workout-import-metadata">
            {preview.session.readiness !== null && (
              <><dt>Readiness</dt><dd>{preview.session.readiness}/10</dd></>
            )}
            {preview.session.energyBefore !== null && (
              <><dt>Energy before</dt><dd>{preview.session.energyBefore}/10</dd></>
            )}
            {preview.session.energyAfter !== null && (
              <><dt>Energy after</dt><dd>{preview.session.energyAfter}/10</dd></>
            )}
            {preview.session.painLevel !== null && (
              <><dt>Pain</dt><dd>{preview.session.painLevel}/10</dd></>
            )}
          </dl>

          <div className="workout-import-exercises">
            {preview.exercises.map((exercise) => (
              <article key={exercise.exerciseOrder}>
                <h3>{exercise.canonicalName ?? exercise.sourceName}</h3>
                <p className={exercise.matched ? "matched" : "unmatched"}>
                  {exercise.matched
                    ? exercise.sourceName === exercise.canonicalName
                      ? "Catalog match"
                      : `${exercise.sourceName} → ${exercise.canonicalName}`
                    : "Unmatched — will create this canonical exercise only if confirmed"}
                </p>
                <ol>
                  {exercise.sets.map((set) => (
                    <li key={set.setOrder}>
                      <span>{set.setType}</span>
                      <strong>{formatSet(set)}</strong>
                    </li>
                  ))}
                </ol>
              </article>
            ))}
          </div>

          {preview.warnings.length > 0 && (
            <div className="workout-import-issues warnings">
              <h3>Warnings ({preview.warningCount})</h3>
              <ul>{preview.warnings.map((item, index) => (
                <li key={`${item.code}-${index}`}>{item.message}</li>
              ))}</ul>
            </div>
          )}

          {unresolvedIssues.length > 0 && (
            <div className="workout-import-issues unresolved" role="alert">
              <h3>{preview.unresolvedCount} lines need review</h3>
              <ul>{unresolvedIssues.map((item, index) => (
                <li key={`${item.code}-${index}`}>
                  {item.lineNumber ? `Line ${item.lineNumber}: ` : ""}
                  {item.message}
                  {item.fragment ? ` — “${item.fragment}”` : ""}
                </li>
              ))}</ul>
              <p>Edit the source note and parse it again. Nothing has been saved.</p>
            </div>
          )}

          {preview.unmatchedExerciseCount > 0 && preview.canConfirm && (
            <label className="workout-import-confirm-unmatched">
              <input
                type="checkbox"
                checked={state.confirmUnmatchedExercises}
                onChange={(event) => dispatch({
                  type: "set_confirm_unmatched",
                  value: event.target.checked,
                })}
              />
              Create {preview.unmatchedExerciseCount} unmatched exercise
              {preview.unmatchedExerciseCount === 1 ? "" : "s"} exactly as shown
            </label>
          )}

          <button
            className="primary-button workout-import-confirm"
            type="button"
            onClick={() => void confirmImport()}
            disabled={!canConfirmWorkoutImport(state)}
          >
            {state.confirming ? "Importing…" : "Confirm completed workout import"}
          </button>
        </div>
      )}
    </section>
  );
}
