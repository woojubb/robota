# Scout brief: handshake-and-owner-links (tip of develop 1c73c5c99, 2026-12-26)

## 1. 1. serve-mode.ts gives RuntimeCustody its handshakeTimeoutMs from a value the host owns

- still true: yes
- needs release: no
- size: small

### Evidence
packages/agent-cli/src/modes/serve-mode.ts:846-855 builds RuntimeCustody without handshakeTimeoutMs. RuntimeCustody already takes it (packages/agent-local-host/src/runtime-custody.ts:63, :116-121). The installed published agent-transport 4.2.0 has it on the serving side (dist/link/index.d.ts:126), so nothing waits. One clause of the line is not fully right: 'helps a test only together with the opening side'. packages/agent-cli/src/startup/__tests__/secure-runtime-process.test.ts already opens its links with openSpawnerLink(..., NO_TIMEOUT), so there only the runtime's ten seconds remain and this change alone removes them.

### Where
Product (agent-cli only): src/product/runtime-context.ts:73-88 (ICliHostLimits, hostLimitsOf); src/startup/cli-options-types.ts:~45 (IStartCliOptions); src/startup/product-bootstrap.ts:45-55 (limitsStand); src/modes/serve-mode.ts:846-855. Test entries: src/testing/secure-runtime-entry.ts:8. Tests: src/modes/__tests__/serve-secure-runtime.test.ts (beside the 47_000 broker case, ~:243), src/__tests__/subagent-ready-limit-of-the-host.test.ts or broker-limit-of-the-host.test.ts (context cases). A new .changeset, '@robota-sdk/agent-cli': minor.

### Change
Add `ownerLinkTimeoutMs?: number` to ICliHostLimits and IStartCliOptions, carry it in hostLimitsOf, and in serve-mode spread `...(opts.productRuntime.ownerLinkTimeoutMs === undefined ? {} : { handshakeTimeoutMs: opts.productRuntime.ownerLinkTimeoutMs })` into RuntimeCustody. Doc: how long a client of a secure runtime's control socket may take to complete the link handshake; ten seconds without it; host-owned, never from settings or arguments. secure-runtime-entry.ts gives 2**31-1.
TRAP: product-bootstrap.ts limitsStand compares the two existing limits by name. A third limit given alone would be silently dropped, because the unchanged runtime is returned. Compare all keys of hostLimitsOf generically rather than add a third line.
Decision at the edge: 0 goes straight to setTimeout in serveRuntimeLink and destroys the link at once, and above 2^31-1 or Infinity becomes 1 ms. brokerTimeoutMs says 0 = no limit and subagentReadyTimeoutMs says 0 = thirty seconds. Options: (a) say in the comment 'a whole number of ms from 1 to 2^31-1'; (b) map 0 to a meaning. Recommend (a): the open line about limits handed straight to a timer already asks for one treatment of all of them, and a runtime with no limit on unauthenticated clients is not something to offer casually.

### Tests
1) serve-secure-runtime.test.ts: also mock RuntimeCustody in the existing agent-local-host mock to record its options (keeping admission a function), or subclass the original. Expect handshakeTimeoutMs = 47_000 when the host gives it and the property absent otherwise. Follows the existing `acknowledged` promise. 2) Context: resolveCliRuntimeContext({productRuntime, ownerLinkTimeoutMs}) with only that limit changed keeps it, and deriveCliRuntimeContext keeps it. This fails today by the limitsStand trap. No clock is needed; the timer itself is covered in agent-transport runtime-link.test.ts:679.

### Risk
Low. Platform-neutral wiring; secure runtimes refuse to start on Windows. apps/agent-app/e2e/secure-production-smoke.mjs uses secure-runtime-entry.ts and simply gets the longer limit. The handshake timer is unref'ed, so a long value does not keep a runtime alive, but it lets a silent client hold a connection that long: test entry only.

## 2. 2. openRegisteredOwnerLink and openRegisteredSpawnerLink let the caller's deadline end the handshake too

- still true: yes
- needs release: pin-move
- size: small

### Evidence
packages/agent-local-host/src/owner-link-client.ts:24-29 and :67-72 pass deadline only to openRegisteredControlStream; the comment at :15-19 says the handshake keeps its own limit. Published 4.2.0 ISelectedCarrier has no timeoutMs (installed dist/link/index.d.ts:253-259); workspace source has it (packages/agent-transport/src/link/selected-link.ts:13-14, :39-42), pending in .changeset/link-limits-a-caller-can-set.md.
PREMISE CORRECTION: agent-local-host is `private: true` (package.json:100), never published, and agent-cli, apps/agent-app and apps/personal-agent take it as workspace:^. Only its own agent-transport dependency is pinned (npm:...@4.2.0, package.json:87). So this is a product change that takes effect at once, blocked solely by that pin.

### Where
packages/agent-local-host/src/owner-link-client.ts:12-29, :67-72; comments in native-secure-owner.ts:67-70. Tests: packages/agent-local-host/src/__tests__/prepared-owner-link.test.ts. Pin: packages/agent-local-host/package.json:87, together with agent-cli:172, agent-gui-web:34, apps/agent-app:36 and the lockfile. Callers need no change: certified-runtime-launch.ts:53,63, prove-workspace-daemon.ts:26, native-secure-owner.ts:170, and agent-cli secure-owner-control.ts:42 and secure-attach-client.ts:32 already pass deadline.

### Change
One private helper used by both functions. Without a deadline: exactly today's call, ten seconds stay. With one: `signal: signal ? AbortSignal.any([signal, deadline]) : deadline`, `timeoutMs: 2**31-1`, and openStream unchanged with {deadline}. timeoutMs lifts the ten seconds, the signal ends the opening; openSelected already destroys the stream and closes a link that arrives late.
Decision, what the deadline says: openSelected reports any abort as 'The owner link was cancelled.' Either leave that, or tell time from cancellation. Recommend the second: on failure, if deadline.aborted and not signal?.aborted, throw SupervisedControlTimeoutError (already this package's 'a peer that is there did not do its part in time', and what the pipe wait throws at the same deadline), otherwise rethrow. proveWorkspaceDaemon passes one signal as both, so it stays 'cancelled' there, and workspace-daemon-proof.ts replaces it by its own 'timed out'. Do not use withinDeadline around the opening: it would leave a late link open.
Do not work around the pin now by calling openOwnerLink directly. 4.2.0's openOwnerLink does take timeoutMs, but that would be a second copy of openSelected. Share the LONGEST_TIMER_MS constant of runtime-process-launch.ts:25 instead of a second literal.
SDK half: already merged; nothing further to write in SDK source.

### Tests
prepared-owner-link.test.ts, for owner and spawner. a) With a deadline: the mocked transport receives timeoutMs = longest and a signal that aborts when the deadline does. b) Without: the call has no timeoutMs and only the caller's signal. c) With the REAL openSelected* and a PassThrough whose write reports the opening (the pattern of agent-transport selected-owner-link.test.ts:75-97) and faked setTimeout: advance an hour, still pending; deadline.abort() rejects with SupervisedControlTimeoutError and the stream is destroyed. d) Aborting the caller's signal while a deadline is given still reads cancelled. e) A refusal by the runtime under a live deadline keeps its own error. All follow the held stream, the abort and a fake clock. c) needs either an unmocked file or importActual.

### Risk
The runtime's side still ends the handshake after ten seconds unless line 1 gives a limit, so in production a longer deadline alone changes little; a shorter one now ends the opening early, which is the intent. AbortSignal.any is already used in agent-cli, agent-core and agent-mcp. On Windows secure conversations do not run, but the combined signal reaches openFreePipe, which would throw AbortError before its own timeout error; openSelected's race has already rejected and the helper gives the same timeout type. Listener growth on one long-lived deadline over many openings is unmeasured.

## 3. 3. The nine test files that state the ten seconds give their own limit and lose the note; the comments that say an opening keeps its own limit go too

- still true: yes
- needs release: pin-move
- size: small

### Evidence
All nine notes are present: desktop-secure-owner.test.ts:73-76; certified-runtime-launch:27-30; forwarded-daemon-process:182-185; owner-link-client:25-28; secure-attach-client:25-28; secure-attach-terminal:121-125; secure-background-start:42-45; secure-daemon-status-adversary:38-41; secure-runtime-launch:77-80, with a second short note at :155. The six comments are present: owner-link-client.ts:17; native-secure-owner.ts:69 and, in agent-cli/src/session-inventory, daemon-command.ts:57, daemon-attach-command.ts:64, session-attach-command.ts:124, session-view-command.ts:81. THE LIST MISSES: secure-attach-client.ts:23-24 ('Opening the link keeps the limit of the link itself'), secure-owner-control.ts:20 (names only the registration and the answer) and helpers/start-deadline.ts:10 ('opens its link itself: those take a number').

### Where
The files above. Openings that give no deadline today and need one: certified-runtime-launch.test.ts:82 and :86 (:86 passes only signal); forwarded-daemon-process.test.ts:186; owner-link-client.test.ts:46-71 and :99 (check each opening that reaches the runtime); secure-attach-client.test.ts:49, :61, :87, :153; secure-runtime-launch.test.ts:81, :156. The other four files (desktop-secure-owner, secure-attach-terminal, secure-background-start, secure-daemon-status-adversary) open only through launches, attaches and commands: check that every call has its deadline, then delete the note.

### Change
Pass `deadline: signal` (vitest's test signal) or noStartDeadline() at each direct opening and delete the notes. Rewrite the option comments to one sentence without the exception, e.g. 'Ends the waits for a runtime, the opening of its link included, in place of each step's default.' The runtime side takes its limit from secure-runtime-entry.ts (line 1). owner-link-client.test.ts builds its own RuntimeCustody and already gives handshakeTimeoutMs at :39; check any second custody in that file.

### Tests
These are the tests; no new case. The proof that they no longer depend on ten seconds is line 2's fake-clock case plus line 1's wiring case.

### Risk
Must land in the same pull request as line 2 or after it: a deadline passed before that has no effect on the handshake and the note would be untrue. Nearly all these cases are skipped on Windows, so macOS and Linux decide. The test signal aborts at the test's limit, so cleanup calls must keep cleanup: true.

## 4. 4. answerHandedOverSpawnerPair passes onFailure to answerSpawnerPair, and answerSpawnerPairOrExit writes the reason there synchronously

- still true: yes
- needs release: pin-move
- size: small

### Evidence
packages/agent-local-host/src/supervised-spawner-pair.ts:13-17 calls answerSpawnerPair(identity) alone. secure-runtime-startup.ts:73-85 writes with process.stderr.write in the catch, after the descriptor has closed, then process.exit(1). Published 4.2.0 is `answerSpawnerPair(identity, fd?: number, io?)` (installed dist/link/index.d.ts:234), with no onFailure; the options object is in workspace source only (agent-transport/src/link/spawner-pair.ts:115-175), pending in link-limits-a-caller-can-set.md. The options object does not type-check against 4.2.0 and would be taken as the descriptor number, so it cannot be written before the pin moves.

### Where
packages/agent-local-host/src/supervised-spawner-pair.ts:13-17; secure-runtime-startup.ts:73-85. Tests: packages/agent-local-host/src/__tests__/secure-runtime-spawn-guard.test.ts (mocks answerHandedOverSpawnerPair and stderr.write). packages/agent-cli/src/testing/spawner-stderr-child.ts:3 calls it without arguments and stays valid if the parameter is optional.

### Change
answerHandedOverSpawnerPair(onFailure?: (error: unknown) => void) passes `{ onFailure }`. In answerSpawnerPairOrExit define one `say(error)` that writes the same message line with fs.writeSync(2, ...), swallows a write that fails and runs at most once. Pass it as onFailure and call it in the catch too, because an error before the exchange (createRuntimeIdentity) never reaches onFailure. Then process.exit(1) as now. It must start no process; the holdChildSpawns hold still covers it. SDK half: already merged; nothing further to write in SDK source.

### Tests
In a file that mocks '@robota-sdk/agent-transport/link' (answerSpawnerPair) and node:fs writeSync: the fake calls onFailure, records 'pair closed', then throws. Expect the order ['reason written', 'pair closed'], exactly one write of the reason to descriptor 2 and exit 1. Second case: an error that never went through onFailure is still written once. Third: a writeSync that throws still exits 1. Order is recorded by the calls, no process and no clock. Do not test it with a real spawner that kills at pair end: without the change that is a race. Update the 'releases the hold' case, which stubs process.stderr.write.

### Risk
writeSync(2) can give EAGAIN if descriptor 2 is a non-blocking pipe, and then the reason is lost; read, not measured. It runs before anything touches process.stderr and existing test probes use fs.writeSync(2) in started children. Secure runtimes do not run on Windows; Bun's compiled entry is unmeasured. The terminal-output scan covers agent-cli source, not agent-local-host, so it does not refuse this write.

## 5. 5. composeMcpClientForStartup takes the start limit of an MCP session from its host; three test files give their own; desk-serve-mcp.ts names the limit once

- still true: partly
- needs release: pin-move
- size: small

### Evidence
Product half true: buildMcpClientTimeouts(callTimeoutMs) always keeps startupMs 10_000 (packages/agent-cli/src/startup/mcp-client-composition.ts:97-113), called at mcp-startup.ts:331; IComposeMcpClientForStartupInput (:74-113) has no such input. desk-serve-mcp.ts names it twice (:119 authority, :128 session).
Test half mostly out of date: mcp-startup.test.ts:59 and mcp-startup-spill-location.test.ts:158 already call holdProductTimers() (helpers/held-timers.ts), which stops the product's setTimeout in the test process, so those starts are not bounded by ten seconds any more. hosted-worker-mcp.integration.test.ts:105 is the only one still under it, since its worker is a separate process.
Why the pin: published agent-mcp 3.3.0 defaults an unnamed stdio authority startupMs to 10_000 (installed dist/node.js) and the session takes Math.min of both (dist/index.js). Workspace source leaves it undefined (packages/agent-mcp/src/node/stdio-authority.ts:103, src/client/session-protocol.ts:35), pending in stdio-start-limit-follows-the-session.md.

### Where
All in agent-cli source, not an SDK package: src/startup/mcp-client-composition.ts:104-113; src/startup/mcp-startup.ts:81-82, :331; src/startup/cli-options-types.ts:~86; src/cli-core.ts:~700; src/desk/desk-serve-mcp.ts:15-28, :119. Tests: src/startup/__tests__/mcp-client-composition.test.ts:760-830; src/__tests__/hosted-worker-mcp.integration.test.ts:105 and :245 (HTTP).

### Change
`buildMcpClientTimeouts(callTimeoutMs, startupMs = DEFAULT_MCP_CLIENT_TIMEOUTS.startupMs)`; `mcpStartupTimeoutMs?: number` on the compose input and on IStartCliOptions beside mcpStdioAuthorities, passed in cli-core as its neighbours are. Not in ICliHostLimits: one consumer only.
This part can be written NOW: it is agent-cli source, correct for HTTP servers, for shorter limits, and for stdio authorities that name their own startupMs (accepted up to 120_000). Only a longer limit for a stdio authority that names none waits for agent-mcp. Decision: land it now with the worker test naming authority.startupMs too and remove that after the pin, or land everything after the pin. Recommend after the pin: the option's sentence ('how long a server may take to start') would be false for unnamed stdio authorities until then, and the only test that needs it would name the limit twice.
Desk: drop startupMs from the authority at :119 and rewrite the comment at :16-19 (a start over two minutes is no longer refused; the range still holds for the end). SDK half: already merged; nothing further to write in SDK source.

### Tests
mcp-client-composition.test.ts: buildMcpClientTimeouts(30_000, 47_000) gives startupMs 47_000, and without it 10_000. A compose-level case in mcp-startup.test.ts with a real server process that starts and never answers: with the held clock, advance to the host's limit minus 1 (still pending) and to the limit (the diagnostic says the start ran out), using a limit above ten seconds so that it also fails on agent-mcp 3.3.0. Wait for the server to report its start before advancing the clock. A cli-core forwarding case as in broker-limit-of-the-host.test.ts. hosted-worker-mcp gives the longest limit to startCli. The held clock stays in the other two files, so 'then give their own' should be struck for them.

### Risk
startupMs also bounds the supervisor's opening (agent-mcp connection.ts:798) and, for stdio, waits for cleanup, so an extreme value delays a CLI start behind a dead server: host-owned only. Values above 2^31-1 fire at once. Removing the desk authority's startupMs on agent-mcp 3.3.0 would cap it at ten seconds again, so it must not land before the pin. Node timers behind a real child under a faked setTimeout work today in these files; Bun not measured.

## Overlaps
- Lines 1, 2 and 3 meet in src/testing/secure-runtime-entry.ts, the nine notes and the option comments. Lines 2 and 3 both edit owner-link-client.ts and native-secure-owner.ts comments: one pull request.
- Line 1 and the open 'Waits for nothing' line about limits handed straight to a timer (2^31-1, Infinity) both edit cli-options-types.ts and runtime-context.ts. Line 5 edits cli-options-types.ts too.
- Lines 1 and 5 each edit cli-options-types.ts; line 5 also edits cli-core.ts, which other command-line lines are likely to touch.
- Lines 2 and 4 share only the pin of agent-transport in agent-local-host/package.json and the lockfile. That file, agent-cli/package.json, agent-gui-web/package.json and apps/agent-app/package.json belong to the pin-move pull request, with the two changes the issue puts 'in the same change as the pin move' (device-mesh-host.ts onRefusal, the Settings rule removal).
- Line 5's desk half touches desk-serve-mcp.ts alone.

## Order
NOW: line 1 alone (agent-cli only, no release), ideally together with the 'limit handed straight to a timer' line because both word the same options.

RELEASE: every SDK half of lines 2, 4 and 5 is already in workspace source with a pending changeset, so nothing more has to be written in SDK source for these five lines. Pins and workspace versions are equal today: agent-transport 4.2.0, agent-mcp 3.3.0, agent-core 3.6.0, agent-framework 3.7.0, agent-interface 3.6.0, agent-keyring 3.2.2, agent-os 3.4.0, agent-remote-pairing 3.3.0, agent-session 3.6.0, agent-tools 3.3.5, agent-product 4.0.1, agent-ui-terminal 3.4.2, agent-executor 3.2.5, agent-subagent-runner 3.3.0. The difference is only in unreleased source.
Needed for lines 2, 3 and 4: agent-transport (pending minor, so 4.3.0 unless the level is changed). Needed for line 5: agent-mcp (pending patch, 3.3.1). Pending changesets also cover agent-core, executor, framework, keyring, os, plugin, product, remote-pairing, session, subagent-runner, tools, ui-terminal and ui-web, so a release of all pending carries those too. A release is the owner's request.

PIN MOVE: agent-transport has to move in agent-local-host, agent-cli, agent-gui-web and apps/agent-app together, or the command line would hold two copies of it; agent-mcp moves in agent-cli.

AFTER THE PIN: (a) lines 2 and 3 as one pull request; (b) line 4, independent; (c) line 5 with the desk half, independent. They could all be prepared on branches earlier, but against 4.2.0 lines 2 and 4 do not type-check.

## Found beside the lines
Verified by reading only; no suite, build or GitHub call was run.
1. agent-local-host is not an SDK package in the release sense: package.json:100 `private: true`, and agent-cli, agent-app and personal-agent use it as workspace:^. The lockfile holds no published entry of it. Its source reaches the command line at once; what waits is its own pin of agent-transport. Its changesets bump a private package.
2. product-bootstrap.ts resolveCliRuntimeContext compares the host limits one by one, so a limit added to ICliHostLimits and not added there is silently ignored when it is the only one given. No wrong behaviour today with two limits; it is a trap for line 1.
3. The issue's list for line 3 misses secure-attach-client.ts:23-24, secure-owner-control.ts:20 and helpers/start-deadline.ts:10.
4. The issue's line 5 is out of date for mcp-startup.test.ts and mcp-startup-spill-location.test.ts, which already hold the product's timers.
5. The pending changesets native-owner-deadline.md ('Opening a link keeps its ten seconds') and one-deadline-for-a-runtime-operation.md ('Opening a link keeps the limit of the link') become untrue if line 2 lands before they are consumed; rewrite those sentences in that case. If a release consumes them first, line 2 only needs its own changeset.
6. secure-runtime-startup.ts:117 (startSecureRuntimeOrExit) also writes its refusal with process.stderr.write and then process.exit(1). There the pair is already closed, and I did not check whether that reason can be lost.
