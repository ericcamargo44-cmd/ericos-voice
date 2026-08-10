# EricOS Voice Desktop MVP Graduation

## Purpose

This document records the current EricOS desktop MVP
capabilities, known limitations, and final graduation
tests.

It is a checklist and project-status document. It does
not control application behavior.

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

## Known limitations

- The wake phrase is Hey Jarvis rather than Okay Chat
- Google Calendar is not connected
- Hands-free mode may require one Arm click after a full
  browser restart
- Eric cannot reliably interrupt EricOS while EricOS is
  speaking because the microphone is temporarily muted
- Realtime usage limits are based on connected time rather
  than exact API cost
- External actions are not enabled
- There is no phone client
- There is no Apple Watch client
- There is no custom long-term memory system yet
- The grocery, investing, and bike modules are not yet
  implemented

## Later hardening follow-ups

- Investigate/support trusted non-standard or specialized
  provider source provenance (for example weather, sports,
  or finance-style web-search sources) separately from
  ordinary verified URL sources.

## Required technical checks

The desktop MVP is not considered graduated until all of
these succeed:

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

The desktop MVP is considered graduated when:

- All required technical checks pass
- Five consecutive real-world sessions pass
- Windows startup works
- No critical session, wake, echo, or billing-safeguard
  issues remain
- All changes are committed and pushed
