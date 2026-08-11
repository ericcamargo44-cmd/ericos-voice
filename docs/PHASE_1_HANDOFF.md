# Phase 1 Intelligence Foundation Handoff

## Status and scope

Phase 1 is complete and graduated as the EricOS Luna/Terra
intelligence foundation.
It does not include Phase 2 Fitness Coach behavior. The repository
instructions in `AGENTS.md` remain the operational source of truth
for validation, privacy, wake-listener, and Realtime safeguards.

## Architecture

```text
openWakeWord listener
  -> browser Realtime session with Luna
     -> simple conversation
     -> local read/write tools backed by SQLite
     -> run_deep_analysis
        -> operation-ID reservation and usage guards
        -> bounded EricOS context
        -> Terra Responses request
        -> optional bounded web research
        -> verified-source and structured-output validation
        -> persisted analysis
        -> compact Luna result plus AnalysisPanel presentation
```

The permanent API key stays on the server. Realtime uses a temporary
credential and a server-side lease. Terra is not a second interactive
voice session; it is a bounded tool path invoked by Luna for substantial
reasoning.

## Phase 1 capability inventory

- A zero-new-dependency `node:test` regression foundation covers the
  client and server through the root scripts.
- Additive reviewed migrations and repository helpers persist analysis
  runs, structured results, token metadata, and verified sources.
- The Context Assembler selects only requested domains, uses per-provider
  and global byte limits, and emits a record-identifying manifest without
  copying raw transcripts or tool-run payloads into context.
- Terra performs one configurable high-reasoning Responses request with
  strict structured output, a 120-second timeout, and no retry or fallback
  model.
- Web research is selective: local/personalized reasoning uses `off`,
  current research can use `required`, and only trusted provider URL
  evidence becomes a clickable source.
- Luna exposes Terra through a dedicated privacy-projected tool. Compact
  results return to Realtime while full successful results persist for the
  client.
- The lazy AnalysisPanel renders safe Markdown, qualitative confidence,
  verified source links, and a five-item persisted history. History reads
  never invoke Terra.
- Persisted daily/monthly run and token guards, source bounding, stale-run
  recovery, local origin validation, and operation-ID idempotency make the
  path bounded and recoverable.

## Routing principles

| Request | Route |
| --- | --- |
| Greeting, stable explanation, or simple reasoning | Luna directly |
| Saved workout/project retrieval | Local read tool |
| Explicit workout logging or project capture | Local write tool; confirm only after persistence |
| Substantial reasoning over saved EricOS history | Terra with `webMode=off` |
| Explicit current/external research | Terra with `webMode=required` |

`webMode=auto` is available for a concrete case where current information
may materially help, but it is not the default. Failed required research
returns `failure_only`; Luna must not silently substitute general knowledge.

## Acceptance evidence

- Deterministic tests cover local reads/writes, Terra local analysis,
  required research success/failure, persisted UI recovery, all usage
  guards, concurrency, stale recovery, privacy projections, and client
  cleanup.
- The accepted Child 6 validation recorded one succeeded
  `webMode=required`, `usedWeb=true` analysis with 30 persisted sources
  and one correlated successful `run_deep_analysis` audit row. This is
  historical acceptance evidence and is not repeated during graduation.
- New analyses deduplicate and persist at most 20 verified sources.
- Five physical wake-word/Realtime cycles require a microphone, browser,
  and paid Realtime sessions. They remain the manual operational checklist
  in `MVP_GRADUATION.md`; automated acceptance must not claim those cycles
  occurred.

## Limits and environment keys

These are application circuit breakers, not exact dollar accounting.

| Key | Phase 1 default |
| --- | ---: |
| `TERRA_MODEL` | Required when Terra is invoked; example uses `gpt-5.6-terra` |
| `TERRA_REASONING_EFFORT` | `high` |
| `TERRA_WEB_ENABLED` | `false` |
| `TERRA_DAILY_RUN_LIMIT` | `20` |
| `TERRA_MONTHLY_RUN_LIMIT` | `200` |
| `TERRA_DAILY_WEB_RUN_LIMIT` | `5` |
| `TERRA_MONTHLY_WEB_RUN_LIMIT` | `40` |
| `TERRA_DAILY_TOKEN_LIMIT` | `250000` |
| `TERRA_MONTHLY_TOKEN_LIMIT` | `2000000` |
| `TERRA_DAILY_WEB_TOKEN_LIMIT` | `150000` |
| `TERRA_MONTHLY_WEB_TOKEN_LIMIT` | `1000000` |
| `TERRA_TIMEOUT_MS` | `120000` |
| `TERRA_MAX_OUTPUT_TOKENS` | `8000` |
| `TERRA_MAX_WEB_TOOL_CALLS` | `4` |
| `TERRA_MAX_PERSISTED_SOURCES` | `20` |
| `TERRA_STALE_RUN_MS` | `240000` |
| `TERRA_USAGE_TIME_ZONE` | `America/New_York` |
| `IDLE_TIMEOUT_SECONDS` | `45` |
| `REALTIME_MAX_SESSION_SECONDS` | `180` |
| `REALTIME_MAX_MONTHLY_SECONDS` | `3600` |
| `REALTIME_MAX_DAILY_SESSION_STARTS` | `25` |

`CLIENT_ORIGIN` defaults to `http://localhost:5173` and must be a
loopback HTTP(S) origin. `SERVER_PORT` defaults to `3001`; the server binds
that port only on `127.0.0.1`. Secret values belong only in the untracked
`server/.env`.

## Failure matrix

| Failure | Deterministic behavior |
| --- | --- |
| Missing/invalid Terra configuration | `TERRA_CONFIGURATION_ERROR`; no request when configuration cannot be created |
| Provider/model failure | `TERRA_MODEL_ERROR`; terminal failed analysis |
| Terra timeout | `TERRA_TIMEOUT`; terminal failure, abort, no automatic retry |
| Required web while disabled | `TERRA_WEB_DISABLED` |
| Hosted web call failure | `TERRA_WEB_FAILED` |
| Completed search without verified URL sources | Safe `TERRA_WEB_FAILED` |
| Invalid structured output | `TERRA_INVALID_OUTPUT`; malformed result is not persisted as success |
| Duplicate operation ID | Existing success/failure/in-progress result; no second adapter call |
| Concurrent same operation | Database uniqueness permits at most one adapter execution |
| Stale running row | Failed with `TERRA_STALE_RUN_RECOVERED` after 240 seconds |
| Run/token guard exhausted | Specific guard code before context assembly or adapter execution |
| Client/tool failure | Analysis activity finishes; idle and wake/session recovery can resume |

Usage exhaustion is not described as an OpenAI outage, timeout, or model
failure. Required-current failures remain fail-closed.

## Privacy and local security

Analysis presentation endpoints expose the title, summaries, structured
sections, qualitative confidence, verified sources, and creation time.
They omit operation IDs, requests, raw context, raw transcripts, tool audit
payloads, provider responses, token internals, environment values, and API
keys. Terra diagnostics contain bounded stages, codes, counts, and limits;
they omit prompts, answers, URLs, personal context, headers, and credentials.

EricOS Phase 1 is a single-user local desktop application. Loopback binding
prevents LAN exposure and unexpected browser origins receive a sanitized
rejection. Origin-less native local clients are intentionally supported for
scripts such as the smoke test. This boundary is not authentication for an
internet-facing or multi-user service.

## Specialized provenance

Ordinary provider-verified `https` URL citations and completed web-search
source metadata are supported. A trusted specialized provider result without
a supported displayable URL, such as some weather, sports, or finance shapes,
may fail required-mode verification safely. Phase 1 does not fabricate links
or weaken source verification to accept it.

## Phase 2 Fitness Coach starting point

The current workout record stores:

- workout type and performed/created timestamps;
- duration and basketball minutes;
- exercises as a JSON array with name, optional aggregate sets, textual reps,
  optional weight/unit, and notes;
- before/after energy, soreness notes, pain notes, summary, optional raw
  transcript, and source.

`save_workout` is a direct local write tool and `get_recent_workouts` is a
bounded local read tool. The write tool records the current time, has no
workout operation-ID deduplication, and is currently marked
`approvalRequired=false`. Terra receives bounded recent workout records with
the structured fields above, while raw transcripts are deliberately excluded.

Fitness Coach V1 should evolve this foundation rather than create a separate
AI stack. Likely schema/tool decisions include normalized exercises and
per-set rows, per-set reps/loads, RPE/RIR, stable exercise identity, session
templates, progression targets, structured soreness/recovery, substitutions,
program/week relationships, historical workout entry, and workout-write
idempotency. These are Phase 2 gaps, not Phase 1 blockers.

## Deferred items

- Display-safe specialized non-URL provider provenance.
- The one observed `tsx watch` Node `ENOMEM`, to investigate only if it
  recurs during normal development.
- Exact dollar-price accounting.
- Stronger authenticated local IPC if the threat model changes.
- General Vite main-bundle optimization.
- Occasional Realtime pre-tool/progress narration.
- Mobile and watch clients.

## Validation and next phase

Run from the repository root:

```powershell
npm test
npm run typecheck
npm run build
git diff --check
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\smoke-test.ps1
```

The smoke test requires the server on port 3001 and makes no OpenAI request.
Phase 2 starts with **Fitness Coach V1** and should build on the existing
Luna/Terra/tool/context/database architecture.
