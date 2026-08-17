# Phase 2 Fitness Data Foundation

## Scope

Phase 2 Children 1 through 6 add normalized fitness data, deterministic
local voice-logging and template tools, and narrow weighted double-progression
recommendations with a current-session recovery/readiness overlay. They do not
generate programs, diagnose health conditions, redesign the workout UI, or
invoke Terra for routine fitness work.

## Legacy representation

The Phase 1 `workouts` table remains unchanged and readable. A legacy
row stores workout type, performed/created time, duration, basketball
time, exercises as aggregate JSON, energy before/after, soreness and
pain notes, summary, raw transcript, and source. Each JSON exercise may
contain a display name, aggregate set count, textual reps, one weight
with an explicit `lb`/`kg` unit, and notes.

Legacy rows are not converted into individual sets. Values such as
“3 sets of 8–10” do not prove the result of each set, so backfilling
normalized set rows would fabricate precision. The existing client and
`save_workout`/`get_recent_workouts` tools continue using this model.

## Normalized hierarchy

```text
exercise_catalog
  -> exercise_aliases

workout_sessions
  -> workout_session_exercises
     -> workout_sets
```

### Exercise identity

`exercise_catalog` owns a stable internal ID, canonical name,
normalized search key, and optional category, muscle groups, and
equipment. `exercise_aliases` maps additional normalized names to the
same identity. Normalization handles case, whitespace, punctuation,
ampersands, and diacritics; semantic abbreviations are explicit aliases,
not guessed. For example, `DB Incline Press` resolves to `Incline
Dumbbell Press` only after that alias is registered.

Canonical and alias namespace checks plus their inserts run inside one
immediate SQLite transaction. Concurrent writers therefore serialize
before checking either table and cannot create an ambiguous cross-table
name claim.

The catalog is intentionally small and local. Child 1 does not add an
external encyclopedia or scrape exercise data.

### Workout session

A normalized session has an idempotent operation ID, performed time,
workout type, optional session name, status, duration, basketball time,
readiness/recovery fields, bounded notes, source, and timestamps. The
structured scales are:

- readiness and before/after energy: 1–10;
- soreness and pain concern: 0–10;
- perceived sleep quality: 1–10.

These are training observations, not medical diagnoses. Free-form
soreness, pain, and recovery notes remain available.

### Exercise performance and plans

A session exercise references the stable catalog identity, retains a
display name and order, and may store a strict bounded planned target.
The planned target can describe set count, rep range, weight/unit,
target RPE/RIR, and a short note. It is stored separately from performed
sets and is never overwritten by later planning changes.

Program and week entities remain deferred. Child 4 introduced reusable
template tables additively, while each started session keeps its own immutable
planned-target snapshots rather than pointing historical performance at a
mutable current plan.

### Individual performed sets

Every performed set is a separate `workout_sets` row with an idempotent
operation ID and order. Supported set types are `warmup`, `working`,
`backoff`, `drop`, `failure`, `timed`, and `other`. Status is `completed`
or `skipped`.

A completed set requires reps, duration, or distance. Reps, weight,
RPE, and RIR are independently nullable. Weight must include an explicit
`lb` or `kg` unit. RPE is 1–10 and RIR is 0–10. Optional duration and
distance fields provide bounded extension space for non-repetition work
without introducing a separate cardio taxonomy.

No automatic lb/kg conversion is performed. Existing units remain
interpretable and future clients can convert only at presentation time.

## Repository boundary

The normalized repository supports:

- create/resolve a canonical exercise and aliases;
- create an idempotent workout session;
- add an idempotent exercise performance;
- add an idempotent individual set;
- validate and correct a set;
- complete and retrieve a full session;
- list bounded recent normalized sessions; and
- retrieve the latest 1–5 completed performances for an exercise.

Database unique constraints on session, exercise, and set operation IDs
are authoritative. Repeated delivery returns the existing row rather
than inserting a duplicate. Catalog plus alias creation is transactional.
No unrestricted generic mutation helper is exposed.

Repository read models omit operation IDs. The stable exercise ID and
session/exercise/set IDs remain internal domain references for subsequent
repository operations and are not exposed in normal Luna output.

## Local normalized workout tools

Child 2 exposes a concise local tool surface alongside the legacy tools:

- `start_workout_session`;
- `add_workout_exercise`;
- `log_workout_set`;
- `correct_workout_set`;
- `skip_workout_set`;
- `get_current_workout`;
- `get_previous_exercise_performance`;
- `complete_workout_session`; and
- `cancel_workout_session`.

The server and database are authoritative. At most one normalized workout
may be `in_progress`; starting a distinct workout while one is active
returns `WORKOUT_ALREADY_ACTIVE` and never completes or cancels it. The
active workout survives browser refresh, Realtime disconnect, and server
restart. Only explicit completion or cancellation ends it, and both
preserve recorded history.

Exercises are resolved through the stable canonical/alias namespace and
appended to the active session in transactionally assigned order. A repeated
delivery with the same exercise operation ID returns the existing session
exercise, while a genuinely new operation can intentionally add that
exercise again later in the workout. Set order is likewise assigned by the
server in an immediate transaction rather than supplied by Luna.

Set logging supports weighted, bodyweight, timed, distance, effort, warmup,
working, and skipped records. If weight is spoken without a unit, the server
uses the validated non-secret `FITNESS_DEFAULT_WEIGHT_UNIT` setting (`lb` by
default) and still persists an explicit unit. The only accepted values are
`lb` and `kg`; the tools perform no broad conversion and never infer kg from
context. Distance always requires an explicit distance unit.

Current-exercise/latest-set defaults support concise follow-ups such as
correcting reps, weight/unit, RPE/RIR, set type, duration, or distance without
exposing database IDs. Corrections update the existing set and re-run the
Child 1 validation. A skipped set stores status `skipped` with no fabricated
zero-rep or performance metrics.

The current-workout read is compact and bounded. Previous performance
resolves the same canonical/alias identity and returns only the newest 1–5
completed performances. Both are local reads and do not invoke Terra. Luna
routes new active logging to these normalized tools, retains legacy
`save_workout_checkin` for retrospective aggregate compatibility, and
reserves Terra for substantial training interpretation.

Session, exercise-addition, and set-write operation IDs provide stable
database-backed idempotency across duplicate delivery, browser refresh, and
server process recreation. Client operation IDs remain stable for one
logical user-message action and change for a genuinely new action. Tool-run
audit projections retain only bounded operational metadata such as action,
status, counts, and duplicate state; they exclude operation IDs, free-form
notes, set metrics, internal IDs, and workout history.

## Workout scratchpad import

Child 3 adds a local paste-and-preview bridge for workout notes captured at
the gym. It is a deterministic importer, not an AI parser or coach: parsing
does not call Realtime, Terra, the Responses API, web search, or any external
service. Notes are limited to 16 KiB, 500 lines, 100 exercises, and 300 sets.

The V1 workflow is deliberately two-step:

1. `parse_workout_import` validates and parses the note into a preview. This
   is read-only: it creates no session, catalog identity, alias, exercise, or
   set.
2. `confirm_workout_import` requires an explicit client confirmation, reparses
   the original note on the server, validates it again, and atomically creates
   one completed normalized workout.

The server does not trust an editable client preview as persistence input.
To correct or exclude a mistaken line, edit the source scratchpad and parse it
again. Confirmation is blocked while required performance remains ambiguous.
An operation ID reserves the whole confirmed import; deterministic child
operation IDs make duplicate and concurrent confirmation delivery idempotent.

V1 supports only a new completed retrospective import. If a normalized workout
is already `in_progress`, confirmation returns an explicit conflict rather than
merging or ending either workout. Appending a scratchpad to the current active
workout is deferred until that mode can have equally clear review semantics.

### Supported shorthand

Supported session headings include Push, Pull, Legs, Upper, Lower, Full Body,
Basketball, Cardio, Recovery, Mobility, Mixed, and Other. Full Body maps to the
existing `mixed` taxonomy while retaining “Full Body” as the session name.
Clearly structured session scales are accepted: `readiness 7`, `energy 8`,
`energy after 6`, `soreness 3`, `pain 2`, and `sleep 7`. Text such as “slept
badly” is not converted into a numeric score.

Exercise headings inherit subsequent set lines. Existing canonical names and
aliases are resolved for preview without mutation. Unmatched headings are
shown explicitly and require a separate checkbox confirmation before the
existing safe repository path may create the canonical identity. No fuzzy
exercise matching is performed.

Supported individual set forms include:

- `70x9`, `70 x 9`, `70x9 @8`, `70x9 @RPE8`, and `70x9 rpe 8`;
- `70x9 rir 2`;
- `warmup 40x10` or `w 40x10`;
- `BW x 10` or `bodyweight x 10`;
- `60 sec` or `45s`; and
- `1 mi` or `400 m`.

Set markers are `warmup`/`w`, `working`, `backoff`, `drop`, `failure`, and
`timed`. An unmarked lifting set is `working`; the importer does not infer
sophisticated set types. Explicit `lb` or `kg` wins. Otherwise a weighted set
uses the validated `FITNESS_DEFAULT_WEIGHT_UNIT` and the preview always shows
the resolved unit. No unit conversion occurs.

Approximation and alternatives are not converted into fake precision. Lines
such as `around 8 reps`, `70 or 75 x 8`, `70x?`, or `3 sets around 10` remain
unresolved and block confirmation. Free-form observations such as “bench felt
hard” are warnings, not invented RPE. The importer never falls back to the
legacy aggregate workout table; vague notes can instead be handled separately
through the explicit legacy retrospective workflow.

### Recommended gym note format

```text
Push
readiness 7

Incline DB
w 40x10
70x9 @8
70x8 @9
70x7 @9.5

Cable Fly
25x12
25x11
25x10

pain 2
```

The dedicated client panel shows the performed timestamp, session scales,
canonical/alias matches, unmatched exercises, resolved units, set order and
type, warnings, and unresolved lines before the confirmation control becomes
available. General tool-run auditing stores only bounded counts and flags, not
the raw scratchpad, operation ID, exercise names, or complete workout details.
Direct phone or Watch capture can eventually replace the scratchpad without
changing this normalized persistence boundary.

## Workout templates and planned session snapshots

Child 4 adds reusable local workout templates without changing normalized
performed-set storage. The three concepts remain deliberately separate:

- **Template** — a reusable future plan that may be edited or archived.
- **Workout session snapshot** — the historical planned truth copied when a
  template workout starts.
- **Performed sets** — the actual training outcome recorded during the
  in-progress workout.

The additive template schema contains:

- `workout_templates` for a unique normalized name, optional workout type,
  active/archived status, bounded notes, and timestamps;
- `workout_template_exercises` for stable exercise-catalog identity,
  deterministic order, strict planned-target JSON, bounded notes, and
  timestamps; and
- `workout_template_operations` for application/database-level operation-ID
  reservation, request-hash conflict detection, and duplicate-write safety.

No planned-set table is needed for V1. The existing planned-target JSON was
already stored independently on each normalized session exercise and already
supported set count, rep range, load/unit, RPE/RIR, and a bounded target note.
Child 4 extends that strict contract with an optional set type, duration, and
distance/unit. All values are bounded, min/max rep relationships are checked,
load and distance units are paired with their values, unknown fields are
rejected, and progression prose or executable expressions are not structured
targets. Template targets store an explicit `working` set type when callers do
not specify another supported type.

Template exercises resolve canonical names and aliases through the stable
exercise catalog without fuzzy matching. An unmatched exercise is blocked
until the caller explicitly confirms creation through the existing exercise
identity path. A template cannot contain the same stable exercise identity
twice. Append order is contiguous and bounded to 100 exercises. Reordering
must name every current exercise exactly once; removal compacts the remaining
order. These mutations affect the reusable template only.

Starting a template is one immediate SQLite transaction. The operation:

1. reserves and validates the local operation ID;
2. resolves an active, non-empty template;
3. enforces the single `in_progress` workout invariant;
4. creates one normalized workout session with the template name/type;
5. copies every ordered exercise and planned target into
   `workout_session_exercises`; and
6. leaves `workout_sets` empty for actual performance logging.

There is no live reference lookup for planned data after the start. Editing a
template from 70 lb to 75 lb does not change an already-started or completed
session's 70 lb snapshot; the next start receives 75 lb. Template removal or
archive also cannot delete or mutate session exercises or performed sets.
The copied session name preserves human-readable historical presentation.
`workout_sessions.source_template_id` also records nullable stable internal
provenance for lineage queries across template renames. It is a foreign key
with `ON DELETE RESTRICT`, which is compatible with the archive-only template
lifecycle and can never cascade into workout history. The field is grouping
metadata only: historical presentation still uses the session-name snapshot,
and historical plan correctness still uses the copied planned targets and
performed sets. Ad-hoc workouts and scratchpad imports leave it `NULL`.

Templates use a simple `active`/`archived` lifecycle. Normal listing returns
active templates only. Archived templates remain readable when explicitly
requested, preserve all workout history, and cannot be started or edited.
Templates are not destructively deleted and do not require ad-hoc, imported,
legacy, or earlier normalized workouts to acquire a fake template.

The local template tools are:

- `create_workout_template` and `update_workout_template`;
- `add_template_exercise`, `update_template_exercise`,
  `remove_template_exercise`, and `reorder_template_exercises`;
- `list_workout_templates` and `get_workout_template`;
- `archive_workout_template`; and
- `start_workout_from_template`.

Routine template reads and writes never invoke Terra, Realtime model parsing,
web research, or another external service. Luna routes explicit requests such
as “Start Push A” and “What's in Push A?” to these local tools. EricOS does not
infer a schedule from available templates. Generic tool auditing retains only
bounded flags, statuses, counts, actions, and duplicate state; it excludes
template names, notes, targets, operation IDs, internal IDs, and workout
history.

The current-workout and historical normalized-workout projections already
keep `plannedTarget` beside, rather than inside, the performed `sets` array.
The bounded workouts Context Assembler therefore includes the session's
planned snapshot and performed data without injecting full reusable template
definitions or exposing internal IDs, operation IDs, or raw transcripts.

## Deterministic weighted double progression

Child 5 adds one narrow local progression strategy without turning EricOS into
a general programming engine. A reusable template exercise may own a nullable,
strict `progressionPolicy`:

```json
{
  "strategy": "double_progression",
  "loadIncrement": 5
}
```

The increment is explicit, positive, bounded, and uses the planned target's
existing weight unit. EricOS does not infer an increment from an exercise name,
equipment, plates, or an lb/kg conversion. Existing template exercises remain
unconfigured after migration because `progression_policy_json` is nullable.
Unknown policy fields, prose instructions, formulas, percentages, and model
configuration are rejected. The additive nullable-column migration is generated
for review but is not applied to the private production database in Child 5.

Progression history joins by stable identities only:

- `workout_sessions.source_template_id` identifies the reusable template
  lineage across template renames;
- `workout_session_exercises.exercise_id` identifies the catalog exercise;
- the session exercise's `plannedTarget` remains the historical plan snapshot;
  and
- `workout_sets` remain the performed outcome.

Session names and exercise display strings never establish lineage. Ad-hoc and
scratchpad-import sessions have null template provenance and do not qualify.
Only completed sessions qualify; in-progress and cancelled sessions are
excluded. Reads inspect at most ten recent completed same-lineage sessions.

The latest eligible session must have snapshotted the current template target's
set count, rep range, weight, weight unit, and target set type. Old attempts do
not repeatedly advance a changed target. After applying 70 → 75, an old 70 lb
performance therefore produces `AWAITING_ATTEMPT_AT_CURRENT_TARGET` until a
completed 75 lb attempt exists. Manual changes to weight, rep range, or set
count use the same matching rule.

Weighted V1 evaluation requires exactly the configured number of completed
target-type sets. Warmups are ignored for a working-set target. Every target
set must contain reps at the planned weight and unit. Missing, skipped, extra,
under-floor, mixed-load, or mixed-unit sets require review; favorable sets are
never cherry-picked. RPE and RIR may appear as bounded supporting evidence but
are not required and do not create an effort-based rule.

The deterministic states are:

- `INCREASE` — every required target set reached `repsMax`; propose current
  weight plus the explicit increment in the same unit;
- `HOLD` — every target set reached at least `repsMin`, but not all reached the
  ceiling;
- `REVIEW_REQUIRED` — the attempt cannot be compared cleanly or a set fell
  below the rep floor;
- `AWAITING_ATTEMPT_AT_CURRENT_TARGET` — same-lineage history exists, but none
  matches the current target;
- `INSUFFICIENT_HISTORY` — no completed same-lineage attempt exists;
- `PROGRESSION_NOT_CONFIGURED` — the exercise has no explicit policy; and
- `UNSUPPORTED_TARGET` — the target is not an explicit weighted rep-range
  target. Timed, distance, bodyweight-only, warmup, and unclear carry targets
  remain preserved but receive no invented progression rule.

Examples:

- `3 × 8–10 @ 70`, followed by `10 / 10 / 10` → `INCREASE` to 75.
- `3 × 8–10 @ 70`, followed by `10 / 9 / 8` → `HOLD` at 70.
- `3 × 8–10 @ 70`, followed by `8 / 7 / 6` → `REVIEW_REQUIRED`.
- After 70 → 75 with no completed 75 attempt →
  `AWAITING_ATTEMPT_AT_CURRENT_TARGET`.

Evaluation is always read-only. `apply_template_progression` is a separate,
explicit local write and currently accepts only a valid `INCREASE`
recommendation. Inside one immediate transaction it re-evaluates the active
template, exercise, current target, policy, and latest bounded performance. If
the visible recommendation changed, application returns `PROGRESSION_STALE`.
The existing template-operation ID and request hash make duplicate delivery a
single update and reject conflicting reuse. Applying progression changes only
the reusable current target; historical sessions remain unchanged and future
template starts receive the new snapshot.

The local tool surface contains policy configuration, single-exercise
evaluation, bounded whole-template evaluation, and explicit application.
Generic audits store only action, decision, success, duplicate/change flags,
and bounded counts—not template/exercise names, notes, operation IDs, hashes,
or workout evidence. Routine evaluation and application never invoke Terra,
Realtime model parsing, web research, or another external service. Context
Assembler input is unchanged.

Still deferred are automatic decreases, deloads, fatigue/readiness-driven
target changes, sleep/soreness/pain programming, volume manipulation,
substitutions, program/week scheduling, mesocycles, Terra fitness prompting,
web fitness research, charts, and mobile or Watch capture.

## Current-session recovery and readiness overlay

Child 6 adds a separate deterministic recovery layer above Child 5. The layers
remain explicit:

1. performance/progression decides what completed matching work mechanically
   justifies;
2. recovery/readiness evaluates only the active workout's explicit check-in;
3. higher-level coaching and longitudinal interpretation remain future work.

Recovery never changes the progression engine's result or template. The
combined read returns the complete performance decision, the complete recovery
decision, and a transparent combined state.

### Signals and policy

The active normalized `workout_sessions` row already stores all V1 signals:

- `readiness` and `energy_before`: 1–10;
- `sleep_quality`: 1–10;
- `soreness_level` and `pain_level`: 0–10; and
- bounded soreness, pain, and recovery notes.

Only explicit numeric values drive the evaluator. A statement such as “I
barely slept” is not converted into a score. Notes are preserved when supplied
but do not determine severity. Missing values remain null and are never treated
as zero, five, or ten.

The V1 policy is a strict, validated local constant rather than a model or
persisted coaching rule. `readiness` and `painLevel` are required. Energy,
sleep, and soreness are optional but affect the result when explicitly present.
The thresholds are:

| Signal | Proceed range | Caution range | Review range |
| --- | --- | --- | --- |
| readiness | 6–10 | 3–5 | 1–2 |
| energy before, if present | 6–10 | 3–5 | 1–2 |
| sleep quality, if present | 6–10 | 3–5 | 1–2 |
| soreness, if present | 0–4 | 5–7 | 8–10 |
| pain | 0–2 | 3–4 | 5–10 |

Pain is evaluated independently and is never averaged into a reassuring
composite. For example, readiness 9, energy 9, sleep 9, and pain 7 returns
`REVIEW_REQUIRED` with `HIGH_PAIN`. The system does not call this an injury,
declare exercise safe, or provide medical clearance.

### Decisions and freshness

The recovery decisions are:

- `PROCEED` when required signals exist and every supplied value is within its
  normal range;
- `CAUTION` when one or more supplied values are moderately outside normal and
  none crosses a review threshold;
- `REVIEW_REQUIRED` when any supplied value crosses its review threshold,
  including pain independently; and
- `INSUFFICIENT_DATA` when required values are missing and no reported signal
  already requires review.

Reason codes name each contributing signal; no weighted or opaque recovery
score is produced. Recovery is session-fresh: only the current `in_progress`
workout is today's state. Completed and cancelled sessions remain historical
and are never silently reused. With no active workout, the read returns
`NO_ACTIVE_WORKOUT`.

`update_workout_recovery_checkin` writes only explicitly supplied active-session
fields. Its dedicated operation ledger stores an operation ID, request hash,
session reference, and timestamp—but no recovery values or notes—so duplicate
Realtime delivery updates once and conflicting reuse is rejected. The additive
Child 6 migration creates only this ledger and index; it does not add a second
health store or alter existing session recovery columns. It is generated for
review and is not applied to the private production database in Child 6.

### Progression overlay

`evaluate_recovery_aware_progression` is read-only. Examples:

- performance `INCREASE → 75`, recovery `PROCEED` →
  `PROGRESSION_AVAILABLE`;
- performance `INCREASE → 75`, recovery `CAUTION` →
  `PROGRESSION_AVAILABLE_BUT_CAUTION`; and
- performance `INCREASE → 75`, recovery `REVIEW_REQUIRED` due to pain →
  `RECOVERY_REVIEW_REQUIRED`, with recovery-aware apply guidance blocked.

`HOLD`, performance `REVIEW_REQUIRED`, awaiting-at-current-target, missing
history, unconfigured progression, and unsupported-target decisions cannot be
upgraded by good recovery. Child 5's explicit `apply_template_progression`
operation is unchanged. Luna uses the overlay before a recovery-aware request
and does not normally apply when recovery requires review or lacks a current
check-in. Manual template edits remain separate and available.

Generic audits retain only action/status codes, updated-field names/counts,
decision/reason counts, and duplicate/change flags. They exclude recovery
values, notes, history, operation IDs, internal IDs, and transcripts. The
Context Assembler is unchanged; its existing bounded completed-workout
projection continues to carry historical numeric recovery fields for future
deliberate analysis design.

Still deferred are medical interpretation, automatic deloads or load decreases,
weekly volume changes, exercise substitutions, longitudinal recovery analytics,
fitness web research, charts, and mobile/Watch work. Child 7's bounded Terra
Fitness Coach layer is documented below.

## Context Assembler

The workouts provider merges bounded legacy and normalized histories in
newest-first order under the existing record and byte limits. Legacy
projection remains compatible. Normalized projection includes session
date/type/status, readiness/recovery fields, canonical exercise key/name,
planned target, and performed set metrics.

The projection excludes raw transcripts, operation IDs, legacy links,
database UUIDs from the data payload, and free-form session/exercise/set
notes. The existing manifest identifies the selected record separately.
Before production migration, the context read path treats the specifically
missing normalized session table as an empty normalized history and continues
serving legacy workouts. Other normalized repository operations still require
the reviewed migration.

## Migration and recovery

The generated Phase 2 Child 1 migration creates only:

- `exercise_catalog`;
- `exercise_aliases`;
- `workout_sessions`;
- `workout_session_exercises`; and
- `workout_sets`.

It adds indexes, unique constraints, foreign keys, and database checks.
It does not alter, copy, delete, or backfill legacy, project, tool-run,
or analysis data. Tests apply the SQL to both a fresh temporary database
and a populated Phase 1-shaped temporary database, then run
`PRAGMA foreign_key_check`.

The reviewed migration was applied to the private production database during
the separately approved Child 1 production-migration step after a verified
backup. Child 2 does not alter the schema or migrate production data. Because
the migration is additive, recovery after normalized writes exist must prefer
backup restoration/export so captured history is not discarded.

## Intentionally deferred

- Program/week entities, schedules, and periodization rules
- Workout generation and progression strategies beyond explicit weighted
  double progression
- Volume, deload, substitution, and recovery-based coaching policy
- Weekly coaching review and Terra fitness prompts
- Rest timers, gym workflow redesign, charts, and workout UI redesign
- Mobile, iPhone, and Apple Watch integration
- Exercise-science web research

## Child 7: Terra Fitness Coach

Child 7 adds an advisory reasoning layer without changing the fitness or
analysis database schemas:

`LOCAL FITNESS DATA AND ENGINES -> TERRA FITNESS COACH -> USER-APPROVED ACTION`

The local workout store, planned snapshots, progression engine, and recovery
engine remain authoritative. Terra interprets a bounded projection of those
facts; it does not recalculate or overwrite them. It has no write tools, and a
recommendation cannot update a workout, template, target, policy, or schedule.
A later explicit Luna request must use the appropriate local mutation tool.

The dedicated `run_fitness_coach_analysis` surface accepts only a current
question, one mode, optional exact template/exercise names, and an optional
bounded history limit. The server resolves entities and builds context. The
client cannot provide database queries, raw context, provider choices, model
names, prompts, or web configuration. Fitness analyses use the existing Terra
model/configuration, high reasoning, `store=false`, timeout, output ceiling,
run/token guards, operation-ID reservation, analysis persistence, and
failure-only behavior.

### Modes and context order

- `SESSION_COACHING`: active session and planned targets, current deterministic
  recovery, relevant template progression, then up to five recent same-lineage
  sessions by default.
- `PLATEAU_ANALYSIS`: exact exercise identity, one resolved template lineage,
  target/policy/progression state, then up to ten chronological matching
  attempts.
- `PROGRAM_REVIEW`: current or archived named template structure and per-
  exercise progression state, then up to five same-lineage sessions.
- `RECOVERY_ANALYSIS`: current recovery decision when a session is active and
  up to eight completed sessions containing numeric recovery and bounded
  performance only.
- `PROGRESS_REVIEW`: optional exact template/exercise scope, current targets and
  progression when available, then up to eight chronological sessions.

Hard ceilings are ten exercise attempts, eight same-template sessions, twenty
template/session exercises, twelve sets per exercise, and 24 KiB for the
fitness bundle. Newest matching rows are selected locally and delivered to
Terra in chronological order. If the byte ceiling is approached, the oldest
historical entries are removed deterministically; oversized non-history facts
fail closed.

Context is split into `deterministicFacts`, `historicalEvidence`, and the
current `userQuestion`. Safe human labels such as `Push A — 2026-08-12` are
used for evidence. Raw database IDs, operation IDs, request hashes,
transcripts, audit history, migration metadata, unrelated projects/workouts,
and historical free-form pain, soreness, recovery, workout, exercise, or set
notes are excluded. Numeric recovery signals remain available only in modes
that need them. Operation IDs are reserved locally for billing/idempotency but
are deliberately omitted from the serialized model request.

Fitness output is strict and bounded: mode, headline, summary, findings with
evidence labels and confidence, advisory recommendations with priority and an
explicit-action flag, cautions, unknowns, and overall confidence. It maps into
existing `analysis_runs` storage and the existing lazy AnalysisPanel. A title
marker lets the panel show a Fitness Coach mode label while historical results
remain retrievable through the normal analysis API.

Personalized Fitness Coach analysis is always web-off in V1. Explicit current
research continues through the existing general Terra research path and is not
silently blended into coaching. A missing/ambiguous entity, context error,
usage guard, timeout, adapter failure, or output-parse failure produces no
invented coaching answer and no web fallback.

The coach must acknowledge deterministic `HOLD`, `INCREASE`, awaiting,
unconfigured-progression, `CAUTION`, and `REVIEW_REQUIRED` facts exactly. It may
be more conservative than recovery policy but cannot upgrade it. It does not
diagnose injuries or medical conditions, create medical clearance, or invent a
hidden recovery/progress score.

Automatic program creation/template mutation, charts, Apple Health/Watch
ingestion, and combined personalized-plus-web fitness research remain
deferred.

## Child 8: desktop workout workspace and Luna text

Child 8 adds a compact desktop navigation surface for the assistant, active
workout, normalized history, templates, import, and persisted analysis. The
fitness workspace is lazy loaded and calls the existing registered local tools;
opening or navigating a view never invokes Terra. Legacy workout cards remain
separate in the Assistant view and are not merged with normalized history.

The active-workout view distinguishes planned snapshots from performed sets,
including warmup/working/skipped state and RPE/RIR. Recovery shows explicit
stored numeric signals and the deterministic local decision/reasons. Its form
updates only fields the user enters. Completion and cancellation require an
explicit confirmation. Template detail shows snapshotted targets and local
progression results; only an exact current `INCREASE` recommendation receives
an apply button, which uses the existing stale-protected operation.

The persistent text composer accepts only bounded natural-language text.
Provider model, system prompt, tools, context, and web controls remain on the
server. Voice and text receive the same server-owned Luna instructions and use
the same registered tool definitions and services. Text tool loops use
`store=false`, no automatic retry, server-generated operation IDs for writes,
and hard model/tool-call ceilings. Large workout-like pastes are diverted to
the existing parse/preview/confirm importer rather than silently sent to Luna.
Fitness Coach buttons only prefill the composer; a user submit is required
before any Terra request can occur.

Mobile/iPhone/Watch work, charts, template editing UI, and automatic Terra
mutations remain deferred. No schema or production-database migration is part
of Child 8.

General Luna text currently has a 4,000-character input ceiling, a five-model-
turn ceiling, an eight-tool-call ceiling, disabled provider retries, and
server-controlled model and tool selection. Child 9 should evaluate a durable
daily/monthly Luna text usage budget. That ledger is deliberately deferred and
is not a Child 8 blocker.

The final Child 8 routing is intentionally one stack:

- voice -> Luna;
- text -> Luna;
- workout scratchpad -> deterministic importer;
- local fitness questions -> local engines; and
- deep personalized fitness questions -> Terra Fitness Coach.

The current gym bridge remains `ChatGPT phone logger -> finalized scratchpad ->
EricOS importer -> normalized history`. Direct mobile, iPhone, Watch, and Apple
Health logging remain deferred.
