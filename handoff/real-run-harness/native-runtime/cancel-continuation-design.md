# Cancel keeps the conversation (setup-token provider) — design, 2026-12-01

Owner: "Yes, go ahead" on keeping a conversation going after a cancel. Local and uncommitted
(GitHub write freeze). Worktree package-consolidation-plan-a878cc.

## Outcome
Pressing Esc during a managed (native-runtime) turn ends that turn like any cancelled turn: what the
turn did stays in the conversation, and the next message continues the same conversation on the
same native process. When the provider cannot stop the turn cleanly, the conversation ends as
before (fail-closed).

## Probe facts (real pinned executable, loopback, no token)
- `query.interrupt()` resolves in ~5 ms with `{ still_queued: [] }`; the process stays alive and the
  next user message runs on it.
- Interrupted turn ends with `result` subtype `error_during_execution`, `is_error: true`,
  `terminal_reason` `aborted_streaming` (model streaming / before output) or `aborted_tools`
  (a host call held).
- Mid text: an assistant message with `aborted: true` holding the partial text, then a user text
  message `[Request interrupted by user]`. The next request sends the partial assistant text and
  merges the marker into the next user message.
- Held host call: a user `tool_result` with `is_error: true` for that call (synthetic "stopped while
  running, may have run" text), then `[Request interrupted by user for tool use]`. The handler's late
  return is ignored; nothing is emitted outside the turn.
- After a completed call: the completed call and its real result are kept; the cut text as above.
- Before any output: only the marker; the next request merges the interrupted prompt, the marker
  and the new prompt into one user message.
- Mid tool input: the incomplete tool_use is dropped; completed earlier blocks are kept.

## Design
- agent-core: `ManagedTurnInterruptedError(provider, partial?)` (added). Core treats it as a clean
  interruption only when the person's signal aborted and every host-side failure is an abort: it
  appends the partial reply as an assistant message with `state: 'interrupted'`, tells the session
  through `managedTurn.onInterrupted()`, and then ends the turn as the cancel it is.
- agent-session: in the cancelled turn's catch path, when the turn was cleanly interrupted, no
  execution is pending and the conversation was saved, commit the managed continuation with the
  host's own settled frames and actions.
- provider: on the host abort, interrupt the native turn instead of killing the process; accept only
  the probed interrupt shapes; submit no new frame to the host; wait (bounded, 10 s) for the result
  and for every outstanding receipt; then throw `ManagedTurnInterruptedError` and keep the
  connection. The next continuation accepts the host's frontier when its frames are a prefix of the
  ones this turn submitted (after the earlier ones) and its actions include every delivered one, and
  adopts it. Anything else kills the process, as today.

## Verification plan
Unit tests in core, session and provider; loopback qualification scenarios at Session level
(cancel mid text, cancel with a held host call, then continue on the same pid); real-token TUI
scenarios (cancel during generation, during an approval prompt, during a running tool; then recall).

## Outcome (same day)
Delivered locally (uncommitted, freeze). Loopback qualification 12/12 with two new cancel scenarios;
suites core 3451, session 1245, framework 4024, ui-terminal 1382, provider 83 (on workspace source).
Real token: cancel mid-reply (6 s and 15 s) and during an approved Bash run continue on the same
process, recall earlier context and the cancelled request, tools work after; the TUI shows
"Interrupting..." then "Interrupted by user." and the cut-off reply. Independent review: two SHOULD
(cancel surfaced as an error; thinking after the cancel killed the process) fixed, re-review 0.
