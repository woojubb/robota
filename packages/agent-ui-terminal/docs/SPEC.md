# agent-ui-terminal Specification

## Purpose

Terminal UI presentation for the Robota SDK — the React + Ink interactive renderer. It stays apart
from the transport packages. Hosts can use the noninteractive entry without loading the renderer.
Both entries share one record of user-initiated reads so the host can validate a request without
gaining the ability to issue one.

## Transport admission

None — the peer is this process's own terminal. There is no remote party and nothing to
authenticate; the OS user who started the process is the boundary.

## Boundaries

- Owns the Ink/React rendering pipeline, the TUI interaction channel, the default TUI CLI adapter,
  and a presentation-only supervised-session view of host-verified, content-free observations. That
  view does not construct a session or infer ownership from matching IDs; requested control,
  attaching and linked-PR opening are delegated to the host's owner-verifying path, bound to the
  process start the row showed, offered only for a row that proved it, and never decided by a
  displayed or stale row alone. The full TUI attached to a host's session is a thin client of a
  session reached over the carrier-neutral session protocol: it shows what the protocol carries, one
  question at a time, sends only what the user types or answers, and leaving only detaches — nothing
  it sends ends the host's session, and a question left open stays open for the other clients.
  Attached to observe, it sends only what an observer may send and refuses everything else with a
  notice, so the host never has to refuse it.
- Depends on the interaction contracts of `@robota-sdk/agent-interface`, the framework's
  interactive-session runtime and the carrier-neutral session wire messages of
  `@robota-sdk/agent-transport/client`; imports no carrier subpath of `@robota-sdk/agent-transport`
  (`ws`, `http`, `mcp`, `acp`, `webrtc`, `link`), and `agent-transport` does not depend on this
  package.
- Exports no generic transport-adapter type. A channel that ignores the session handed to it and
  constructs a different one through the renderer would not be an honest implementation of that
  port — `renderApp` and the interaction channel are the only supported session-owning surfaces.
- Owns its own PTY test support internally; it is not a published test-support surface for other
  packages.

## Contract

### Session-owning channel, not a generic interaction channel

The TUI's interaction channel does not implement the generic in-process interaction-channel port —
it owns the real interactive session and subscribes to the session's full event map directly,
because the generic channel's narrower event stream cannot carry the full state a terminal UI
needs. The generic channel port remains for other in-process consumers.

Render options and channel-construction options preserve the composition root's authority and
current scheduling intent through to the session without making their own admission decisions — the
terminal never decides on its own whether a persisted loop may re-arm, whether project discovery
is enabled from a bare `cwd`, or which commands an org policy blocks. Session-capability
projections declare every field's forwarding, rename, or presentation-only disposition explicitly;
a missing mapping is rejected rather than silently dropped. The same host-supplied-only principle
covers user settings sources, the keybindings file and schema, baseline permission patterns, plugin
directories, product identity, projected command-tool prefix, screen-reader pacing overrides, and
terminal capability overrides:
the terminal renders whatever the host passes and never selects a product path, executable name,
settings file, or product-named environment variable itself. Without a supplied display name the
renderer falls back to a neutral `Assistant` label (screen-reader role
labels stay provider- and
product-neutral regardless), and terminal-title composition always sanitizes both the host-selected
name and the session name before emitting the OSC sequence. The permission prompt ignores its keys
for a short pause after it appears, so a keystroke meant for the composer cannot grant a permission,
and it labels project-wide approval unavailable, rather than resolving the disabled choice as
granted, when the session cannot persist it.

When a self-paced loop is waiting, Esc asks the session to stop it, and the session decides which
loop that is, so a terminal attached to a host follows the same rule: when several are waiting none
is stopped and the explicit stop command is named instead. Esc retains its existing overlay and
active-turn behavior.

The terminal never names a session itself: it asks the session it builds to name itself, so a
session is named once whichever client drives it, and a name reaches the screen as the session's
rename.

### Channel lifecycle and teardown

The interaction channel owns the interactive session and its render state, and its teardown
contract is authoritative for how the TUI releases resources on session switch and process exit:

- Start and stop are each idempotent and share one in-flight attempt across concurrent callers. A
  failed start unwinds its own listeners and any partially-started transports before becoming
  retryable; a rollback failure permanently closes that start path rather than risk duplicating
  live transport resources.
- A host's asynchronous source binding finishes before transport startup. Failure follows the
  ordinary start rollback path; the renderer never treats an unbound source as ready.
- Stop unwires every session listener it registered, drains pending permission and user-action
  queues, ignores a session initialization that settles later, disposes UI state, stops transports,
  and — unless the channel already shut down gracefully, or only attached to a host's session —
  shuts the underlying session down within the framework's one bound, so a discarded or
  switched-away channel releases its background tasks, subagent processes, and timers. A session
  whose shutdown outlasts that bound or fails is left and the person is told, in the transcript a
  switch opens or on stderr after the last frame, because the end of its turn may not be saved. A
  channel that leaves a listener bound after stop is a defect.
- Graceful shutdown (first interrupt, explicit exit, signal) and an explicit stop share one
  completion path so neither reports success while the other is still pending, and a wedged
  subsystem can never block process exit because session shutdown is time-bounded.
- On session switch, nothing of the old session reaches what shows the new one: a channel that owns
  its session is fully stopped before the new one becomes active, and on stop failure stays selected
  with input disabled until a retry succeeds, rather than silently creating a second live channel. A
  running fork is followed without stopping its parent; every local switch that would stop live
  background jobs (the resume picker, `/resume`, continuing an ended fork) first says how many and
  leaves the person on their session, jobs running, if they decline. Earlier sealed output remains
  subject to the user's read gate. A session another writer holds is refused in the store's words
  before the old one stops, so the person stays on it; a writer that took the id since sends them
  back to the session they were on, never to a retry of the refused id. A channel attached to a host
  asks the host to switch, which keeps the jobs running and so needs no such question, and, when the
  host does, drops the old session's questions unanswered, re-reads everything it shows and prints
  the new transcript from its start.
- The permission queue and the user-action queue are both drained on abort, cancel, and shutdown:
  every queued or in-flight action resolves (as cancelled or denied) rather than dangling — an
  unresolved permission promise would hang the tool that is waiting on it, and a queue drain that
  forgot to run would grant a permission no one answered.
- A stall hint for "no provider activity" is suppressed while any tool is actively running, since a
  running tool is legitimate activity rather than a stalled connection.
- Local peer activity is observable only after a channel has started and before teardown begins.
  A failed stop or startup rollback must not keep the old channel's activity current.

### The renderer executes no command semantics

The TUI applies no session command's side effects itself. The session layer applies every such
command's host action (language change, settings reset, exit/restart, rename, statusline patch,
remote control) before the command result ever reaches the renderer. The one exception is a
terminal attached to a host: the commands that belong to the terminal the user sits at (shell,
editor, theme, keybindings) run in that terminal's own process, on its own terminal and working
directory, and never reach the host; the terminal writes the appearance patch they ask for and
refuses any other host action by name. Otherwise the renderer only reflects outcomes it is
told about through broadcast session events (e.g. a rename or a history-clear applies only when the
corresponding event arrives, never as a direct reaction to a command result), and the CLI adapter
surface is read-only toward settings.

### Terminal text sanitization boundary

Exactly one module in this package is allowed to send a string to the terminal without passing it
through the terminal-text sanitizer — every other render path is required to go through the
sanitizing text component. This exists because per-call-site sanitizing could not be kept honest in
practice. The single exception is for markdown output this package's own renderer already
sanitized before applying terminal styling to it — routing it through the sanitizer a second time
would strip that styling.

### Theme and motion

One resolved theme decides every color this package emits; components never hard-code a color, and
a mechanical floor rejects any literal color value or built-in theme import outside the theme
module. A user- or plugin-supplied theme file is applied as a whole document or refused as a whole
document — the first invalid or unknown path refuses the entire file with a diagnostic, because a
partially-applied theme is a state where a reader cannot tell which colors are theirs and which the
base's. A refused theme file is still shown as an unselectable, explained entry rather than
silently vanishing, and one bad theme file never takes its neighbors down with it. Built-in themes
include an accessible (daltonized) pair, checked by simulation to keep every color distinction that
carries meaning (success/error, diff added/removed) perceptually separated under common color-vision
deficiencies. A single terminal-capability gate (no-color / non-interactive) always wins over the
active theme and disables color and motion together; components add no per-call-site degradation of
their own. A theme change repaints only the live region (input, status bar, streaming text,
overlays); already-committed transcript output keeps the theme it was drawn under, because
committed output is handed to the terminal's own scrollback and this package never rewrites it.

### Screen reader mode

An explicit, opt-in plain-text mode. With it off, output is identical to the default
rendering. Enablement policy is owned by the CLI shell; this package only
receives the resolved on/off decision and never turns the mode on by detection alone. When on, the
package trades layout-heavy chrome (boxes, colored motion, arrow-key menus, box-drawn tables) for
line-oriented output (numbered menus, one label-per-line prompts, one-shot text instead of animated
motion), adds a completion/attention bell and terminal-jump markers, and derives every transcript
role label from the message role rather than any vendor name, so the transcript reads identically
across providers. A pre-write pacing delay coalesces rapid terminal writes into one visible frame at
a time so a screen reader's own polling does not read a mid-repaint frame; it never drops a frame,
only delays it, and at most one write is ever held back at once.

### Attention tracking and away-recap

The TUI tracks whether the operator is present using terminal focus reporting when the terminal
supports it, falling back to keystroke idleness when it does not, and always records which source is
deciding so a degraded signal is never silently mistaken for the primary one. On return from being
away, it summarizes what happened during the interval from events the channel already received —
turns completed, prompts needing input, errors, and background task completions — as one bounded
notice line. No summary is generated by asking the session or a provider, and a recap does not
survive a restart.

### Keys and the frame on screen

In the session app this package renders, a key typed at a frame is never taken by the key listeners
of an earlier frame; the supervised-session view renders its own tree and keeps Ink's timing. Ink
hands each key to the listeners attached when it reads it, and changes a surface's listeners only in
a pass after the commit that shows or removes it, so a key read in between would go to a surface
that has left, or to no one. The composer's stdin proxy keeps such keys until the listeners have
caught up with that commit, and hands them over in order as separate reads. Keys typed before the
first channel start has settled, whether it succeeded or failed, retain enough of their original
pauses for a submitted prompt and a standalone Esc to stay separate from later typing. Nothing
else holds keys, so a composer hidden during a turn or a session switch never queues typing; the
composer remains available while an interrupt settles, and Ctrl+C is never held back, so a start
that never settles can still be interrupted.

### Prompt history search

An in-composer reverse search over previously-submitted prompts, scoped to the current session,
project, or everything, is read-only against the append-only prompt history file the interactive
session writes; this package only reads it and is inert when no history source is injected. Loading
proceeds newest-first in blocks so the first results are visible before the whole file is read;
within a scope, an older entry identical to a newer one is dropped so only the most recent
occurrence remains. Exactly one load runs per open, and inserting, executing, or cancelling the
search all abort it rather than let it run to completion unobserved. Sealed prompts the load could
not open are counted as it goes and named with the search, so they never read as a shorter
history; it says to unlock only when the keys are locked, not when this process has none, and names
`/unlock` where this terminal has it, as the resume picker's locked notice does. The
composer's draft is never mutated while the overlay is open, so cancelling restores it
byte-identically.

### Reads that need the keys

A read the person starts from this terminal on a record sealed while the keys are locked asks the
host's key custody port to unlock for it, with a request this package's action modules mint from the
person's key press. Two checks keep that request theirs: `deps:check` refuses an import of the mint,
or of its record of what it made, from any other module, and the port's holder accepts only a request
that record holds, so one built any other way — a cast of the same shape included — asks nothing. The
prompt is asked only for an action the framework would honour, and without a
port (secure mode off) nothing is asked and nothing reads differently. While the terminal is handed
over to another program, the composer's stdin proxy forwards nothing: what is typed then belongs to
whoever has the terminal, including a passphrase the console prompt reads through the same stream.

### IME cursor positioning

During focused text entry, the real terminal cursor is positioned at the composition point (rather
than only drawing a fake cursor glyph) so the OS input-method window appears at the right place.
It is on for an interactive terminal and off otherwise, and the host can force it either way.
macOS Terminal.app is the one terminal where it is off unless the host opts in: its input method
crashed there before, and it stays off until the fix is confirmed on real hardware.

## Extension points

New TUI components and flows live under this package's source tree. A CLI adapter seam lets a host
inject command/provider UX into the renderer without the renderer knowing CLI specifics.

## Error handling

Provider and runtime errors surface through the interactive-session event stream. A failure in this
package's own event projection is reported through a delivery-error callback; it never mutates
canonical turn-error state and never reverses an already-committed session operation. This package
defines no new error classes.
