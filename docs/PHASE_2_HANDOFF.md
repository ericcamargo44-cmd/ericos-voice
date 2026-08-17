# Phase 2 Fitness Coach V1 Handoff

## Status and boundary

Phase 2 is complete and graduated as **Fitness Coach V1**. It extends the
Phase 1 Luna/Terra foundation with normalized local fitness data,
deterministic workout decisions, a dedicated Terra coaching profile, and a
desktop workout workspace. It does not begin Phase 3.

The next product phase is **Phase 3 — Personal OS / Memory / Daily Context**.
Phase 3 must build on the existing Luna, Terra, context, tool, SQLite, audit,
and usage-control architecture rather than create a separate AI stack.

`AGENTS.md` remains the operational source of truth for validation, privacy,
Realtime, wake-listener, and code-change safeguards. The detailed Phase 2
contracts remain in
[`PHASE_2_FITNESS_DATA_FOUNDATION.md`](./PHASE_2_FITNESS_DATA_FOUNDATION.md).

## Children 1–9

| Child | Delivered capability |
| --- | --- |
| 1 | Additive normalized fitness schema, exercise identity, session/exercise/set repositories, temporary migration proof, and production migration |
| 2 | Strict idempotent normalized workout tools for live/ad-hoc voice and UI logging |
| 3 | Deterministic scratchpad parser, preview/confirm boundary, and ChatGPT Gym Logger bridge |
| 4 | Reusable workout templates, ordered exercises, and immutable planned-session snapshots |
| 5 | Deterministic weighted double-progression evaluation and explicit guarded apply |
| 6 | Current-session recovery/readiness check-ins and a transparent progression overlay |
| 7 | Terra Fitness Coach profiles, bounded authoritative context, advisory output, and web-off personalized analysis |
| 8 | Six-tab desktop workout workspace, normalized history, importer UI, Fitness Coach prefill, and general Luna text interaction |
| 9 | Luna text fast-path tool selection, durable usage accounting, audit-source hardening, acceptance coverage, and Phase 2 graduation |

## Final architecture

```text
local openWakeWord listener
  -> browser Realtime voice session with Luna
     -> local deterministic tools (source=voice)
     -> dedicated Terra analysis tools when explicitly requested

desktop text composer
  -> Luna Responses turn (source=text)
     -> server-selected model and tool surface
     -> local deterministic tools
     -> dedicated Terra analysis only for a substantial explicit request

desktop workspace
  -> presentation-safe local API reads and explicit UI writes (source=ui)

all local state
  -> SQLite repositories, operation-ID idempotency, migrations, and compact audits
```

The server owns model selection, tool selection, web policy, usage limits,
and operation-ID reservation. The browser never receives the permanent API
key and cannot select a provider or model.

## Normalized fitness model

The Phase 1 `workouts` table remains readable for legacy history. New
fitness behavior uses the normalized hierarchy:

```text
exercise_catalog
  -> exercise_aliases
  -> workout_template_exercises -> workout_templates
  -> workout_session_exercises -> workout_sessions
       -> workout_sets
```

- `exercise_catalog` provides one stable canonical exercise identity.
- `exercise_aliases` maps normalized alternate names to that identity.
- `workout_sessions` records status, type, time, optional recovery signals,
  source-template lineage, and operation idempotency.
- `workout_session_exercises` preserves deterministic order, display name,
  stable exercise identity, and the planned target snapshot used that day.
- `workout_sets` records individual completed or skipped work with explicit
  set type, reps, weight/unit, RPE/RIR, duration, or distance/unit.
- Template and recovery operation tables make duplicate writes safe without
  copying private values into generic audit rows.

Database constraints reject invalid statuses, ranges, missing metric/unit
pairs, orphan rows, and invalid completed-set shapes. A completed set never
uses a fabricated zero metric.

## Live and ad-hoc workout logging

Luna voice/text and the local UI share the same canonical tools. A session is
started explicitly, exercises resolve through canonical identity/aliases,
sets append in stable order, and correction/skip/complete/cancel operations
are explicit. Only one workout may be active. A browser close or server
restart does not cancel it; current state is restored from SQLite.

Every write carries an application operation ID. Replaying the same logical
write returns the existing result, while reusing an operation ID with a
different payload fails closed.

## Scratchpad importer and Gym Logger bridge

The importer is a zero-model local parser. The workflow is:

1. Paste a ChatGPT Gym Logger-style block.
2. Parse and preview locally.
3. Inspect workout metadata, units, sets, RPE/RIR, recovery fields, warnings,
   ambiguities, and unmatched exercises.
4. Explicitly approve creation of unmatched canonical exercises when needed.
5. Confirm; the server reparses the original source and writes one atomic,
   completed normalized session.

Uncertainty, incomplete performance, and aggregate set descriptions remain
unresolved and block confirmation. The parser does not ask a model to guess.
Duplicate confirmation is idempotent, and an active-workout conflict produces
no partial import.

## Templates and planned snapshots

Templates are local reusable plans with stable identity, active/archived
status, ordered canonical exercises, strict planned targets, optional notes,
and optional progression policy. Starting a template atomically creates an
active session and copies each planned target into the session exercise.

That copied target is immutable historical evidence. Later template edits,
exercise removal, archive, or progression apply affect future starts only;
they never rewrite past planned-versus-performed history. Sessions retain
source-template lineage across a template rename.

## Deterministic progression

V1 supports explicit weighted double progression. Evaluation uses only the
latest completed session from the same stable template/exercise lineage and
requires an exact match to the current planned target dimensions.

The engine returns explicit states such as `INCREASE`, `HOLD`,
`REVIEW_REQUIRED`, insufficient/unconfigured states, and post-apply
`AWAITING`. It never automatically decreases load. Applying an increase is a
separate idempotent write guarded by the exact evaluated recommendation and
stale-state checks. Only future template starts receive the changed target.

## Recovery and readiness

Recovery values belong to the current active session. Readiness and pain are
required for a readiness decision; energy, sleep, and soreness are optional
supporting signals. Missing values remain explicit.

The policy evaluates signals independently instead of hiding them in a
composite score. Elevated pain cannot be compensated by stronger readiness or
energy. Recovery can hold or escalate a progression decision but never
upgrade deterministic performance evidence or mutate a template by itself.
Check-ins are partial, idempotent, and rejected for stale/terminal sessions.

## Terra Fitness Coach

Fitness Coach reuses the Phase 1 Terra service, operation reservation, usage
guards, persistence, presentation, and failure policy. Supported profiles
assemble bounded authoritative fitness facts for session coaching, plateau
analysis, program review, recovery analysis, and progress review.

Deterministic local facts remain authoritative. Terra is advisory only, has
no fitness write tool, cannot apply progression, and cannot mutate a workout
or template. Personalized fitness analysis is web-off in V1. Invalid targets,
context failures, malformed output, provider failure, timeout, refusal, and
usage exhaustion fail closed without a substitute answer or web fallback.

Historical unrestricted recovery/pain notes are not automatically included
in Terra context. Context and generic audits omit internal IDs, operation
IDs, request hashes, raw transcripts, and private notes.

## Desktop workspace

The React client exposes six workspace views:

- **Assistant** — Luna text composer, Realtime voice controls, wake controls,
  and bounded legacy summaries.
- **Current** — active normalized session, planned versus performed work,
  recovery check-in, readiness result, and explicit completion/cancellation.
- **History** — bounded normalized sessions and a Fitness Coach prefill.
- **Templates** — active/archived plans, targets, progression state, template
  start, and Fitness Coach prefill.
- **Import** — local scratchpad preview and explicit confirmation.
- **Analysis** — persisted presentation-safe Terra history and results.

The fitness, importer, composer, and analysis surfaces are lazy-loaded. Page
load, navigation, refresh, importer parsing, repository reads, and prefill
actions make no model request. Workout-shaped text is diverted to Import
instead of being submitted to Luna accidentally.

## Luna text and voice routing

Realtime voice keeps its existing one-session lease architecture and uses
`source=voice`. Typed Luna turns use the Responses API with `store=false`,
manual replay of response output items during a function loop, SDK retries
disabled, and `source=text` tool execution.

The server normally exposes the canonical non-approval tool surface. A narrow,
unambiguous current-recovery lookup exposes only
`evaluate_workout_readiness`; broader, analytical, mutating, or ambiguous
requests retain the full appropriate surface. This reduces schema cost without
forking fitness business logic or changing the shared Luna instructions.

Graduation measured the recovery envelope at 4,843 bytes versus 33,895 bytes
for all tools (85.7% smaller). The accepted production turn used two provider
requests and 2,261 input, 86 output, and 2,347 total tokens, versus the Child 8
baseline of 15,531 input, 74 output, and 15,605 total tokens. It called only
`evaluate_workout_readiness`, used no web/Terra path, and returned the
deterministic missing-signal state without inventing values.

## Usage and cost safeguards

Luna text turns reserve one durable `luna_text_runs` row before a potentially
billable request. One row covers the full function loop and accumulates every
provider response. Duplicate or blocked operation IDs produce zero provider
calls. Failed turns retain known usage. Stale running rows are marked failed
after 15 minutes by a later reservation, keep their known accounting, and age
out through normal calendar windows.

| Luna text key | Default |
| --- | ---: |
| `LUNA_TEXT_MODEL` | `gpt-5.6-luna` |
| `LUNA_TEXT_DAILY_RUN_LIMIT` | `25` |
| `LUNA_TEXT_MONTHLY_RUN_LIMIT` | `300` |
| `LUNA_TEXT_DAILY_TOKEN_LIMIT` | `250000` |
| `LUNA_TEXT_MONTHLY_TOKEN_LIMIT` | `2000000` |
| `LUNA_TEXT_STALE_RUN_MS` | `900000` |
| `LUNA_TEXT_USAGE_TIME_ZONE` | `America/New_York` |

Terra keeps its separate Phase 1 run, web-run, token, timeout, output, source,
and stale-run controls. Luna and Terra accounting are not combined or used as
preflight token estimates.

## Audit, privacy, and local security

Tool audits use these explicit source labels:

- `voice` — Realtime Luna execution;
- `text` — typed Luna orchestration;
- `ui` — direct workspace/API interaction.

Audit projections store compact structural metadata, not raw workout values,
questions, transcripts, notes, model output, operation-ID values, request
hashes, internal database IDs, or raw failure messages. Old audit history is
not rewritten.

The Express API binds only to `127.0.0.1`. Browser requests must match the
configured loopback origin; origin-less native/local scripts remain
intentional. Body size remains limited. This is a single-user desktop trust
boundary, not authentication against another process running as the same OS
user. Secrets stay in untracked server configuration, and private SQLite,
backup, runtime, log, and virtual-environment files stay outside Git.

## Operational workflow

1. Start EricOS through the normal Windows launcher or development command.
2. Use Realtime or typed Luna for conversational orchestration.
3. Use Current/History/Templates/Import for deterministic local fitness work.
4. Preview and explicitly confirm scratchpad imports.
5. Record readiness/pain during the active workout when a recovery decision is
   wanted.
6. Request Fitness Coach only when Terra-level personalized reasoning is
   desired; review advice before any separate local write.
7. Use Analysis to reopen persisted results without another model request.

Before a code change is complete, run the commands required by `AGENTS.md`:

```powershell
npm test
npm run typecheck
npm run build
git diff --check
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\smoke-test.ps1
```

The smoke test requires the built server already running on port 3001 and
makes no OpenAI request.

## Deferred operational acceptance

These are non-blocking and must occur naturally with genuine data rather than
fabricated production records:

- first genuine Gym Logger production import;
- first genuine workout template and repeated genuine template usage;
- first genuine progression `HOLD` and `INCREASE`;
- first genuine progression apply and post-apply `AWAITING`;
- genuine recovery check-in during a real workout;
- long-history `PLATEAU_ANALYSIS`, `PROGRAM_REVIEW`, `RECOVERY_ANALYSIS`, and
  `PROGRESS_REVIEW`.

## Known limitations and maintenance watch items

- Exact dollar accounting is not implemented; persisted run/token controls are
  circuit breakers.
- Specialized non-URL provider provenance remains fail-closed and deferred.
- The general Vite main chunk still has the accepted size warning.
- Investigate the intermittent Windows `tsx` `uv_os_get_passwd` ENOMEM only if
  it recurs during normal development; built-server validation is accepted.
- The local loopback/origin boundary is not per-user authentication.
- Physical five-wake-cycle and Windows-startup checks remain operational,
  hardware-dependent acceptance.
- Mobile, Apple Watch, Apple Health, external write actions, and automatic
  program mutation are not part of Fitness Coach V1.

## Phase 3 boundary

Phase 3 is **Personal OS / Memory / Daily Context**. It may extend bounded
context, memory, and daily orchestration, but must preserve the current local
data ownership, operation idempotency, audit projections, explicit external
action approvals, Realtime leases, and separate Luna/Terra billing controls.
This handoff authorizes no Phase 3 implementation.
