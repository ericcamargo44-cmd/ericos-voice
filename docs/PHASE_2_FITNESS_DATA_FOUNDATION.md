# Phase 2 Fitness Data Foundation

## Scope

Phase 2 Child 1 adds normalized fitness data for future coaching. It
does not generate workouts, recommend progression, change Luna/Terra
routing, redesign the workout UI, or migrate the production database.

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

Program, week, and template tables are deferred. Their identities and
lifecycle are not established yet, and nullable unverified foreign keys
would add ambiguity. They can be introduced additively when the planning
child defines those contracts.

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
repository operations; no new public workout API or client tool is added
in Child 1.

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

The generated Phase 2 migration creates only:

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

The migration has not been applied to `data/ericos.db`. Before production
authorization, review the generated SQL and create a verified database
backup. Because the migration is additive and its tables begin empty,
recovery before normalized writes is backup restoration or removal of the
new tables in reverse dependency order. After normalized writes exist,
backup restoration/export must be preferred so captured history is not
discarded.

## Intentionally deferred

- Program/week/template entities and periodization rules
- Workout generation and progression recommendations
- Volume, deload, substitution, and recovery-based coaching policy
- Weekly coaching review and Terra fitness prompts
- Rest timers, gym workflow redesign, charts, and workout UI redesign
- Mobile, iPhone, and Apple Watch integration
- Exercise-science web research
