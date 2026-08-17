# EricOS Voice Desktop MVP Graduation

## Purpose

This document records the current EricOS desktop MVP
capabilities, known limitations, and final graduation
tests.

It is a checklist and project-status document. It does
not control application behavior.

The graduated intelligence architecture is recorded in
[`PHASE_1_HANDOFF.md`](./PHASE_1_HANDOFF.md). The graduated Fitness Coach V1
architecture is recorded in
[`PHASE_2_HANDOFF.md`](./PHASE_2_HANDOFF.md).

## Project status

- **Phase 1 — Intelligence Foundation: GRADUATED**
- **Phase 2 — Fitness Coach V1: GRADUATED**
- **Next: Phase 3 — Personal OS / Memory / Daily Context**

Phase 3 has not begun. It must extend the existing Luna, Terra, context,
tool, SQLite, audit, and usage-control architecture rather than create a
separate AI stack.

## Current capabilities

- Local Hey Jarvis wake phrase
- Persistent warm openWakeWord Python process
- Browser-based Realtime voice conversations
- Automatic conversation shutdown after inactivity
- Automatic wake-listener resume after conversations
- Morning briefing tool
- Structured workout logging
- Recent workout retrieval
- Project capture
- Active project retrieval
- SQLite persistence
- Windows startup launcher
- Windows scheduled-task startup
- Local Realtime session safeguards
- Wake-process recovery
- Friendly server connection errors
- Speaker-echo protection
- Luna routing for direct conversation, local reads, and local writes
- Bounded Terra analysis over selected EricOS context
- Optional current web research with verified URL sources
- Structured persisted analysis results and five-item history
- Lazy-loaded AnalysisPanel with safe Markdown and source links
- Deterministic Terra failure, idempotency, quota, and recovery behavior
- Canonical exercise identity and normalized workout sessions, exercises,
  and individual performed sets
- Local scratchpad/Gym Logger preview and explicit import confirmation
- Reusable workout templates with immutable planned-session snapshots
- Deterministic progression and current-session recovery/readiness policy
- Advisory, web-off Terra Fitness Coach profiles over bounded local context
- Six-tab desktop workout workspace with normalized history
- Durable Luna text usage accounting and recovery-specific tool narrowing

## Current safety controls

- Only one Realtime session should be active at a time
- Each Realtime session receives a server-side lease
- Leases are released after conversation shutdown
- Sessions have a maximum duration
- Daily session starts are limited
- Monthly connected time is limited
- The permanent OpenAI API key remains server-side
- Runtime state remains outside Git
- Local private database files remain outside Git
- Terra usage is accounted from persisted analysis-run metadata
- Terra total runs default to 20 per day and 200 per month
- Terra web runs default to 5 per day and 40 per month
- Terra token circuit breakers default to 250,000 per day and
  2,000,000 per month, with separate web defaults of 150,000
  per day and 1,000,000 per month
- Terra limits use the `America/New_York` calendar by default
- Terra keeps at most 20 verified, deduplicated sources per run
- Terra has no automatic retry or fallback-model path
- Stale Terra runs are recovered during a later request rather
  than by a background daemon
- The HTTP server binds to `127.0.0.1` and browser requests must
  use the configured loopback origin
- Luna text turns reserve a durable operation before provider use, default to
  25 daily and 300 monthly runs, and use 250,000 daily and 2,000,000 monthly
  token circuit breakers in the `America/New_York` calendar
- A single Luna ledger row accounts for the complete function loop; blocked
  and duplicate turns make zero provider calls, and stale running rows retain
  known accounting before normal calendar-window expiry

## Terra hardening behavior

Terra run limits count every operation that is successfully
reserved in the local database, including failed attempts. Token
limits count persisted provider usage. The token controls are
circuit breakers rather than preflight cost estimators: one
completed request may cross a threshold, and subsequent requests
then fail closed before context assembly or an OpenAI request.

The default guard order is daily total runs, monthly total runs,
daily web runs, monthly web runs, daily total tokens, monthly total
tokens, daily web tokens, and monthly web tokens. Operation-ID
lookup happens first so an existing operation remains idempotently
readable even after a limit is reached.

The existing Terra request ceilings remain 120 seconds, 8,000
output tokens, and four web tool calls. Automatic retries and
fallback models remain disabled. Running analyses older than
240 seconds are marked failed when a later Terra request starts;
recent running analyses are left untouched. No recovery daemon is
introduced.

Verified `https` sources are deduplicated by URL while preserving
the adapter's deterministic provider order, then truncated to 20
by default. The observed high-source-volume cases are therefore
bounded before persistence and display. Non-URL or specialized
provider provenance is not promoted into the trusted-source model;
weather, sports, finance, and similar shapes remain a later task
and safely fail required-research validation when no verified URL
source is available.

EricOS remains a single-user desktop application. Loopback binding
prevents LAN exposure and the origin check rejects browser requests
from origins other than the configured loopback client. Requests
without an `Origin` header remain available to trusted native local
scripts such as the smoke test. These controls are not user
authentication and do not defend against another process already
running as the same local user.

Analysis API projections omit assembled private context and raw
model request material. Hardening diagnostics contain only bounded
counts, stages, configured limits, web mode, and stable error codes;
they do not include prompts, transcripts, source URLs, or analysis
content.

## Known limitations

- The wake phrase is Hey Jarvis rather than Okay Chat
- Google Calendar is not connected
- Hands-free mode may require one Arm click after a full
  browser restart
- Eric cannot reliably interrupt EricOS while EricOS is
  speaking because the microphone is temporarily muted
- Realtime usage limits are based on connected time rather
  than exact API cost
- Terra token limits are usage circuit breakers, not exact pricing
  or pre-request token estimates
- External actions are not enabled
- There is no phone client
- There is no Apple Watch client
- There is no custom long-term memory system yet
- The grocery, investing, and bike modules are not yet
  implemented
- Genuine long-history progression and Fitness Coach scenarios remain
  operational acceptance items until enough real workout history accumulates

## Later hardening follow-ups

- Investigate/support trusted non-standard or specialized
  provider source provenance (for example weather, sports,
  or finance-style web-search sources) separately from
  ordinary verified URL sources.
- Consider authenticated local IPC or an equivalent stronger
  boundary if the single-user loopback trust model changes.
- Investigate the one observed `tsx watch` Node `ENOMEM` only if it
  recurs during normal development; the built server remains the
  accepted smoke-test path.
- Add exact dollar accounting only if token/run circuit breakers are
  no longer sufficient.
- Optimize the general Vite main bundle separately from Phase 1.
- Continue reducing occasional Realtime pre-tool/progress narration.
- Treat mobile and watch clients as later product phases.

## Required technical checks

The Phase 1 technical baseline is maintained by these checks:

- `npm run typecheck`
- `npm run build`
- `scripts/smoke-test.ps1`
- The backend health endpoint responds
- The wake-status endpoint responds
- The Realtime guard endpoint responds
- Only one logical wake-listener process runs
- The persistent Python process survives multiple
  conversations
- The wake listener resumes after every conversation
- Server shutdown produces a readable client error
- Duplicate Realtime sessions are blocked
- Realtime leases are released correctly
- Echo does not create false user transcript messages

## Real-world graduation test

Complete five consecutive wake-word conversations:

1. Ask EricOS about active project ideas.
2. Ask EricOS about the most recent workout.
3. Request a morning briefing.
4. Record a clearly labeled test workout.
5. Ask one general question and allow the conversation to
   close automatically from inactivity.

After each conversation, confirm:

- EricOS hears the initial request
- EricOS gives one complete response
- EricOS does not interrupt itself
- No false Eric transcript message appears
- The Realtime session closes successfully
- The wake listener returns to listening
- The same logical Python listener remains active

## Windows startup test

- Stop all existing EricOS processes
- Start the `EricOS Voice` scheduled task
- Wait for the client and server to start
- Confirm the health endpoint responds
- Confirm the browser opens EricOS
- Confirm hands-free mode can be armed
- Confirm the wake phrase starts a conversation

## Graduation decision

The Phase 1 intelligence foundation is complete and graduated. Its
graduation acceptance established that:

- The automated suite, typecheck, build, diff check, and local smoke pass
- Critical Terra failure modes have deterministic regression coverage
- Privacy projections, loopback security, and usage guards remain intact
- The Phase 1 handoff matches the implementation
- No unresolved Phase 1 blocker remains

The following remain non-blocking manual operational checks for the
physical desktop wake/Realtime experience:

- Five consecutive real-world sessions pass
- Windows startup works
- No critical session, wake, echo, or billing-safeguard
  issues remain

Phase 2 Fitness Coach V1 is also complete and graduated. Its graduation
acceptance established that:

- The normalized schema, importer, templates, immutable snapshots,
  progression, recovery, and Fitness Coach boundaries pass deterministic
  regression coverage.
- A realistic disposable browser workflow, server restart, browser reload,
  and interrupted active workout preserve authoritative SQLite state.
- The production Luna recovery fast path exposes only
  `evaluate_workout_readiness`, materially reduces input cost, and retains
  correct deterministic behavior without web or Terra.
- Luna text usage is durably reserved and accounted, privacy-safe audit source
  labels remain intact, and production fitness contents remain unchanged by
  the graduation request.
- No unresolved code-level Phase 2 blocker remains.

First genuine production import/template/progression/recovery and long-history
coaching scenarios remain non-blocking operational acceptance items documented
in `PHASE_2_HANDOFF.md`.
