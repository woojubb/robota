# Scout brief: pin-move-set (tip of develop 1c73c5c99, 2026-12-26)

## 1. 1. The `onRefusal` handler in `device-mesh-host.ts` reports every refusal with its reason, not only "a relay is needed".

- still true: yes
- needs release: no
- size: small

### Evidence
packages/agent-cli/src/devices/device-mesh-host.ts:459-469: `if (!(refusal.error instanceof MeshRelayNeededError)) return;`. In the workspace SDK a failure on a path ICE had found is reported as MeshLinkEndedError (agent-transport/src/webrtc/device-mesh-node.ts, `ended()`, the `pathFound !== true` branch). The pinned 4.2.0 has no `pathFound` at all and still turns that case into MeshRelayNeededError. Correction to the line: the CLI half does NOT need the pin. `MeshLinkEndedError`, `IDeviceMeshRefusal` and `onRefusal` are exported by the pinned dist/webrtc/index.d.ts, and device-mesh-host.test.ts:25,372 already constructs one.

### Where
packages/agent-cli/src/devices/device-mesh-host.ts:15 (import), 228-229 (`relayNeedSaid`), 270 (`adopt` clears it), 459-469 (handler). Test: src/devices/__tests__/device-mesh-host.test.ts:360-379, whose title and last assertion state the opposite today. Also a changeset for agent-cli.

### Change
Replace `relayNeedSaid: Set` by `refusalSaid: Map<deviceId, kind>`. The kind is 'relay' for MeshRelayNeededError, otherwise `${refusal.end}/${error.stage ?? ''}`. Say a refusal when its kind differs from the last one said for that device; `adopt` clears the entry.

Text: `<name or 'device <id>'> could not be linked: <reason>`. Keep the hint 'See transports.mesh.options.relay and turnServers' for the relay kind only. MeshLinkEndedError's message does not name the device, so the prefix must fall back to the id. If `error` is absent, use `refusal.end`.

Decision needed: (a) say every refusal, or (b) say each kind once per device until it links. Recommend (b): the existing code says relay and internet errors once for the same reason, and a restarting peer sends a new hello and so a new attempt. Do not key on the message, because it carries varying ICE diagnostics.

Take the reason text from the one function that line 4 uses (`describeLinkEnd`).

### Tests
device-mesh-host.test.ts, through the existing `fakeOpen().refuse`, which calls the handler synchronously:
- a MeshLinkEndedError is said once, with the device and the reason, and without the relay hint;
- the same kind twice gives one line;
- a different kind gives a second line;
- after a link the same kind is said again (`fakeOpen` must hand out `onLink` handlers for this);
- a plain Error ('peer device was revoked...') is said.
The existing case 'says nothing of other refusals' flips.

### Risk
Low. The message is technical (state history, candidate counts). Ordinary events such as a peer quitting in the middle of an attempt (`closed`) now produce a line; dropping the ones with end 'closed' is the alternative. `node.stop()` and a replaced attempt already emit no refusal, so exit is quiet. Nothing here is specific to Windows or Bun. It may merge before the pin move, and must be in no later than that change.

## 2. 2. The Settings screen deletes a permission rule by running the command.

- still true: yes
- needs release: pin-move
- size: small

### Evidence
packages/agent-cli/src/product/settings-reporter.ts `case 'removePermissionRule'` (~402-409) still calls `commandHostAdapters.permissionRules?.removeRule` directly. The prepared change is one commit, 23d71385c, with merge base 63e1a19ce. `git merge-tree --write-tree origin/develop <branch>` exits clean (tree 81f2dd92a) with the branch's own 8 files, +227/-69. develop has since touched only three of those files (content/guide/cli.md, settings-reporter.ts, command-setup.ts), in other hunks.

### Where
As in the branch:
- src/product/settings-reporter.ts
- src/startup/command-setup.ts (comment)
- src/product/__tests__/settings-reporter.test.ts
- new src/product/__tests__/settings-rule-removal-policy.test.ts
- agent-framework/src/config/__tests__/permission-rule-layers.test.ts (comment)
- content/guide/cli.md and content/guide/permissions-and-hooks.md
- .changeset/settings-screen-asks-the-command.md

### Change
Take the commit as it is (cherry-pick or merge). `removePermissionRule` runs `session.executeCommand('permissions', 'remove <scope> <kind> <pattern>', 'remote')`. It refuses a pattern with surrounding space as `invalid`, and passes the command's refusal on as `refused`.

It needs no new export name. It needs the BEHAVIOUR `/permissions remove`: the workspace has it in agent-product/src/command/permissions/permissions-command.ts:55,112, the pinned 4.0.1 dist has no such command, and the changeset permissions-command-removes-a-rule.md is minor. The policy test imports `createPermissionsCommandModule`, `createSettingsPermissionRulesAdapter`, `createOutboundDelivery` and the testing helpers. Of these I checked only `createOutboundDelivery` against the pinned typings.

### Tests
Already in the branch:
- settings-rule-removal-policy.test.ts, real session plus wire handler: org policy refusal, remote-command policy refusal, successful deletion. It follows the `settings` or `settings_error` message through `createSurfaceInbox`.
- settings-reporter.test.ts, four rule-removal cases (one test and an `it.each` of two, plus the space refusal).
On the present pin the deletion case fails, as the commit message says.

### Risk
Low. A deletion is now refused while a turn is running (stated in its changeset). The agent-product regex line of the issue (`(.+)` to `(\S.*)`) should go into the SDK before the release; it does not change what this branch sends. The merge was checked textually only; types and tests against the new pin are unmeasured.

## 3. 3. A failed `openDeviceMesh` awaits the relay's `close()` before it rejects; the TURN relay's `close()` in the same `catch` is awaited as well.

- still true: yes
- needs release: pin-move
- size: small

### Evidence
packages/agent-cli/src/devices/device-mesh.ts, `catch` after `await node.start()`: `if (relay !== options.relay) relay.close(); ... void internet.turn?.close(); throw error;`. The same gap is in `closeInternet` (159-163, `void parts.turn?.close()`) and in `startInternet` (227). Pinned typings: `DiscoveringMeshRelay.close(): void`, `MeshTurnRelay.close(): Promise<void>`. Workspace: discovering-mesh-relay.ts:596 returns Promise<void>.

### Where
packages/agent-cli/src/devices/device-mesh.ts: 159-163 (`closeInternet`), 222-229 and 265-271 (`startInternet`), the `catch` of the relay start, and the `catch` of the node start. Test: src/devices/__tests__/device-mesh-open-failure.test.ts. The endpoint's own `close(): void` stays out of this line.

### Change
Make `closeInternet` async and await `parts.turn?.close()`. In every failure path of the open, `await` the closes and then `throw error`. In the node `catch`, call `node?.stop()`, start both closes and wait with `Promise.allSettled([...])`, so a close that rejects never replaces the reason of the failure.

`relay` is typed `IMeshRelay`, whose `close()` is `void` in the workspace too. Keep the started relay in its own `const started: DiscoveringMeshRelay | undefined`, so the type says there is a promise; do not await a `void`.

With the present pin this compiles and is harmless for the LAN relay (it awaits undefined), and it already works for the TURN relay. The LAN port is free on rejection only with the new agent-transport.

### Tests
Extend device-mesh-open-failure.test.ts:
- The mocked `startLanMeshRelay` gives `close` a promise that settles one `setImmediate` later and then records 'closed'. The rejection handler records 'rejected'. Expect ['closed','rejected']. Without the change the rejection comes first every time, with no duration involved.
- The same for `MeshTurnRelay.close` with `relay.serve: true`.
- A close that rejects still yields the original 'could not be made' error.
After the pin, optionally bind the relay's real port after the rejection; do not rely on that alone, since it may pass by luck without the change.

### Risk
If a relay's close never settles, the open never rejects. In the new agent-transport, closing the listener also ends connections that never became a WebSocket (relay-close-waits-for-its-endpoint). In the pinned one, `DiscoveringMeshRelay.close()` is not awaited at all. The change can be written and tested with the mocked promise today; only its effect on the LAN port needs the release.

## 4. 4. `device-mesh-host.ts` and `mesh-messaging.ts` show why a device link ended (`link.closeCause`, `stalled`).

- still true: yes
- needs release: pin-move
- size: small

### Evidence
device-mesh-host.ts `adopt` (~304-308): `onClose` only deletes the entry. mesh-messaging.ts:240: `failed('the link to the device closed')`. `IDeviceMeshLink.closeCause` exists in the workspace (device-mesh-node.ts:169). In the pin the interface (dist/webrtc/index.d.ts:936-957) has `close` and `onClose` only, and `TMeshLinkEnd` (543) has no `stalled`. The pinned `closeCause` that a search finds is RtcChannel's.

### Where
packages/agent-cli/src/devices/device-mesh-host.ts (`adopt`, onClose); mesh-messaging.ts:234-256; a small new function beside them, e.g. devices/link-end.ts. Tests: device-mesh-host.test.ts and a new mesh-messaging.test.ts (no unit file for it exists today).

### Change
One function `describeLinkEnd(error: MeshLinkEndedError | undefined): string`:
- `stalled`: 'it stopped reading what was sent to it';
- `closed` without a cause: 'the connection closed';
- otherwise the cause's message, or the error's own.
Line 1 uses it too.

Messaging: the ack reason becomes `the link to the device closed: <why>`. In the `catch` of `link.send`, prefer `link.closeCause` when it is set.

Host: in `onClose`, after the `links.get(deviceId) !== entry` check, report `<device> is no longer linked: <why>`.

Decision: report every end, or only ends that are not an orderly close. Recommend skipping `end === 'closed'` with no `cause`. The code argues for it: `DeviceMeshNode.admitted()` closes the previous link BEFORE it calls the link handlers, so on every reconnection the old entry is still current and an orderly close would be announced. A revoked device and a peer that exits also arrive as `closed`.

### Tests
- mesh-messaging.test.ts with a fake link: `send` pending, the test sets `closeCause` to a `stalled` MeshLinkEndedError and calls the `onClose` handler; the returned ack is `failed` and names it.
- device-mesh-host.test.ts with a link handed out by `fakeOpen`: a `stalled` end gives one line and `isLinked` is false; an orderly `closed` says nothing; a link replaced by a new one says nothing.
All follow the handler call. The real stall is already proven in agent-transport's device-mesh.test.ts (~147-180).

### Risk
Low. The stall is noticed only when something is sent: there is no timer in the boundary. So an idle stalled device is not announced, and the text must not promise otherwise.

## 5. 5. Remote control tells the operator why a stalled device was dropped: `ITransportHooks` takes `onDeliveryError` beside `onDropped`, and `RemoteControlController` reports it.

- still true: yes
- needs release: no
- size: small

### Evidence
packages/agent-cli/src/remote-control/default-transport-factory.ts:45-51 and 85 have no `onDeliveryError`. remote-control-controller.ts passes `onDropped` at 307 and 476 only. The pinned `IWebRtcTransportOptions.onDeliveryError?` already exists (dist/webrtc/index.d.ts:319), so the CLI compiles today. What waits for the release is the CASE: only the new agent-transport gives a paired channel its `bufferedAmount` (changeset a-paired-peer-that-stops-reading-is-disconnected).

### Where
src/remote-control/default-transport-factory.ts:45-51,78-98; src/remote-control/remote-control-controller.ts:~78-95 (the hooks shape is written out a second time there), 291-312 and 470-480. Tests: remote-control-e4.test.ts, remote-control-controller.test.ts, default-transport-factory.test.ts.

### Change
- Add `readonly onDeliveryError?: (error: Error) => void` to `ITransportHooks` and spread it into `WebRtcTransport`, as `onDropped` is.
- Replace the inline hooks type of the controller's `createTransport` seam by `ITransportHooks`, so the shape is stated once.
- Give both construction sites (first pairing and reconnect room) `onDeliveryError: (error) => { if (this.transport === <own>) this.deps.reportError?.(`Remote control dropped the connected device: ${error.message}`); }` through one private method.

Order is safe: `WebRtcDeliveryLifecycle.handleFailure` calls `onDeliveryError` before `onDropped`, so the transport is still current. No text needs to special-case a stall, because the error's own message says which budget was spent.

### Tests
- remote-control-e4.test.ts through `created[n].hooks`: call `onDeliveryError(new Error('budget'))`, then `onDropped()`. Expect one `reportError` with the reason, and the reconnect rooms still armed. The same for a transport promoted after a reconnect. A call from a transport that is no longer current reports nothing.
- default-transport-factory.test.ts: the hook reaches the transport's options (constructor captured with `vi.mock`).
All synchronous.

### Risk
Low to medium. `reportError` adds a history entry synchronously (remote-control/index.ts:52) while a session event is being delivered. The boundary has latched closed by then, so there is no loop, but a nested event during dispatch was not run. A send that throws because the channel closed a moment earlier is reported too; that is true but reads as an error. It may merge before the pin move, and the stall itself reaches users with it.

## 6. 6. `subprocess-trace-propagation.test.ts` relies on `session.shutdown()` and no longer follows each process with `followChildren`.

- still true: yes
- needs release: pin-move
- size: tiny

### Evidence
packages/agent-cli/src/__tests__/subprocess-trace-propagation.test.ts:24,28,53-54,62,84,203 still use it. Workspace `Session.shutdown()` waits for SessionStart and PostToolUse hooks (changesets background-hooks-have-an-owner and hooks-have-one-owner). The pinned agent-session dist has no `whenBackgroundHooksSettled`, so on the present pin the change would be a race.

### Where
packages/agent-cli/src/__tests__/subprocess-trace-propagation.test.ts only.

### Change
Drop `followChildren` and `children.ended()`; the `finally` keeps `await session.shutdown()`. The other children need nothing: `spawnInherited`, the managed runner and the MCP probe are awaited inside the tool body.

Because `children.end()` also cleaned up after a body that hangs to its limit, register `onTestFinished(() => session.shutdown())` right after the session is made. `InteractiveSession.shutdown` returns the same promise on a second call (interactive-session.ts:2156). Pass no reason in either call. Correct the comments at 53 and 88.

It uses no new export: `InteractiveSession.shutdown()` from agent-framework, whose behaviour comes from agent-session and agent-core.

### Tests
The three existing cases are the proof: `session-start` and `post-tool` are read right after `shutdown()`. Negative control: with the present pin the reads can miss a file (a race, so not a dependable failure). The guarantee itself is held by agent-session's own suite.

### Risk
After a hang, `shutdown()` ends the hooks by their own limits instead of SIGKILL, so on Windows `rmSync(home)` could meet a child still running in `home`. That is weaker than today, and only after a case has already failed. If that matters, keep `followChildren` as cleanup only and do not delete the helper.

## 7. 7. `subagent-project-fork.test.ts` awaits the job's `released` in place of `followChildren`; `helpers/followed-children.ts` then has no user and goes.

- still true: partly
- needs release: pin-move
- size: small

### Evidence
First half still true: src/product/__tests__/subagent-project-fork.test.ts:16,23,28,31,143,159. `released` exists in the workspace (agent-executor/src/subagents/types.ts:73, agent-subagent-runner/src/child-process-subagent-runner.ts:561) and in no pinned typing.

Second half is no longer true: a third user came later, src/__tests__/subagent-ready-limit-of-the-host.test.ts:24,188,193,239. The helper goes only when lines 6 and 7 and that file are converted.

### Where
src/product/__tests__/subagent-project-fork.test.ts; src/__tests__/subagent-ready-limit-of-the-host.test.ts:180-240; delete src/__tests__/helpers/followed-children.ts.

### Change
Fork test: after `await handle.result`, `await handle.released`. `released` is optional and `await undefined` would silently bring the race back, so first refuse its absence (`if (handle.released === undefined) throw ...`). The `afterEach` ends the job with `await handle.cancel(); await handle.released`.

Ready-limit test: `await job.released` in place of `workers.ended()`, and the same cancel and release in `onTestFinished`. The runner settles `released` once the child has exited, also when the job was refused.

Then delete the helper.

### Tests
The existing cases. The fork case reads the record after `released`, that is, after the child has exited and its lease is gone. The ready-limit case proves the worker is gone because `released` settles only after the child's exit.

### Risk
The fork case runs on Linux only (`runIf linux`), so it cannot be verified on the owner's Mac except in a container or CI. In the ready-limit case the job comes through `createProductSubagentRunnerFactory`; that `released` survives that wrapper was read from the changesets, not run.

## 8. 8. The terminal suite's start in a trusted repository runs on Windows: the skip in `session-attach.ptytest.ts` goes with the pin of `agent-framework`.

- still true: yes
- needs release: pin-move
- size: tiny

### Evidence
packages/agent-ui-terminal/src/__tests__/pty/session-attach.ptytest.ts:178-192 (`it.skipIf(process.platform === 'win32')`). The fix is in the workspace (changeset one-git-per-workspace-identity: one git process per identity instead of two, `windowsHide` in agent-framework/src/git/node-git-process.ts:115) and unreleased. The suite drives the compiled CLI, so it runs the PINNED framework.

### Where
packages/agent-ui-terminal/src/__tests__/pty/session-attach.ptytest.ts:178-192 (comment, skip, wrapping). Test only, no changeset.

### Change
Turn it back into a plain `it(...)` and delete the comment. No exported name is used; it needs the behaviour of the released agent-framework.

### Tests
The case itself on windows-2025. It follows the exit of `session start --background` and `session list`.

### Risk
The one line that needs a measurement. The changeset still speaks of about a hundred identity reads per start, so on Windows about a hundred git processes must fit in the 20-second start limit. Without a console each they should, but this was not measured. Run the case on windows-2025 in the pin-move branch before removing the skip; if it runs out, the product (a repeated identity read) is what must change, not the limit. Per scripts/ci.mjs:402 the pty suite runs only when agent-cli is among the planned checks. An agent-ui-terminal change alone does not run it, so put this in the pin-move pull request or prove it with a dispatched Windows run.

## Overlaps
**Files shared between lines**
- Lines 1 and 4 both edit `device-mesh-host.ts`, `device-mesh-host.test.ts` (`fakeOpen` must hand out links) and the one reason function. Do them as one author in sequence, line 1 first.
- Line 3 is alone in `device-mesh.ts`.
- Lines 6 and 7 share `helpers/followed-children.ts`, plus the unlisted third user `subagent-ready-limit-of-the-host.test.ts`. One pull request.
- Line 2 shares no file with the others. Its neighbour is the agent-product regex line, `permissions-command.ts:55`, which belongs in the SDK before the release.
- Line 5 is alone in `remote-control/`.
- Line 8 is alone.
- `packages/agent-local-host/package.json` and `pnpm-lock.yaml` are shared by the pin move and the owner-link and spawner-pair lines of another area.

**SDK packages: workspace version against pin**

No version differs today. Every pinned package's workspace version equals the pin and the installed copy. What differs is unreleased source, shown by the pending changesets. New versions exist only after `changeset version`.

| Package | Workspace = pin | Pending changesets (highest) |
|---|---|---|
| agent-core | 3.6.0 | 6 (patch) |
| agent-executor | 3.2.5 | 6 (3 minor) |
| agent-framework | 3.7.0 | 10 (patch) |
| agent-keyring | 3.2.2 | 1 (patch) |
| agent-mcp | 3.3.0 | 3 (patch) |
| agent-os | 3.4.0 | 2 (patch) |
| agent-product | 4.0.1 | 6 (1 minor) |
| agent-remote-pairing | 3.3.0 | 2 (patch) |
| agent-session | 3.6.0 | 3 (patch) |
| agent-subagent-runner | 3.3.0 | 4 (1 minor) |
| agent-tools | 3.3.5 | 6 (patch) |
| agent-transport | 4.2.0 | 12 (3 minor) |
| agent-ui-terminal | 3.4.2 | 8 (patch) |
| agent-ui-web (pinned by agent-gui-web and apps/agent-app, not by the CLI) | 3.5.2 | 2 (patch) |
| agent-plugin (pinned by no product package I read) | 3.3.0 | 1 (patch) |
| agent-interface | 3.6.0 | none |
| agent-provider | 3.5.2 | none |
| agent-session-analytics | 3.3.0 | none |
| agent-telemetry-otel | 3.3.0 | none |
| product-config | 3.2.2 | none |
| agent-organization (pinned by agent-organization-host) | 3.2.1 | none |

- `agent-local-host` (private, `workspace:^`) has 12 pending patches and is not an SDK pin. It has eight pins of its own that must move with the CLI's.
- `@robota-sdk/workflows` 0.0.9 has peers `^3.3.0` on core, framework, interface, provider and tools, so the pending patches and minors stay inside its range.

**What each line needs from the SDK**

| Line | Name or behaviour | In the pin? |
|---|---|---|
| 1 | agent-transport/webrtc `MeshLinkEndedError` | Yes. Only `pathFound` behaviour is missing |
| 2 | agent-product `/permissions remove` (behaviour) | No |
| 3 | agent-transport/webrtc `DiscoveringMeshRelay.close(): Promise` | No (`void`); `MeshTurnRelay.close(): Promise` is |
| 4 | agent-transport/webrtc `IDeviceMeshLink.closeCause`, `TMeshLinkEnd` `stalled` | No |
| 5 | agent-transport/webrtc `IWebRtcTransportOptions.onDeliveryError` | Yes. Only the paired-peer budget is missing |
| 6 | agent-session shutdown waiting for background hooks (behaviour) | No |
| 7 | agent-executor `ISubagentJobHandle.released` | No |
| 8 | agent-framework, one hidden git per identity (behaviour) | No |

## Order
**1. Before the release, on develop now (agent-cli only, compiles on the present pin)**
- Line 1, then line 5, as two small pull requests. This empties most of "in the same change as the pin move".
- Line 3 can also land now with its mocked-promise test; its LAN half takes effect with the pin.

**2. In the SDK before the version cut**
- The agent-product regex line, and whatever the other areas put into agent-transport, agent-tools and agent-framework.
- Decide about the two changesets that name both agent-cli and an SDK package (see beside).

**3. SDK release, then the pin-move pull request**

Pins to move: `packages/agent-cli`, `agent-local-host`, `agent-gui-web`, `agent-provider-native-runtime`, `agent-provider-replay`, `apps/agent-app`, and `pnpm-lock.yaml`. The previous move, 7147ce1e0, touched exactly these. `agent-organization-host` only if agent-organization gets a new version.

What must be in the SAME change:
- **To compile:** I found nothing by reading. No product file calls `createWsTransport` (new required `pendingBytes`) or reads `worktreeRemoved`. `answerSpawnerPair(identity)` keeps its form. This was read, not type-checked; run the type check of the CLI and local host on the new pins first.
- **To keep behaviour:** line 1, if it has not landed. Otherwise a failure on a found path goes from 'a relay is needed' to silence.
- **To fix behaviour that needs the pin:** line 2. It is ready, and its deletion test fails on the old pin. Nothing breaks if it follows in its own pull request, but the bypass of the organization's policy stays open until then, so keep it in this change.
- **Line 8** is best here, because the pin change is what makes CI run the terminal suite. Measure it on windows-2025 first.

About the wire replay: `cli-wire-replay.test.ts` has no header comment. It starts the source CLI with `--workspace-sdk` (scripts/dev/workspace-sdk.mjs) and drives startup, a prompt and a print run against a fake provider. So it guards that the CLI's sources link and run on the UNRELEASED SDK. Any CLI change must work with both the pinned SDK (types, unit tests, launcher test) and the workspace SDK (this replay). It should be unaffected by the pin move itself.

**4. After the pin move, separate pull requests that share no file**
- (a) Line 4, and line 3 if not done.
- (b) Lines 6 and 7 with the third user and the deletion of the helper.
- (c) The owner-link, spawner-pair and MCP start-limit lines of the other area.

## Found beside the lines
**Found beside the lines (read, not run)**
1. `helpers/followed-children.ts` has a third user, `subagent-ready-limit-of-the-host.test.ts:24,188`, so line 7's 'then has no user' is wrong at the tip.
2. The heading 'In the same change as the pin move' is too strict for line 1, and 'After the pin move' for line 5. Both use only names the pinned agent-transport already exports.
3. Two pending changesets name agent-cli together with an SDK package: `a-committed-worktree-is-kept.md` (agent-executor) and `acp-takes-the-editors-spelling.md` (agent-transport). An SDK-only `changeset version` that holds the CLI's changesets back cannot hold these back without losing the SDK half. Split each into two files before the release.
4. `device-mesh.ts`: the unawaited TURN close is in three failure places, not only the `catch` the line names (`closeInternet` 159-163, `startInternet` 227, and the node `catch`).
5. `remote-control-controller.ts` writes the transport hooks' shape out a second time instead of using `ITransportHooks`. Its `operatorApprover` getter also stands between the doc comment of `approvalFor` and that method, so the comment sits on the wrong member.
6. `mesh-files.ts` maps a link that ends during a file transfer to a plain `closed`. After line 4 a file sent to a stalled device would still not say why. It is not in the issue.

**My own slip:** one of my commands created an empty file `/tmp/x`, outside the allowed scratch folder. Its birth time was that same second, so it had not existed before, and I removed it. The repository checkout was not changed.

**Not verified:** no type check, test or build was run; the Windows start time for line 8 was not measured.
