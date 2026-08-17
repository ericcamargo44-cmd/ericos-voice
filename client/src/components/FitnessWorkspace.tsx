import { useCallback, useEffect, useState } from "react";

import {
  formatPlannedTarget,
  formatSet,
  friendlyReason,
  type CompactWorkout,
} from "../lib/fitnessPresentation";
import "./FitnessWorkspace.css";

export type FitnessView = "current" | "history" | "templates";
type CallTool = <T>(name: string, input: Record<string, unknown>) => Promise<T>;
type Template = {
  name: string; workoutType: string; status: string; notes: string | null;
  exerciseCount: number;
  exercises?: Array<{ exerciseOrder: number; exerciseName: string;
    plannedTarget: Record<string, unknown>; progressionPolicy: Record<string, unknown> | null }>;
};
type Recommendation = {
  templateName: string; exerciseName: string; decision: string; reasonCode: string;
  currentTarget: Record<string, unknown>; policy?: Record<string, unknown>;
  proposedTarget?: Record<string, unknown>; latestAttempt?: Record<string, unknown>;
};
type Recovery = { active: boolean; state: string; evaluation: null | {
  decision: string; reasonCodes: string[]; missingRequiredSignals: string[];
  signals: Record<string, number | null>;
} };

type Props = {
  view: FitnessView;
  callTool: CallTool;
  onAskCoach: (request: string) => void;
};

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "The local fitness data could not be loaded.";
}

function ensureToolSuccess(result: unknown) {
  if (result && typeof result === "object" &&
      (result as { ok?: unknown }).ok === false) {
    const failure = result as { message?: unknown; code?: unknown };
    throw new Error(typeof failure.message === "string"
      ? failure.message
      : typeof failure.code === "string"
        ? friendlyReason(failure.code)
        : "The local fitness action was not completed.");
  }
  return result;
}

function WorkoutDetails({ workout }: { workout: CompactWorkout }) {
  const recoveryValues = [
    ["Readiness", workout.readiness],
    ["Energy before", workout.energyBefore],
    ["Energy after", workout.energyAfter],
    ["Sleep", workout.sleepQuality],
    ["Soreness", workout.sorenessLevel],
    ["Pain", workout.painLevel],
  ] as const;
  const hasRecoveryValues = recoveryValues.some(([, value]) => value !== null);
  return (
    <div className="fitness-details">
      <dl className="fitness-metrics">
        <div><dt>Status</dt><dd>{friendlyReason(workout.status)}</dd></div>
        <div><dt>Started</dt><dd>{new Date(workout.performedAt).toLocaleString()}</dd></div>
        <div><dt>Type</dt><dd>{friendlyReason(workout.workoutType)}</dd></div>
        <div><dt>Duration</dt><dd>{workout.durationMinutes !== null
          ? `${workout.durationMinutes} min`
          : workout.status === "in_progress" ? "In progress" : "Not recorded"}</dd></div>
      </dl>
      {hasRecoveryValues && <dl className="recovery-signals" aria-label="Recorded recovery">
        {recoveryValues.map(([label, value]) => <div key={label}>
          <dt>{label}</dt><dd>{value ?? "Not recorded"}</dd>
        </div>)}
      </dl>}
      {workout.exercises.length === 0 ? (
        <p className="empty-message">No exercises are recorded in this workout.</p>
      ) : workout.exercises.map((exercise) => (
        <article className="exercise-card" key={`${exercise.exerciseOrder}:${exercise.name}`}>
          <h3>{exercise.name}</h3>
          <p className="planned-target"><strong>Planned</strong><span>{formatPlannedTarget(exercise.plannedTarget)}</span></p>
          <div className="performed-sets"><strong>Performed</strong>
            {exercise.sets.length === 0 ? <p className="empty-message">No sets recorded.</p> : (
              <ol>{exercise.sets.map((set) => <li key={set.setOrder}>{formatSet(set)}</li>)}</ol>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}

function CurrentWorkout({ callTool, onAskCoach }: Omit<Props, "view">) {
  const [workout, setWorkout] = useState<CompactWorkout | null>(null);
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmAction, setConfirmAction] = useState<"complete" | "cancel" | null>(null);
  const [checkin, setCheckin] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [current, readiness] = await Promise.all([
        callTool<{ active: boolean; workout: CompactWorkout | null }>("get_current_workout", {}),
        callTool<Recovery>("evaluate_workout_readiness", {}),
      ]);
      ensureToolSuccess(current);
      ensureToolSuccess(readiness);
      setWorkout(current.active ? current.workout : null);
      setRecovery(readiness);
    } catch (loadError) { setError(errorText(loadError)); }
    finally { setLoading(false); }
  }, [callTool]);

  useEffect(() => { void load(); }, [load]);

  async function saveCheckin() {
    const fields = Object.fromEntries(Object.entries(checkin)
      .filter(([, value]) => value !== "")
      .map(([key, value]) => [key, Number(value)]));
    if (Object.keys(fields).length === 0) { setError("Enter at least one recovery value."); return; }
    setBusy(true); setError("");
    try {
      ensureToolSuccess(await callTool("update_workout_recovery_checkin", {
        operationId: crypto.randomUUID(), ...fields,
      }));
      setCheckin({}); await load();
    } catch (saveError) { setError(errorText(saveError)); }
    finally { setBusy(false); }
  }

  async function finishAction(action: "complete" | "cancel") {
    setBusy(true); setError("");
    try {
      ensureToolSuccess(await callTool(
        action === "complete" ? "complete_workout_session" : "cancel_workout_session",
        { operationId: crypto.randomUUID() },
      ));
      setConfirmAction(null); await load();
    } catch (actionError) { setError(errorText(actionError)); }
    finally { setBusy(false); }
  }

  if (loading) return <p className="loading-message" aria-live="polite">Loading current workout…</p>;
  return <section aria-labelledby="current-workout-heading">
    <div className="section-heading"><div><p className="eyebrow">Local session</p>
      <h2 id="current-workout-heading">Current workout</h2></div>
      <button className="secondary-button compact-button" type="button" onClick={() => void load()}>Refresh</button>
    </div>
    {error && <p className="error-message" role="alert">{error}</p>}
    {!workout ? <div className="empty-state"><h3>No active workout</h3>
      <p>Start an ad-hoc workout with Luna or choose a template.</p></div> : <>
      <h3>{workout.sessionName ?? friendlyReason(workout.workoutType)}</h3>
      <WorkoutDetails workout={workout} />
      <section className="recovery-card" aria-labelledby="recovery-heading">
        <h3 id="recovery-heading">Recovery check-in</h3>
        {recovery?.evaluation && <dl className="recovery-signals">
          {[["readiness", "Readiness"], ["energyBefore", "Energy"],
            ["sleepQuality", "Sleep"], ["sorenessLevel", "Soreness"],
            ["painLevel", "Pain"]].map(([key, label]) => <div key={key}>
              <dt>{label}</dt>
              <dd>{recovery.evaluation!.signals[key] ?? "Not recorded"}</dd>
            </div>)}
        </dl>}
        <div className="recovery-grid">
          {[["readiness", "Readiness", 1], ["energyBefore", "Energy", 1],
            ["sleepQuality", "Sleep", 1], ["sorenessLevel", "Soreness", 0],
            ["painLevel", "Pain", 0]].map(([key, label, min]) =>
            <label key={String(key)}>{label}
              <input type="number" min={Number(min)} max="10" value={checkin[String(key)] ?? ""}
                onChange={(event) => setCheckin((old) => ({ ...old, [String(key)]: event.target.value }))} />
            </label>)}
        </div>
        <button type="button" className="secondary-button compact-button" disabled={busy}
          onClick={() => void saveCheckin()}>Save entered values</button>
        {recovery?.evaluation && <div className={`decision decision-${recovery.evaluation.decision.toLowerCase()}`}>
          <strong>{friendlyReason(recovery.evaluation.decision)}</strong>
          <p>{recovery.evaluation.reasonCodes.map(friendlyReason).join(" · ")}</p>
          {recovery.evaluation.missingRequiredSignals.length > 0 &&
            <p>Still needed: {recovery.evaluation.missingRequiredSignals.join(", ")}</p>}
        </div>}
      </section>
      <div className="fitness-actions">
        <button type="button" className="secondary-button" onClick={() => onAskCoach("Coach me through my active workout using my saved fitness context.")}>Ask Fitness Coach</button>
        <button type="button" className="secondary-button" onClick={() => setConfirmAction("complete")}>Complete workout</button>
        <button type="button" className="danger-button" onClick={() => setConfirmAction("cancel")}>Cancel workout</button>
      </div>
    </>}
    {confirmAction && <div className="confirmation" role="dialog" aria-modal="true" aria-labelledby="confirm-heading">
      <div><h3 id="confirm-heading">{confirmAction === "complete" ? "Complete" : "Cancel"} this workout?</h3>
        <p>{confirmAction === "cancel" ? "Recorded history is retained." : "This closes the active session."}</p>
        <div className="fitness-actions"><button type="button" className={confirmAction === "cancel" ? "danger-button" : "primary-button"}
          disabled={busy} onClick={() => void finishAction(confirmAction)}>Confirm</button>
          <button type="button" className="secondary-button" onClick={() => setConfirmAction(null)}>Keep workout open</button></div>
      </div></div>}
  </section>;
}

function WorkoutHistory({ callTool, onAskCoach }: Omit<Props, "view">) {
  const [workouts, setWorkouts] = useState<CompactWorkout[]>([]);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const result = await callTool<{ workouts: CompactWorkout[] }>("get_normalized_workout_history", { limit: 12 });
      ensureToolSuccess(result);
      setWorkouts(result.workouts); setSelected(0);
    } catch (loadError) { setError(errorText(loadError)); }
    finally { setLoading(false); }
  }, [callTool]);
  useEffect(() => { void load(); }, [load]);
  if (loading) return <p className="loading-message" aria-live="polite">Loading normalized history…</p>;
  return <section aria-labelledby="history-heading"><div className="section-heading"><div>
    <p className="eyebrow">Normalized records</p><h2 id="history-heading">Workout history</h2></div>
    <button type="button" className="secondary-button compact-button" onClick={() => void load()}>Refresh</button></div>
    {error && <p className="error-message" role="alert">{error}</p>}
    {workouts.length === 0 ? <div className="empty-state"><h3>No normalized workouts yet</h3><p>Imported and completed normalized sessions appear here.</p></div> :
      <div className="split-view"><nav aria-label="Workout history">
        {workouts.map((workout, index) => <button type="button" key={`${workout.performedAt}:${index}`}
          className={selected === index ? "selected" : ""} onClick={() => setSelected(index)}>
          <strong>{workout.sessionName ?? friendlyReason(workout.workoutType)}</strong>
          <span>{new Date(workout.performedAt).toLocaleDateString()} · {friendlyReason(workout.status)}</span>
        </button>)}</nav><article><WorkoutDetails workout={workouts[selected]} />
          <button type="button" className="secondary-button" onClick={() => onAskCoach(`Review my progress around the ${workouts[selected].sessionName ?? workouts[selected].workoutType} workout on ${new Date(workouts[selected].performedAt).toLocaleDateString()}.`)}>Ask Fitness Coach</button>
        </article></div>}
  </section>;
}

function Templates({ callTool, onAskCoach }: Omit<Props, "view">) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [template, setTemplate] = useState<Template | null>(null);
  const [recommendations, setRecommendations] = useState<Recommendation[]>([]);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const loadList = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const result = await callTool<{ templates: Template[] }>("list_workout_templates", { includeArchived, limit: 20 });
      ensureToolSuccess(result);
      setTemplates(result.templates);
      if (result.templates.length === 0) { setTemplate(null); setRecommendations([]); }
    } catch (loadError) { setError(errorText(loadError)); }
    finally { setLoading(false); }
  }, [callTool, includeArchived]);
  useEffect(() => { void loadList(); }, [loadList]);

  async function selectTemplate(name: string) {
    setBusy(true); setError("");
    try {
      const [detail, progression] = await Promise.all([
        callTool<{ template: Template | null }>("get_workout_template", { templateName: name }),
        callTool<{ recommendations: Recommendation[] }>("evaluate_workout_template_progression", {
          templateName: name, historyLimit: 10, limit: 50, includeArchived,
        }),
      ]);
      ensureToolSuccess(detail);
      ensureToolSuccess(progression);
      setTemplate(detail.template); setRecommendations(progression.recommendations);
    } catch (loadError) { setError(errorText(loadError)); }
    finally { setBusy(false); }
  }
  async function start() {
    if (!template) return; setBusy(true); setError("");
    try { ensureToolSuccess(await callTool("start_workout_from_template", { operationId: crypto.randomUUID(), templateName: template.name })); }
    catch (startError) { setError(errorText(startError)); }
    finally { setBusy(false); }
  }
  async function apply(recommendation: Recommendation) {
    if (recommendation.decision !== "INCREASE" || !recommendation.policy || !recommendation.proposedTarget || !recommendation.latestAttempt) return;
    setBusy(true); setError("");
    try {
      const expectedRecommendation = {
        decision: recommendation.decision,
        reasonCode: recommendation.reasonCode,
        currentTarget: recommendation.currentTarget,
        policy: recommendation.policy,
        proposedTarget: recommendation.proposedTarget,
        latestAttempt: recommendation.latestAttempt,
      };
      ensureToolSuccess(await callTool("apply_template_progression", {
        operationId: crypto.randomUUID(), templateName: recommendation.templateName,
        exerciseName: recommendation.exerciseName, expectedRecommendation,
      }));
      await selectTemplate(recommendation.templateName);
    } catch (applyError) { setError(errorText(applyError)); setBusy(false); }
  }
  if (loading) return <p className="loading-message" aria-live="polite">Loading templates…</p>;
  return <section aria-labelledby="templates-heading"><div className="section-heading"><div>
    <p className="eyebrow">Reusable local plans</p><h2 id="templates-heading">Workout templates</h2></div>
    <label className="archive-toggle"><input type="checkbox" checked={includeArchived}
      onChange={(event) => setIncludeArchived(event.target.checked)} /> Include archived</label></div>
    {error && <p className="error-message" role="alert">{error}</p>}
    {templates.length === 0 ? <div className="empty-state"><h3>No templates yet</h3><p>Ask Luna to create a reusable plan.</p></div> :
      <div className="split-view"><nav aria-label="Workout templates">{templates.map((item) =>
        <button type="button" key={item.name} className={template?.name === item.name ? "selected" : ""}
          onClick={() => void selectTemplate(item.name)}><strong>{item.name}</strong>
          <span>{friendlyReason(item.workoutType)} · {item.exerciseCount} exercises · {item.status}</span></button>)}</nav>
        <article>{busy && !template ? <p aria-live="polite">Loading template…</p> : template && <>
          <h3>{template.name}</h3><p>{friendlyReason(template.workoutType)} · {friendlyReason(template.status)}</p>
          {template.exercises?.map((exercise) => { const recommendation = recommendations.find((item) => item.exerciseName === exercise.exerciseName);
            return <section className="exercise-card" key={exercise.exerciseName}><h4>{exercise.exerciseName}</h4>
              <p><strong>Target:</strong> {formatPlannedTarget(exercise.plannedTarget)}</p>
              <p><strong>Progression:</strong> {recommendation ? `${friendlyReason(recommendation.decision)} — ${friendlyReason(recommendation.reasonCode)}` : "Not evaluated"}</p>
              {recommendation?.decision === "INCREASE" && <button type="button" className="primary-button compact-button" disabled={busy}
                onClick={() => void apply(recommendation)}>Apply exact increase</button>}</section>; })}
          <div className="fitness-actions"><button type="button" className="primary-button" disabled={busy || template.status !== "active"} onClick={() => void start()}>Start from template</button>
            <button type="button" className="secondary-button" onClick={() => onAskCoach(`Review my ${template.name} workout template using my saved fitness context.`)}>Ask Fitness Coach</button></div>
        </>}</article></div>}
  </section>;
}

export default function FitnessWorkspace(props: Props) {
  return <section className="fitness-workspace">
    {props.view === "current" && <CurrentWorkout {...props} />}
    {props.view === "history" && <WorkoutHistory {...props} />}
    {props.view === "templates" && <Templates {...props} />}
  </section>;
}
