# Scout brief: session-shutdown-and-worktree (tip of develop 1c73c5c99, 2026-12-26)

## 1. A session that an editor replaces with `session/load` is left without a word: `shutdownSessionBounded` ...

- still true: partly
- needs release: no
- size: medium

### Evidence
True for ACP: acp-mode.ts:201 calls `slot.replace(next, ...)` -> session-slot.ts:119 -> shutdownSessionBounded (24-52), whose `.catch(() => undefined)` (43) and plain timeout (44-46) report nothing. acp-mode.ts:53-54 documents that the framework's own limit applies there. True for the served runtime: the default at session-pool.ts:190-191, `shutdownQuietly` (session-pool.ts, swallows again) and runtime-host.ts:134. NOT true for the terminal: its switch does not use this function. App.tsx:179 calls `channel.stop()` -> agent-ui-terminal/src/tui-channel-lifecycle-coordinator.ts:139-159, a private method of the same name with its own 5000 (TuiInteractionChannel.ts:55), equally silent. So there are three implementations of the bound: framework, terminal package, agent-cli/src/modes/session-shutdown.ts:42-68. The neighbour reports with `writeErrorText` (terminal-output/for-person.js, stderr): '<surface>: left session <id> before its shutdown had finished, after 5 seconds. A hook or turn of it may still be running, and the end of that turn may not be saved.' `shutdownFailedSession` (74-86) also says a failed shutdown: '<surface>: session <id> did not shut down: <reason>'.

### Where
STEP 1, command line only: packages/agent-cli/src/modes/acp-mode.ts:52-56 (doc comment) and 201; modes/session-shutdown.ts:70-86; modes/serve-mode.ts:593-612 (`new SessionPool`). Tests: modes/__tests__/acp-mode.test.ts, session-shutdown.test.ts, serve-session-directory-wiring.test.ts.
STEP 2, SDK: packages/agent-framework/src/runtime/session-slot.ts:17-83 and 111-121, runtime-host.ts:43-60 and 118-136, session-pool.ts:79-80, 190-191 and shutdownQuietly, runtime/index.ts and src/index.ts:966 (exports); packages/agent-ui-terminal/src/tui-channel-lifecycle-coordinator.ts:89-100, 124-159, TuiInteractionChannel.ts:55, 150-157, App.tsx:179, render.tsx:417-440. Tests: runtime/__tests__/session-slot.test.ts, session-pool.test.ts, runtime-host.test.ts, interactive/__tests__/session-record-claim.test.ts:406, agent-ui-terminal/src/__tests__/tui-channel-lifecycle-coordinator.test.ts, TuiInteractionChannel.lifecycle.test.ts:576-608. Changesets for agent-framework and agent-ui-terminal.

### Change
STEP 1 needs no release. The pinned agent-framework 3.7.0 already has `SessionSlot.moveTo(next)` and `ISessionPoolOptions.shutdown?(session, message)` (checked at tag sdk-agent-framework-v3.7.0).
(a) ACP: replace line 201 with `const left = slot.current; slot.moveTo(next); await shutdownFailedSession(left, 'ACP session loaded', 'ACP', options.shutdownTimer); return { loaded: true };`. Listeners still move before the old session shuts down. The one difference is that `session_switched` is emitted before the old session is gone, and ACP ignores that event (agent-transport/src/acp/acp-session-events.ts:55). A failed shutdown must not turn a successful load into an error, so use the variant that says it rather than the one that rejects. Its name and comment ('because of a failure the caller goes on to report') no longer fit: rename it, for example `leaveSession`, for every caller that goes on whatever the shutdown did. Correct the shutdownTimer comment.
(b) Served pool: pass `shutdown: (session, message) => leaveSession(session, message, 'Serve')` to `new SessionPool`. This covers idle close, eviction, a build that failed to start and shutdownAll. The primary is covered too: host.shutdown leaves it silently, then `pool.shutdownAll` shuts it down again, gets the same promise from InteractiveSession.shutdown, and reports.
What STEP 1 leaves silent: a runtime started with --no-session-persistence, which has no pool (cli-core.ts:783-786), and the terminal.

STEP 2, one bound and one outcome. The framework should return an outcome, not write: agent-core's logger states that the library must not write to stdio by default. `shutdownSessionBounded(session, message, { startTimer? })` resolves to `{ outcome: 'finished' } | { outcome: 'left', afterMs } | { outcome: 'failed', error }`, always releases the claim, and is exported with its one limit. Give `startRuntimeHost` the pool's optional `shutdown`, use it for its own session and pass it to its pool. Delete `SessionSlot.replace`, `ISessionSlotOptions` and `shutdownTimeoutMs`: after step 1 no product calls them. The terminal coordinator calls the framework function (agent-ui-terminal already depends on agent-framework) and drops its own timer and constant.
After the pin move, agent-cli's session-shutdown.ts keeps only the wording and drops its race and its 5000, and serve-mode passes `shutdown` to the host.

Decision, returned outcome or diagnostics sink: recommend the outcome. Each caller has a different place to say it. ACP, MCP and serve use stderr. The terminal's switch shows a system entry in the NEW channel, as `notice` already does in App.tsx. The terminal's exit writes to stderr only after Ink has let go of the screen (after waitForRenderAndStop). A stderr sink called inside the function would draw over a live Ink screen. The pool has nobody awaiting it, so it keeps the injected `shutdown` function.

### Tests
STEP 1, acp-mode.test.ts: (1) load 'stored-1' while mock.shutdown is a held promise and the injected shutdownTimer hands its callback to the test. Call it: the load resolves `{ loaded: true }`, stderr has 'ACP: left session started-1 ...', releaseSessionClaim was called once, the slot is on stored-1. (`serving()` must accept the extra options.) (2) mock.shutdown rejects: the load still succeeds and stderr has 'ACP: session started-1 did not shut down: ...'. The existing 'shuts each down once' case must stay green. Serve: take the options given to the pool, or evict a pooled session whose shutdown is held, with an injected timer. runServeMode has no shutdownTimer option today, so pass `sessionShutdownTimer` (cli-core.ts:1342 does so for the other modes) through as the seam.
STEP 2: outcome cases with a held shutdown and a held timer, replacing the real 10 ms at session-slot.test.ts:104-113 and the real 20 ms at session-record-claim.test.ts:406. Pool and host cases follow the injected `shutdown`. The coordinator case follows the outcome it reports. The replace cases go, or move to moveTo.

### Risk
needsRelease 'no' is for STEP 1, which closes the ACP and served-pool halves. STEP 2 is 'sdk-source', and the command line's adoption of the shared bound is 'pin-move'; do not put them in one pull request.
Step 1 alone leaves two copies of five seconds until step 2.
Serve: a line on the stderr of a supervised runtime goes to its launcher; EPIPE is already ignored there (serve-mode.ts:560-564). I did not check whether any launcher treats stderr after readiness as an error.
Windows: writing to a blocked stderr pipe can itself block, the same class as the neighbouring open lines. No Bun-specific risk seen; not measured.

## 2. A worktree left because git could not be asked, or because its job threw at its start, is still only in the log and not on the task; and a session shut down while an isolated job with changes still runs may save its record before the worktree is named ...

- still true: yes
- needs release: sdk-source
- size: medium

### Evidence
Ordinary path done: worktree-subagent-runner.ts:116 (`released` carries the kept worktree), background-task-manager-state.ts:205-218, background-task-manager.ts:821-825.
(a) Git cannot be asked: removeUnlessChanged:150-170 catches a throwing `isClean` in the same catch as a failed `remove`, logs 'worktree could not be removed' and returns undefined. The adapter's isClean throws on any git failure (git-worktree-isolation-adapter.ts:84-91, 119-140).
(b) Start threw: lines 88-94 drop the return value of removeUnlessChanged and rethrow. The manager's catch (state.ts:259-261) has no handle, so it cannot name anything.
(c) Record: interactive-session.ts:2173-2182 awaits the manager's shutdown, disposes the tracker, saves the record, and only then awaits `session.shutdown()`, which is what waits for `released` (tracked through trackBackgroundHook, runner:119; settled at agent-session/src/session.ts:1091). Nothing saves after that. manager.shutdown (658-668) waits for `cancel`, not for `released` or the naming.
SPEC: packages/agent-executor/docs/SPEC.md:174-178, 'The runner logs a kept worktree that no result of the job names, for a session that ends before anyone reads the task, and a removal that fails.' This implies the limit; it does not spell out (a) or (b).

### Where
packages/agent-executor/src/subagents/worktree-subagent-runner.ts:87-116, 139-173, 226-253; background-tasks/background-task-manager-state.ts:201-262; background-tasks/background-task-manager.ts:771-825 and beside shutdown at 658; background-tasks/types.ts (IBackgroundTaskManager, near 244); docs/SPEC.md:173-178. packages/agent-framework/src/interactive/interactive-session.ts:2155-2200. Tests: agent-executor/src/subagents/__tests__/kept-worktree-on-the-task.test.ts and worktree-subagent-runner.test.ts; agent-framework/src/interactive/__tests__/interactive-session-task-event-persistence.test.ts or a new file using the worktree fixture of assembly/__tests__/hooks-have-one-owner.test.ts. Changesets: amend the pending `a-kept-worktree-is-on-the-task.md` (agent-executor, minor) and add an agent-framework patch.

### Change
(a) One helper decides 'kept or removable', used both at the answer (105-107) and at the release (151): try `isClean`; false gives describeKeptWorktree; a throw gives a kept worktree too, with worktreeStatus saying git could not be asked and why, for example '(not known: git could not be asked: <message>)'. Only `remove` stays in the catch that logs 'could not be removed'. A clean worktree whose removal failed holds no work, so it stays log-only, as the existing 'resource busy' case expects. The helper must also cover the answer: today a throw at line 105 rejects `result`, so a job that finished is reported failed and its output is lost.
Decision at the answer when git cannot be asked: keep and name at once, or answer 'remove' and look again at release. Recommend keep. `worktreeDecision` is final in the result, and the cost of keeping is one named, possibly clean, worktree.

(b) When removeUnlessChanged returns a kept worktree in the start's catch, return a handle that has already failed instead of throwing: `result` rejects with the start error (mark it handled), `released: Promise.resolve(kept)`, `cancel` resolves, `send` rejects. The existing chain then fails the task and names the worktree. Precedent: `refusedAfterSpawn` in child-process-subagent-runner.ts:544-565 does this for the same reason. When nothing is kept, rethrow as now, which keeps the test at 208. The alternative, an error carrying the worktree that the manager unpacks, adds a second channel beside `released`; not recommended.

(c) Keep the first save where it is and save once more after the release.
1. `followKeptWorktree` returns its promise, the manager keeps those in a set, and a new `whenReleased()` resolves when every started task's handle is released AND its worktree is named. `session.shutdown()` alone is not enough: the tracked promise and the naming are separate continuations of `released`, so their order rests on microtask counting.
2. In InteractiveSession.shutdown, after `await session?.shutdown(...)` and before `recordClaim?.end()`: `await manager?.whenReleased()`, then, unless the admission was discarded, a second non-strict persistCurrentSession when a task gained a worktree since the first save. `bgTracker.getState()` reads the live manager list, so it works after dispose.
Rejected alternative: make manager.shutdown wait for `released` before the first save. If the host's five seconds end first, `releaseSessionClaim` fences every later save, so the end of the turn would be lost to gain a path.

SPEC: rewrite the sentence at 176-178 to say that a worktree git cannot judge is kept and named, that a job which threw at its start names it too, and that the log line is for a session its host stopped waiting for.

### Tests
kept-worktree-on-the-task.test.ts: (1) isClean throws, job answered: the task is completed with its output and names the worktree (fails today: the task is failed). (2) isClean throws, job failed or cancelled: named after release; follows `job.updated`, which the fixture already resolves on the event. (3) The inner runner throws at start with changes present: the task is failed with the start error and names the worktree. (4) The inner runner throws at start and the worktree is clean: no worktree field, removed once.
worktree-subagent-runner.test.ts: the start case at 208 stays; add the kept variant (result rejects, released carries it, send refuses).
Manager: `whenReleased` is pending while a held `released` is pending, and the naming event has been delivered when it resolves.
Framework: a session with a store and a worktree runner whose inner `released` the test holds. Start shutdown; the store's first save (seen through a recording store) has no worktreePath; release; await shutdown; the last saved record names it. Control: releaseSessionClaim before the release gives no further save.

### Risk
The command line pins agent-executor 3.2.5, which has no `released` on the worktree runner at all (0 occurrences at tag sdk-agent-executor-v3.2.5), so everything here, the ordinary path included, reaches users only with the next release and pin move. No command-line source change is needed for it.
(a) If a job removed its own worktree directory, git fails and the task will now name a path that is gone; the status text must carry git's reason.
(b) `spawn` returns a running state that fails a moment later instead of one already failed; a caller that waits sees the same rejection.
(c) `whenReleased` is a new required member of IBackgroundTaskManager, so test fakes of that port need it. It adds no wait beyond what session.shutdown already has, since it follows the same `released`. Windows: a stop can use the 2 s grace twice (DEFAULT_KILL_GRACE_MS = 2000, cancelChildProcess) plus the removal, so the second save can miss the host's five seconds; then the log line is the only sign. That timing is not measured. From reading, `agent.destroy()` is not handed the conversation history, so a save after it should still see the messages; confirm this in the framework case. Nothing Bun-specific seen.

## Overlaps
My two lines share no source file. They meet in behaviour: the framework's bound ends with `releaseSessionClaim`, which fences the second save that line 2 adds, so line 2(c) must be written to lose only the worktree's name when a host gives up.

Neighbouring lines of the issue on the same files as line 1:
- Line 62 (a shutdown that fails replaces the carrier's reason) touches mcp-serve-mode.ts, acp-mode.ts and session-shutdown.ts.
- Lines 14 and 61 (the unbounded flush, and the blocking pipe on Windows) concern the exit of the same two modes.
Do step 1 of line 1 and line 62 in one pull request or directly after each other; both need the 'say it and go on' variant of shutdownSession.

Line 2 shares worktree-subagent-runner.ts and the pending changeset `a-kept-worktree-is-on-the-task.md` with any other open executor line.

## Order
1. Line 1 step 1 (agent-cli only: acp-mode, session-shutdown rename, serve pool), together with or just before line 62. Takes effect at once.
2. Line 2(a) and (b) in agent-executor, one small pull request. It also repairs the lost answer.
3. Line 2(c): `whenReleased` in agent-executor and the second save in agent-framework.
4. Line 1 step 2: outcome-returning bound in agent-framework, delete SessionSlot.replace, host `shutdown` option, terminal coordinator on the shared function.
5. After the release and pin move: agent-cli drops its own race and constant and passes `shutdown` to startRuntimeHost.
Items 2 to 4 should be in the same SDK release.

## Found beside the lines
All found by reading; nothing was run.

1. A finished isolated job is reported FAILED, and its output is lost, when git cannot be asked at its answer: worktree-subagent-runner.ts:104-109 calls `isClean` unguarded inside `handle.result.then`, and the git adapter throws on any git error. This contradicts SPEC.md:178, 'None of this changes the job's outcome'. No existing test has an adapter whose isClean throws. Fixed by line 2(a).

2. The served runtime can wait for its primary session twice. serve-mode.ts builds its own pool and starts the host without `pool`, so the settle path runs `host.shutdown` (up to 5 s for the primary) and then `pool.shutdownAll`, which bounds the same primary for another 5 s: up to about 10 s. A single `shutdown` option on the host, or letting the pool alone shut down the primary, would end that.

3. The issue's text is wrong about the terminal: its session switch does not go through the framework function. It has a third copy of the bound, with its own constant, in agent-ui-terminal.

4. Two framework tests of the bound wait on real short timers (session-slot.test.ts:106, 10 ms; session-record-claim.test.ts:406, 20 ms). The shutdown they wait on never ends by itself, so they are not flaky, but the function has no clock seam; step 2 adds one.
