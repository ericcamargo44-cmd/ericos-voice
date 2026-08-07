# EricOS Voice Repository Instructions

## Project purpose

EricOS Voice is Eric's desktop-first personal voice
assistant.

The application uses:

- A React and TypeScript client
- An Express and TypeScript server
- SQLite for local persistence
- A local Python openWakeWord listener
- The OpenAI Realtime API for voice conversations
- PowerShell scripts for Windows startup and testing

## Repository structure

- `client/` contains the Vite React interface.
- `server/` contains the Express API, database code,
  tools, wake-word bridge, and Realtime safeguards.
- `wake/` contains the Python openWakeWord listener.
- `scripts/` contains Windows startup and test scripts.
- `docs/` contains architecture and roadmap documents.
- `.runtime/` contains temporary local runtime state.
- `data/` contains local private database data.

## Required validation

Before declaring a code change complete, run:

`npm run typecheck`

Then run:

`npm run build`

For changes involving the server or wake listener, also run:

`powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\smoke-test.ps1`

The smoke test requires the EricOS server to already be
running on port 3001.

## Security and privacy

- Never expose the permanent OpenAI API key to the client.
- Never commit `server/.env`.
- Never commit `.runtime/`.
- Never commit `wake/.venv/`.
- Never commit the local SQLite database.
- Treat workout, project, grocery, finance, and personal
  information as private local data.
- Do not add external write actions without an explicit
  approval system.

## Wake-listener architecture

EricOS should run one logical persistent Python wake
listener.

The listener loads openWakeWord once and accepts these
commands through standard input:

- `pause`
- `resume`
- `status`
- `shutdown`

The listener must release the microphone before a
Realtime browser session starts.

After the Realtime session closes, the same Python
process should resume listening.

Do not replace this design with a permanently connected
paid Realtime session.

## Realtime-session rules

- Only one Realtime voice session may be active.
- Acquire a server-side lease before returning a
  temporary Realtime credential.
- Release the lease after manual stop, inactivity,
  errors, hard timeout, or page unload.
- Preserve the per-session, daily, and monthly safety
  limits.
- Do not create automatic reconnection loops that could
  repeatedly create paid sessions.
- The permanent API key must remain server-side.

## Phase 1 Luna/Terra checkpoints

- EricOS must bind its local HTTP API to loopback only. A larger
  authentication boundary is deferred to later hardening work.
- Before any potentially billable Terra request, EricOS must
  reserve and check the operation ID in the local application and
  database. Provider request idempotency is defense-in-depth, not
  the primary safeguard.
- Do not expose `run_deep_analysis` through the generic Luna tool
  path until a tool-specific audit projection prevents
  `tool_runs` from copying the full request, private context, raw
  transcript, or complete analysis output.
- Keep `TERRA_MODEL` configurable. Child 4 should begin evaluation
  with `gpt-5.6-terra` at high reasoning and, only after explicit
  approval for billable calls, compare representative EricOS
  analyses with `gpt-5.6-sol` at high reasoning. Choose from
  measured quality, latency, and token usage rather than the model
  name.
- Child 2 must prove additive migrations against both a fresh
  temporary database and a temporary database matching the current
  EricOS schema. Review generated SQL before touching the private
  database.

## Tool behavior

- Never claim that something was saved until database
  persistence succeeds.
- Do not invent workout details.
- Do not invent project requirements or deadlines.
- Preserve project-capture idempotency.
- Keep external actions disabled unless a later task
  explicitly introduces approval boundaries.

## Code-change discipline

- Make the smallest reliable change needed for the task.
- Do not restructure unrelated working code.
- Preserve existing project behavior unless the task
  explicitly requires a behavior change.
- Report failed tests or unresolved errors clearly.
