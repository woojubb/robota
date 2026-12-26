# Agent Executor Specification

## Purpose

`@robota-sdk/agent-executor` owns reusable runtime primitives for long-running agent runtime work:
background task lifecycle, queueing, cancellation, events, and state snapshots; a subagent job
facade over the generic background task layer; subagent runner ports and worktree
isolation decoration; and provider factory helpers that construct provider instances from
serializable config or profiles.

Its main entry is platform-neutral: it runs in a browser, a Web Worker, Node, Deno and Bun, and
reaches no Node built-in or global. What spawns processes, resolves a shell, or reports through
`process` is on the `./node` subpath, and a Node composition root registers it with the neutral
manager; the package has no host default.

It is a composable material layer: it provides stateful runtime services and ports that higher
packages assemble with providers, sessions, processes, transports, and UI. It does not itself
create sessions, tools, prompts, child processes (other than through its own shell/scheduled task
runners), Git worktrees, transports, or TUI state, and it does not read config files or project
context.

The background-task DATA contracts (statuses, states, events, errors, requests, results, log
pages) and the subagent job state family are owned elsewhere (`@robota-sdk/agent-interface/execution`);
this package owns the runtime SPI — the error class, runner/manager ports, and handles — and
imports those contracts rather than redefining them.

## Non-goals / Boundaries

- Does not create sessions, tools, prompts, child processes (except via its own managed shell/scheduled
  runners), Git worktrees, transports, or TUI state.
- Does not read config files or project context.
- Does not import `agent-framework`, `agent-session`, `agent-tools`, provider packages, or `agent-cli`.
- Provider factory helpers depend only on core provider definitions; they do not import
  provider-specific packages.
- Concrete I/O belongs in adapters owned by runtime shells or dedicated adapter packages — this
  package owns ports, not concrete Git/process implementations beyond its own shell and scheduled
  task runners.
- Layer position: below `agent-framework`, which consumes this package's services. `agent-executor`
  must never depend on `agent-framework`. `agent-session` does not depend on `agent-executor`.
  Dependency direction is strictly upward: `agent-core` ← `agent-executor` ← `agent-framework`.
- Does not own command authorization provenance, user-local preference semantics, memory
  inspection, or TUI disclosure policy.
- Does not resolve storage roots, validate repository boundaries, or persist baseline workflow
  state.
- Must not read or write user-local memory, project memory, or command-history preferences, and
  remembered values must not influence runtime command execution.
- Does not own command selection, command meaning, environment-summary presentation, action
  provenance, or correctness interpretation of process tasks.
- Does not own selected workspace entry state, filled/empty UI indicators, presentation grouping,
  archive visibility, or TUI detail rendering.

## Contract stability

Public API shapes are stable runtime lifecycle contracts. Higher-layer packages (`agent-framework`)
depend on them; breaking changes to the public surface require coordinating all consumers before
merging.

## Forked conversations pass through, they are not interpreted

A subagent spawn request carries an optional `resumeSessionId` — the persisted session record a
**fork** job restores before its first turn. This package never reads that record; only the id
passes through it, onto the queued task's state, so a surface can distinguish a fork's task from
an ordinary one and offer an "attach" control. Resolving the id into a conversation is the
runner's job. A fork is a **copy** of a conversation under its own record — the parent's record is
neither read nor written by the job — and following or continuing it never merges the conversations.

## Tool-invocation runner: adopts, does not start

Unlike the other runner kinds, the tool-invocation runner does not start work when `start()` is
called — it ADOPTS an already-running MCP tool call. A caller registers the in-flight call
(token, settlement, and abort) before the manager ever spawns the task; `start()` looks the
request's adoption token up, and a token not found is treated as a programmer error (spawning
without adopting first), not a restart path. This lets the manager's lifecycle, cancellation, and
event model cover work that began outside it, without a manager-provisioned concurrency slot.

## Non-destructive schedule lifecycle

Scheduled tasks support pause/resume/edit as distinct from the irreversible cancel: a paused
schedule holds no concurrency slot, does not fire, and keeps its identity across pause → resume;
edit re-arms the schedule in place under the same task id. This is a thin lifecycle extension over
the existing scheduled runner, not a new scheduler.

A one-shot schedule that has no next run after firing (and is neither paused nor cancelled)
completes through the ordinary running → completed transition instead of being left running
forever with no next fire time — only a recurring schedule re-arms to sleeping.

The scheduled runner can compute the next eligible fire on or after a boundary without arming a timer,
using the same timezone semantics as the running schedule, so a restored session can tell a skipped
early slot from a genuinely missed wake.

## Shell command resolution

Both concrete shell-backed runners resolve the executable and its matching argument list through a
single shared, pure resolver and pass that pair to `spawn` without replacing either half
afterward — this keeps the two runners' shell-selection behavior identical. An unknown, non-blank
explicit shell fails synchronously with a typed error before any spawn attempt; a blank request
shell is treated as absent. Scheduled agent-wake-only requests do not resolve or spawn a shell at
all.

## Error taxonomy

The package error class carries a category and a recoverability flag. Categories in use: a
validation category for invalid requests or state transitions, a queue/capacity category, a
permission-denial category, a watchdog timeout category
(idle, max runtime, output limit, repetition, or stale worker), a runner-start/cancel/log-operation
category, a non-recoverable crash category for process-crash projection, a provider-failure
category, and a shell/process-failure category. Adapters may map external failures into these
categories but must not expose vendor-specific error objects through public runtime state. Shell
request validation is the one exception to that mapping rule: an unsupported-shell error is owned
upstream and propagates unchanged before spawn so callers can identify and correct the invalid
executable.

## Event architecture

The manager emits lifecycle/progress events only after the authoritative state transition is
already committed, so an observer must never be able to unwind the emitter by throwing. Delivery
isolates each observer (an optional sink first, then subscribers in registration order); a
throwing observer does not stop delivery to the rest, and each failure is reported through a
caller-supplied hook (default: a `console.warn` line, the one sink every runtime has; a Node host
injects a process-warning reporter) rather than propagated. Event payloads are
cloned task snapshots or primitive progress data; consumers may project them into UI rows,
transport messages, or logs, but must not mutate manager state directly from a listener.

## Watchdog and shutdown contract

- A time limit means the same for an agent, a process and a scheduled task: zero is no limit, and a value
  no timer can hold is refused where it is taken (a host's default when the manager is made, a request's
  own limit before its task exists) instead of ending the work at once. The limits on a handed-over tool
  call are not checked: whoever made the call enforces its limit, and a spent budget does not refuse the task.
- An idle timeout means no new runner progress event has arrived within the configured window;
  text deltas, tool start/end events, and permission requests all refresh the activity clock.
- A max-runtime timeout is a separate wall-clock cap, defaulting to no cap so background
  agents are not bounded unless a caller opts in. An agent request's `timeoutMs` maps to the idle
  timeout when `idleTimeoutMs` is absent; a process task's timeout remains its own runner-owned wall-clock timeout.
- Agent requests may bound output size, text-delta count, and repetition to stop runaway streams.
- A watchdog failure records which kind fired (idle, max runtime, output limit, repetition, or
  stale worker), cancels the runner handle when possible, and fails the task with the timeout error
  category.
- Terminal task records, logs, and transcript paths remain in the registry until explicitly closed.

Shutdown is idempotent, rejects new spawns once started, cancels all queued/running tasks through
their handles, emits terminal events before resolving when possible, and never deletes terminal
records.

## Concurrency and slot accounting

The manager admits at most a configured number of actively-executing tasks (default 4); the rest
queue. A slot is held only while a task is doing work, never while it merely exists: a task
acquires a slot when it starts executing and releases it when it moves to a non-executing state —
terminal, or sleeping. Scheduled tasks in particular must release their slot while sleeping,
because a cron task spends nearly all its life sleeping between fires; holding a slot there would
permanently starve the concurrency budget. Slot accounting is idempotent and keyed by task id, so a
release for a task that already released is a no-op, and releasing a slot drains the queue.

Scheduled shell fires do not overlap, so a hung fire would otherwise starve every subsequent fire.
A configured per-fire timeout terminates an overlong fire and lets the schedule continue; that
watchdog is independent of the manager-level agent watchdogs above.

## Worktree runner contract

The worktree subagent runner delegates non-worktree requests unchanged. For a worktree-isolated
request it must: run the inner runner's preflight first, when it has one, so a job the inner runner
refuses leaves no worktree and fires no hook; prepare a worktree through an injected adapter; hand the inner runner the prepared
worktree path/branch on the job envelope rather than rewriting the request (the request's working
directory stays the parent checkout; a single execution-root helper is the sole reader of which
directory a job actually runs in); remove a clean worktree exactly once, whether the job completed,
failed, was refused at its start or was cancelled; preserve a worktree with work in it, whether the
job committed that work or not, instead of removing it, and surface enough metadata (path, branch,
status, next action) for a caller to act on it; and propagate adapter-provided
base-revision/parent-status metadata when available without discarding existing result metadata.

The job's process works in the worktree until it is gone, which can be after its answer: the hooks of
its session may still run there, and Windows removes no directory a process is in. So the result says
only what was decided when the job answered (`worktreeDecision`: `keep` or `remove`), the removal
follows the inner handle's `released`, and this handle's `released` says when it is over. The worktree
is looked at once more before it is removed.

`released` carries the worktree that is kept for the job, if there is one, and the task manager names
it on a task whose result did not, because the job failed or was cancelled, or because the worktree was
clean at its answer and is not known to be clean at that later look. The fields are the ones a result
would have filled, so whoever started the job can fetch the work. A worktree git cannot judge may hold
work, so it is kept and named like one that does, with the reason as its status; and a job that throws
at its start names the worktree it leaves in the same way. The manager says when that is done
(`whenReleased`), so a session that ends can still save the name with its record. The runner also logs
a kept worktree that no result of the job names, for a session whose host did not wait that long, and a
removal that fails: that worktree was clean, so only the log tells of it. None of this changes the job's
outcome.

The hook executors that run the worktree hooks are required options: running a hook needs a host, so
the composition root supplies them. The runner awaits none of those hooks and hands each to the owner
its options name, and from the job's answer on the removal too, so whoever ends the parent session can
wait for them.

The concrete Git worktree adapter itself lives outside this package, in the composition root that
performs Git operations; this package owns only the adapter port and the pure runner decorator, so
its "does not create Git worktrees" boundary is literally true (it still legitimately shells out for
its own managed-shell and scheduled-task runners, which is unrelated to worktree creation).

## Provider factory

Provider factory helpers resolve serializable provider config or profiles into live provider
instances, depending only on core provider definitions so they stay provider-package-agnostic. Both
the direct-key and the key-by-environment-variable-name resolution paths route through an injected
environment resolver rather than reading `process.env` directly, so tests can inject a fake resolver
instead of mutating the process environment; the platform-neutrality check bars the main entry,
where these helpers live, from reaching `process` at all. The resolver is a required argument with no default,
because the neutral package has no host environment of its own.

## Transparent workflow relationship

This package owns the mechanical background task lifecycle state machine and transition validation
for agent/process work; it does not own command authorization provenance, user-local preference
semantics, memory inspection, or TUI disclosure policy. A "waiting for permission" status and an
"archived" designation are both projections a higher layer may rename or add for display — archived
in particular is a visibility/retention projection over terminal records, not a state that restarts
execution, and the runtime's `close()` is the mechanical terminal-record dismissal operation
underneath it.

## Extension points

Consumers extend the runtime by implementing its ports: a task runner (executes one task kind and
returns a cancellable handle), a subagent runner (executes one subagent job and reports structured
progress), a worktree adapter (creates, inspects, and removes concrete worktrees), and an event
listener (receives lifecycle/progress events without mutating runtime state). Adapter packages own
concrete I/O and must not add global task registries outside the manager.

Runner handles may expose paths for append-only log/transcript streams; the manager projects those
into task state immediately after runner start and preserves matching metadata on completion.
Whether the transcript is sealed is projected with them and persisted in task state, so a task
restored in a later session still says that its path reaches no content and a reader must go through
the log read.

Task requests may carry opaque primitive metadata. The runtime clones it into task state and
preserves it across snapshots, but never interprets caller-specific keys — lifecycle transitions,
queueing, cancellation, and runner behavior must not depend on metadata contents. Higher layers may
use it for origin projection, grouping, or workspace read models.

## Package integration

- `agent-framework` imports this package and composes it with config/context/session assembly.
- `agent-cli` injects concrete adapters such as child-process runners and Git worktree adapters
  through SDK/runtime ports.
- Transport packages consume task events and controls but do not own task transitions.

## Dependencies

This package must not depend on SDK, sessions, tool, concrete-provider, concrete-transport, or CLI
packages. Its own production dependencies are limited to core hook/provider types, the contract SSOT
package for background-task/subagent state, the process-tree teardown helper from `@robota-sdk/agent-os/process`, used only by the
`./node` runners, and a cron-parsing library.
