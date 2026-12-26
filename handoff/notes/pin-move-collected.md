# Collected: what each merged unit left for the pin move (2026-12-26)

Each section is the unit's own words (`afterPinMove`), unverified by a second reader. The code at the tip decides.

## a1-limit-check (PR 5753, merged)

In packages/agent-cli:
1. src/product/runtime-context.ts, `hostLimitsOf`: import `requireTimerLimit` from agent-core. Return `subagentReadyTimeoutMs` through `requireTimerLimit('subagentReadyTimeoutMs', value)` when it is defined. Do the same for `brokerTimeoutMs`, except that 0 is kept as it is (no limit).
2. src/startup/cli-options-types.ts: the doc of `subagentReadyTimeoutMs` drops ", as at 0" and states the range 1 to 2147483647; the doc of `brokerTimeoutMs` states the same range beside "no limit at 0".
3. Tests subagent-ready-limit-of-the-host.test.ts and broker-limit-of-the-host.test.ts: `resolveCliRuntimeContext` refuses -1, 1.5, NaN, Infinity and 2 ** 31 by the option's name, and 0 for `subagentReadyTimeoutMs`; `brokerTimeoutMs: 0` is kept. No NaN identity case is needed then, because no context can carry NaN.
4. A command-line changeset in its own file. The pending a-host-says-when-a-subagent-worker-is-late.md is the place for the refusal sentence.
Optional at the same step: startup/openrouter-oauth.ts:114, and in the private agent-local-host key-holder.ts:99 and runtime-process-launch.ts:25, can use the shared constant or check.
Until then a bad `subagentReadyTimeoutMs` is refused as `handshakeBudgetMs` once the pinned runner has this change.

## a2-product-notes (PR 5763, merged)

In packages/agent-cli/src/user-local-direct-command.ts: delete takeFormat and its doc comment; call executeUserLocalDirectCommand with argv: args.positional.slice(1) and format: args.format; choose the way out by `result.format === 'json'`.

## c1-one-bound-for-leaving (PR 5758, merged)

Before or with the pin move:
- packages/agent-cli/src/modes/acp-mode.ts:201 must no longer call `slot.replace(next, 'ACP session loaded')`, because the method is gone. Use `const left = slot.current; slot.moveTo(next);` and then the command line's own reporting shutdown on `left`. The doc comment at lines 52-56, which says the framework's own limit applies there, goes too.

After the pin move:
1. packages/agent-cli/src/modes/session-shutdown.ts: delete SHUTDOWN_TIMEOUT_MS, TSessionShutdownTimer, systemTimer, IShutdownSession's own race and the claim release. Call `shutdownSessionBounded(session, message, { startTimer })` from @robota-sdk/agent-framework and keep only the wording: `left` gives the 'left ... before its shutdown had finished' line using `afterMs / 1000`; `failed` rejects with `error` in `shutdownSession` and writes the 'did not shut down' line in the variant that says it and goes on. Import the timer type from the framework.
2. packages/agent-cli/src/modes/serve-mode.ts: pass `shutdown` to `startRuntimeHost`. To wait for the primary session only once, let it hand over to serve mode's own pool: `shutdown: (session, message) => pool !== undefined ? pool.shutdownAll(message) : <say-it-and-go-on shutdown>(session, message, 'Serve', timer)`. The later `pool.shutdownAll` (lines 661, 706, 734) then returns the same promise. Give `new SessionPool` the same say-it-and-go-on shutdown. This also covers a runtime started without session persistence, which has no pool.
3. Nothing is needed for the terminal: its messages arrive with the new agent-ui-terminal. No command-line source passes `timeoutMs` to the channel's shutdown.
4. The comment in packages/agent-cli/src/__tests__/workflows-detach-shutdown.test.ts:17 names runtime-host.ts as the home of RUNTIME_SHUTDOWN_TIMEOUT_MS; it is runtime/session-shutdown.ts now.

## w2b-mcp-limits (PR 5773, merged)

packages/agent-cli/src/startup/mcp-settings.ts, isValidMcpSettingValue: give `mcp.callTimeoutMs` the bounds 1 to 2147483647. It accepts 0 and larger values today, and mcp-client-composition.ts buildMcpClientTimeouts passes it on as toolCallMs, which the new MCPConnectionSupervisor constructor refuses under the name `timeouts.toolCallMs`. Keep 0 valid for `mcp.autoBackgroundMs`. Nothing has to be deleted for the definition's `timeout`: agent-cli does not read it. For the release notes: MCP approvals have to be given again once after the upgrade.

## w2c-framework-limits (PR 5770, merged)

packages/agent-cli/src/startup/mcp-settings.ts: mcp.autoBackgroundMs has no upper bound and becomes toolCallHandoff.thresholdMs (mcp-startup.ts, buildToolCallHandoff). A value above 2147483647 with a longer mcp.callTimeoutMs will then be refused when the session is built, so the settings reader should bound it at LONGEST_TIMER_MS and report it under the setting's own name. 0 already gives no policy and needs nothing.

## w2e-transport-limits (PR 5775, merged)

Calls that would be refused: none found in packages/agent-cli/src or packages/agent-local-host/src. Values passed today:
- agent-local-host runtime-process-launch.ts:531, completeSpawnerPair: 2^31-1, accepted.
- agent-local-host owner-link-client.ts:24 and :67, openSelected*: no `timeoutMs`. The planned change to 2^31-1 is accepted.
- agent-cli serve-mode.ts:866 -> RuntimeCustody -> serveRuntimeLink `handshakeTimeoutMs`: the host's `linkHandshakeTimeoutMs`. It is absent in the product and 2^31-1 in testing/secure-runtime-entry.ts. `closeFlushTimeoutMs` is set only by tests (200).
- agent-cli devices/device-mesh.ts:249, :483, :486 and device-enrollment.ts:367, :575: absent in the product. Tests pass 2^30 and 5-digit or shorter values; `maxPublishJitterMs: 0` is kept.
- agent-cli handoff-push.ts:168 and handoff-receive.ts:329, `idleMs`: absent unless a host sets it. Tests pass 2147483647 and 1000.
- agent-local-host link-session.ts:118 and supervised-attach.ts:125, `maxPendingBytes`: 1 MiB, accepted.
To do:
1. agent-cli src/product/runtime-context.ts, hostLimitsOf: check `linkHandshakeTimeoutMs` with `requireTimerLimit('linkHandshakeTimeoutMs', …)`. RuntimeCustody hands it on per connection, and the control socket answers a throw there by destroying the socket (supervised-session-control.ts, `.catch(() => socket.destroy())`). A bad value would therefore cut every client with no message, as it does today.
2. agent-local-host src/runtime-custody.ts constructor: check `handshakeTimeoutMs` and `closeFlushTimeoutMs` once there, for the same reason.
3. Optional: replace the local LONGEST_TIMER_MS in agent-local-host runtime-process-launch.ts:25 with the one from agent-core.

## v2:c59109a37074b2b329513a01dfb1f514458909fb14946e5e2a3f00f04500a0fd (PR 5754)

1. Apply the shared limit check (whole number from 1 to 2^31-1) to `linkHandshakeTimeoutMs`, whose range is stated in `startup/cli-options-types.ts`. Nothing refuses another value until then: 0 destroys a link at once, and a value above 2^31-1 fires at once.
2. When line 3 of the brief removes the ten-second notes in the nine test files, their clause "`serve-mode.ts` must take a limit for the runtime's side of the handshake" is already done. Only the client's opening remains.

## v2:8b0e68a84a41167ef26f58c2ee55f4c14bc69d8b1f0c8b407db42ee61c308cb2 (PR 5757)

Line 3 needs no code edit. Once DiscoveringMeshRelay.close() returns a promise, the existing await also covers the local-network port.

Line 4 is still to be written:
- devices/link-end.ts: let describeLinkEnd accept undefined, and add the 'stalled' wording ('it stopped reading what was sent to it') and the wording for an admitted link closed without a cause ('the connection closed'). Keep the error's own message for an end before admission (stage other than 'admitted').
- device-mesh-host.ts, adopt(), onClose: after the check that the entry is still current, report '<device> is no longer linked: <why>' from link.closeCause. Skip end 'closed' with no cause.
- mesh-messaging.ts (about line 240, and the catch of link.send): the ack reason becomes 'the link to the device closed: <why>', preferring link.closeCause.
- Tests: device-mesh-host.test.ts, where fakeOpen now has link(deviceId) but its fake link needs an onClose the test can fire and a closeCause; and a new mesh-messaging.test.ts.

## v2:41cdc6168fe8684046ec1ef63b1aaba8a4a7bc1783a55850f81be2636538b48f (PR 5761)

Two changes, both in packages/agent-cli/src/modes:
1. session-shutdown.ts: in `shutdownSession`, drop the own Promise.race, SHUTDOWN_TIMEOUT_MS and the system timer. Call the framework's outcome-returning bound and keep only the wording of the lines.
2. serve-mode.ts, `runServeMode`: pass the same `shutdown` function to `startRuntimeHost`, so that a runtime without a pool (--no-session-persistence) also names the session it leaves, and so that the primary is not waited for twice.
The framework half merged to develop as #5758 while I worked. I did not read its final names, so check them there.

## From the read of the whole delta (a reviewer's list, by search over option names and literal values)

Calls of the command line and of `agent-local-host` that the new SDK would refuse after the pin move:
`mcp.callTimeoutMs` of 0 or above the longest timer; `mcp.autoBackgroundMs` above the longest timer; a host's
`subagentReadyTimeoutMs`, including the documented 0; a host's `linkHandshakeTimeoutMs`. No other was found; a limit
passed under another name or computed at run time could have been missed.

Removed from the SDK since the pinned versions: `ISessionSlotOptions` and `SessionSlot.replace` (agent-framework),
`isOverPendingBudget` (agent-transport), the `timeout` of an MCP server definition, `timeoutMs` of the terminal
channel's shutdown, `normalizeTimeoutMs` (agent-core, internal). Added: `requireTimerLimit`, `LONGEST_TIMER_MS`,
`shutdownSessionBounded`, `RUNTIME_SHUTDOWN_TIMEOUT_MS` with four types, `IUserLocalDirectCommandResult`.

Comments in the command line that become false when the pins move: `startup/cli-options-types.ts` ("as at 0");
`workflows-detach-shutdown.test.ts` (home of the shutdown constant); `server-modes-leave-a-held-hook.test.ts`; the
"pinned to takes no limit" comments in the tests `certified-runtime-launch`, `forwarded-daemon-process`,
`owner-link-client`, `secure-attach-client`, `secure-attach-terminal`, `secure-background-start`,
`secure-daemon-status-adversary` and `secure-runtime-launch`; and the documents that state the range of the two MCP
settings (`packages/agent-cli/docs/SPEC.md` and the guide).

For the release notes of the command line: MCP approvals have to be given again once after the upgrade (the
identity of a server definition changed when its unused `timeout` field went).
