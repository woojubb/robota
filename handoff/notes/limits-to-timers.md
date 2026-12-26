# Scout brief: limits-to-timers (tip of develop 1c73c5c99, 2026-12-26)

## 1. 1. A limit handed straight to a timer becomes one millisecond above 2^31-1 and for Infinity (subagentReadyTimeoutMs, the Grep deadline)

- still true: yes
- needs release: pin-move
- size: medium

### Evidence
packages/agent-subagent-runner/src/child-process-subagent-runner-result.ts:137-139: `budget !== undefined && budget > 0 ? budget : DEFAULT`, then setTimeout at :155-165. So 0, negative and NaN give 30 s; Infinity and >2^31-1 give 1 ms. The command line passes the value through unchecked: agent-cli/src/product/runtime-context.ts:81-87, product/subagent-composition.ts:310-312. Its option doc covers only 0 (startup/cli-options-types.ts:46-50). Grep: agent-tools/src/builtins/isolated-grep-search.ts:223-225.

MEASURED (scratch script; Node 22.23.5 and 24.21.0 agree; Bun 1.3.11 is the local version, not the CI pin):
- setTimeout: 0, negative, NaN, Infinity and >=2^31 all fire at once, on both.
- AbortSignal.timeout on Node: 0 aborts at once; negative, NaN, Infinity, 2^32 and 1.5 THROW; 2^31 aborts at once. On Bun: negative, NaN and Infinity throw; 2^31 and 2^32 hold; 1.5 is accepted.
- net.Socket.setTimeout on both: 0 = none; negative, NaN and Infinity throw; >=2^31 holds.

IS THERE ONE GUARD ALREADY? No. Separate ones exist:
- agent-core execution-provider-call.ts:138 normalizeTimeoutMs (non-finite or <=0 means none; no upper bound)
- agent-core execution-managed-liveness.ts:4,56,67 (clamps)
- agent-local-host key-holder.ts:99,267 (RangeError, 0 allowed)
- agent-local-host runtime-process-launch.ts:25 (a constant)
- agent-roundtable-acp bounded-option.ts:7 (closest to the wanted rule)
- agent-mcp node/stdio-authority.ts:52 isBudget (max 120000)
- agent-cli openrouter-oauth.ts:114
- agent-cli hosted-runtime-config.ts:66 positiveInteger(value, name, maximum)
- agent-organization-host integer() plus maxima (sqlite-ledger.ts:134-136, http-handler.ts:32-33, git-asset.ts:93-94)
- agent-tools shell-tool.ts:156 (upper clamp only)

INVENTORY (raw = plain setTimeout behaviour, so all five values give about 1 ms):

agent-core
- provider `timeout` (execution-provider-call.ts:36,68): 0/neg/NaN/Infinity = no limit; >2^31-1 = 1 ms. For managed runs the same setting is clamped.
- command hook `timeout`, seconds (command-executor.ts:108,121): raw.
- HTTP hook `timeout`, seconds (http-executor.ts:34,53): AbortSignal.timeout.
- fetchWithEgressPolicy timeoutMs (egress-policy.ts:291,357): AbortSignal.timeout.
- execFileInChildSession timeout (child-session.ts:320): 0/neg/NaN = none; Infinity and too long = 1 ms.
- module initTimeout (module-registry.ts:142): same as child-session.
- LocalExecutor timeout (local-executor.ts:109,225): validateConfig rejects only <=0; the rest raw.
- conversation-service timeout (message-helpers.ts:201): raw.
- pending charge withinMs (provider-call.ts:154): 0/neg/NaN/Infinity = 0; too long = 1 ms.

agent-tools
- grepDeadlineMs/deadlineMs: raw.
- Shell `timeout` argument from the model: capped at 600000; 0/neg = 1 ms. zod refuses NaN and Infinity (from knowledge of zod 4, not run).

agent-executor
- agent idleTimeoutMs/timeoutMs/agentIdleTimeoutMs, maxRuntimeMs/agentMaxRuntimeMs (background-task-watchdogs.ts:44-54,111-116): 0/neg = none; NaN, Infinity and too long = 1 ms for idle; for max runtime NaN = none.
- process timeoutMs (managed-shell-process-runner.ts:148): 0/NaN = none; neg, Infinity, too long = 1 ms.
- scheduled timeoutMs (scheduled-task-runner.ts:341): raw, so 0 kills at once although 0 means none for a process task.
- killGraceMs: goes to agent-os.

agent-subagent-runner
- handshakeBudgetMs: above.
- job timeoutMs (runner-result.ts:414): 0/NaN = none; neg, Infinity, too long = 1 ms.
- killGraceMs (transport.ts:19): raw.

agent-os
- killProcessTree graceMs (kill-process.ts:217): raw, i.e. immediate SIGKILL; it is also added to Date.now().

agent-framework
- git timeoutMs (node-git-process.ts:150): 0/neg/NaN = none; Infinity, too long = 1 ms.
- idleGraceMs (session-pool.ts:537), shutdownTimeoutMs (session-slot.ts:45), backstopMs (session-prompt-registry.ts:297): raw.
- background process tool `timeout` argument: reaches the executor unchecked.

agent-mcp
- supervisor startupMs, perCallMs, toolCallMs, idleMs (connection.ts:711,1072) and session.ts:105, stateless-session.ts:150: raw.
- callbackTimeoutMs: pasted redirect uses AbortSignal.timeout (oauth/login.ts:273); loopback is raw (node/oauth-callback.ts:130).
- refresh lock timeoutMs: a Date.now() deadline, so NaN and Infinity wait without end.
- stdio startupMs/cleanupMs: guarded.
- definition `timeout` (decode.ts:386): refuses <=0 and non-finite, has no upper bound, and is never applied.

agent-transport (all raw unless said)
- link timeoutMs, handshakeTimeoutMs, closeFlushTimeoutMs, spawner-pair timeoutMs, file-transfer idleMs, parked-call deadlineMs
- mesh connectTimeoutMs, handshakeTimeoutMs, probeTimeoutMs, admissionTimeoutMs, mDNS lookupTimeoutMs/answerGraceMs
- AbortSignal.timeout: sourceTimeoutMs/candidate timeoutMs (discovering-mesh-relay.ts:470), DHT lookupTimeoutMs (mesh-dht.ts:211)

agent-remote-pairing: timeoutMs of handshake, device handshake, enrollment, reconnect: raw.
agent-roundtable: limits.timeoutMs (conversation.ts:173,999-1012): positive safe integer enforced, no upper bound.
agent-roundtable-acp: guarded.

agent-plugin
- remote-storage timeout for logs and usage: 0/neg/NaN = none; else AbortSignal.timeout.
- webhook timeout (webhook/http-client.ts:119): raw.

agent-provider: ByteDance timeoutMs (bytedance/http-client.ts:31): raw. Other vendors hand `timeout` to their own SDK client (not examined).
agent-ui-terminal: shutdown timeoutMs (tui-channel-lifecycle-coordinator.ts:145): raw.
agent-platform (private): segmentTimeoutMs raw; dispatch timeoutMs AbortSignal.timeout; client wait and ledger timeouts are date arithmetic.
service-kit within(ms): raw. agent-provider-native-runtime graces: raw.

agent-local-host
- broker requestTimeoutMs/timeoutMs: 0 = no limit by contract; socket sites throw on neg/NaN/Infinity; clearCrashedEndpoint (workspace-root-broker.ts:338) is raw; the sync bridge's Atomics.wait gets NaN, which waits without end, though its worker answers `refused`.
- bodyTimeoutMs (loopback-gui-server.ts:170,259-265): 0 = off by contract; socket setTimeout throws on neg/NaN/Infinity.
- startMs, noSpawnerMs: raw.

agent-cli
- subagentReadyTimeoutMs, brokerTimeoutMs: unchecked pass-through.
- mcp.callTimeoutMs/autoBackgroundMs settings (startup/mcp-settings.ts:69): integer >=0, no maximum.
- raw: headers-helper timeoutMs, statTimeoutMs, update-check timeoutMs, handoff idleMs, enrollment connect/step timeouts.
- credential lock timeoutMs: date arithmetic.
- guarded: hosted options, OpenRouter OAuth.

### Where
SDK, new: packages/agent-core/src/utils/timer-limit.ts and timer-limit.test.ts, exported from packages/agent-core/src/index.ts beside :178-181.
SDK, adopted first: agent-subagent-runner/src/child-process-subagent-runner.ts:192 (constructor) and :98-102 (doc); child-process-subagent-runner-result.ts:135-139 (drop the silent default for <=0); agent-core/src/services/execution-managed-liveness.ts:4 (use the shared constant).
Command line, at the pin move: agent-cli/src/product/runtime-context.ts:81-87 (hostLimitsOf), startup/cli-options-types.ts:41-50, desktop-host.ts:44, startup/openrouter-oauth.ts:114, startup/mcp-settings.ts:69 with :148; agent-local-host/src/key-holder.ts:99,267, runtime-process-launch.ts:25, workspace-root-broker.ts:394,1006 and workspace-root-broker-sync.ts:90 (private package on published pins, so it also waits).
Tests: subagent-runner child-process-subagent-runner.test.ts; agent-cli subagent-ready-limit-of-the-host.test.ts and broker-limit-of-the-host.test.ts.

### Change
THE ONE PLACE: agent-core. It is the foundation, platform-neutral and without @robota-sdk dependencies, and agent-tools, agent-executor, agent-subagent-runner, agent-framework, agent-mcp, agent-transport, agent-plugin, agent-provider, agent-session, agent-product and agent-ui-terminal already depend on it. No new edge is needed.

`export const LONGEST_TIMER_MS = 2 ** 31 - 1;`
`export function requireTimerLimit(option: string, ms: number): number` returns ms, or throws ConfigurationError: `${option} must be a whole number of milliseconds from 1 to 2147483647; received ${ms}`.

WHOLE vs FINITE: the brief proposes any finite number. I recommend whole numbers, because AbortSignal.timeout throws on a fraction under Node, and key-holder, roundtable-acp and organization-host already require integers. A value converted from seconds is rounded up before the check.

REFUSE vs CLAMP: recommend refusing. A clamp turns Infinity into 24.8 days without saying so and still needs a rule for NaN.

ZERO: the function refuses it. An option whose contract gives 0 a meaning (brokerTimeoutMs, bodyTimeoutMs, idleMs, agentMaxRuntimeMs) handles 0 before calling. For subagentReadyTimeoutMs/handshakeBudgetMs recommend refusing 0 too: 'thirty seconds, as at 0' is a silent substitution. The code comment at runner-result.ts:135 says a non-positive budget is not a way to opt out, and a refusal states that better. Drop 'as at 0' from cli-options-types.ts:47-48.

FIRST SDK PR: the function; handshakeBudgetMs checked in the ChildProcessSubagentRunner constructor, so nothing is spawned first; and Grep (next line).

COMMAND-LINE HALF, with the pin move: hostLimitsOf checks both limits under the host's own option names, with 0 allowed for brokerTimeoutMs only. resolveCliRuntimeContext and createCliRuntimeContext both go through it, so it is the single edge. Do not write a local copy in agent-cli now.

PACKAGES THAT CANNOT REACH agent-core without a new edge: agent-os, agent-remote-pairing, agent-roundtable, agent-roundtable-acp, agent-organization-host, agent-platform, service-kit. Do not add the edge. agent-roundtable-acp and agent-organization-host already refuse; agent-roundtable needs only the upper bound in its existing check at conversation.ts:999. The transport edge should check a value before giving it to agent-remote-pairing.

LATER SDK ADOPTIONS, one PR per package, options a caller really sets: agent-core egress timeoutMs, LocalExecutor timeout and hook timeouts; agent-mcp timeouts, callbackTimeoutMs and the upper bound in decode.ts:386; agent-framework idleGraceMs, shutdownTimeoutMs and git timeoutMs; agent-executor watchdog, process and schedule limits (keep 0 = none where that is the rule); agent-transport link and mesh limits; agent-plugin webhook timeout; ByteDance timeoutMs. The open line needs only its two named options, so record the rest instead of widening the PR.

### Tests
agent-core timer-limit.test.ts: a table of 0, -1, 1.5, NaN, Infinity and 2^31 throws with the option's name; 1 and 2^31-1 come back unchanged. Pure, follows a return value.
subagent-runner child-process-subagent-runner.test.ts: constructing with handshakeBudgetMs 0, NaN, Infinity or 2^31 throws and names it. Follows the synchronous throw. Existing cases use 300 and 2^31-1 and stay valid.
agent-cli, after the pin move: in the two *-limit-of-the-host tests, resolveCliRuntimeContext refuses each bad value by name; brokerTimeoutMs 0 is kept. Both follow the throw or return value.

### Risk
The SDK half (function, runner) is complete in itself as sdk-source and small; only the host option's own message needs the pin move. After the release but before the command line checks, a bad subagentReadyTimeoutMs is refused as `handshakeBudgetMs`, at runner construction: still fail-closed, less clear.
No Windows difference in the function. Refusing is what makes Bun and Node agree, since their AbortSignal.timeout differ above 2^31-1 and for fractions. Bun was measured on 1.3.11 only.
Replacing the default for 0 in handshakeBudgetMs changes a published contract; that fits the repository's no-compatibility rule and needs a changeset for agent-core (minor) and agent-subagent-runner.
Unknown without a run: whether a caller outside this repository passes 0.

## 2. 2. The doc comments of grepDeadlineMs say how long one search may run; the deadline covers the matching stage, not the file walk; and the Grep tool hands 0, a negative number, NaN and Infinity straight to a timer

- still true: yes
- needs release: sdk-source
- size: small

### Evidence
Walk outside the deadline: agent-tools/src/builtins/grep-tool.ts:129 awaits collectFiles and only then :136 constructs IsolatedGrepSearch, whose constructor arms the timer (isolated-grep-search.ts:223). The initial stat of the path is also outside. File reads ARE inside, since they carry the search's `over` signal, so the covered part is reading and matching.
Text that says otherwise: create-default-tools.ts:58, agent-product coding-pack.ts:52, agent-tools/docs/defaults.md:69. IGrepDeadlineOptions.deadlineMs (isolated-grep-search.ts:27-29) correctly says the worker of one search.
No validation anywhere on createCodingPack -> createDefaultTools -> createGrepTool. All five bad values end the search at once with reason 'timeout'.

### Where
agent-tools/src/builtins/grep-tool.ts:280 (createGrepTool); agent-tools/src/defaults/create-default-tools.ts:58-59 and the body at :71; agent-tools/src/builtins/isolated-grep-search.ts:26-30 (doc); agent-product/src/coding/coding-pack.ts:52-53 (doc); agent-tools/docs/defaults.md:69.
Tests: agent-tools/src/__tests__/grep-tool.test.ts:203, agent-tools/src/defaults/__tests__/create-default-tools.test.ts:171, agent-product/src/coding/__tests__/coding-pack.test.ts:163.

### Change
1. createGrepTool checks when the tool is made: `if (options.deadlineMs !== undefined) requireTimerLimit('deadlineMs', options.deadlineMs)`. Not in the IsolatedGrepSearch constructor: its worker is a field initializer, so a throw there would leave a started worker or Bun child behind, and the refusal would arrive as a failed tool call instead of a construction error.
2. createDefaultTools checks `grepDeadlineMs` under that name before building anything, also when a separate-filesystem sandbox withholds Grep. createCodingPack passes the same name through and needs no check.
3. Docs, all three places: 'Milliseconds one `Grep` search may spend reading and matching files before it fails with a timeout, from 1 to 2147483647. Listing the files comes before it and is not counted. Default: 2000.'

DECISION on the walk: put it under the deadline, or say that it is not. Recommend saying it. The walk already stops at a file cap (collected.truncated), and including it would make the default two seconds refuse searches in large trees that work today, by machine speed. A walk that hangs on a dead mount stays open; only collectFiles taking a signal would close it, which is a separate change.

No way to say 'no limit' is needed: 2^31-1 is about 24 days.

### Tests
grep-tool.test.ts: it.each over 0, -1, NaN, Infinity, 2^31: createGrepTool throws and names deadlineMs. Synchronous, no worker.
create-default-tools.test.ts: the same for grepDeadlineMs, plus one case with a separate-filesystem sandbox. coding-pack.test.ts: one case that the refusal names grepDeadlineMs.
The doc correction needs no test. If wanted, one case can show that the injected setTimer has not been called while the walk is held, but that needs a seam in collectFiles; not recommended.

### Risk
Low, and no platform difference: the check runs before a Worker (Node) or child (Bun) exists. Ship in the same PR as requireTimerLimit, because agent-tools imports it from agent-core. The peer range is workspace:^, so agent-core gets a minor changeset and the release must publish it first. The command line passes no grepDeadlineMs today, so nothing there changes. The pending changeset .changeset/search-deadline-of-the-default-tools.md says 'how long one Grep search may run'; correct that sentence in the same change.

## 3. 3. resolveCliRuntimeContext compares the host's limits with ===, so a host that passes NaN never gets its settled context back; Object.is closes it

- still true: yes
- needs release: no
- size: tiny

### Evidence
agent-cli/src/startup/product-bootstrap.ts:50-53. For productRuntime already carrying NaN, limits.brokerTimeoutMs === runtime.brokerTimeoutMs is false, so :56-62 returns a new frozen object at every call. The function is called again throughout a start (cli.ts:34, cli-core.ts:263 and :365, command-setup.ts:261, project-setup-routing.ts:66), each time producing a different object.

### Where
agent-cli/src/startup/product-bootstrap.ts:51-53. Tests: agent-cli/src/__tests__/subagent-ready-limit-of-the-host.test.ts:92 and broker-limit-of-the-host.test.ts:89.

### Change
Two defensible ways.
(a) Now: `Object.is(limits.brokerTimeoutMs, runtime.brokerTimeoutMs) && Object.is(limits.subagentReadyTimeoutMs, runtime.subagentReadyTimeoutMs)`.
(b) At the pin move: hostLimitsOf refuses NaN (line 1), so no context can carry it and this comparison is never reached with it.
Recommend (a) if this batch lands before the pin move, since it is two lines in one package; if the pin move is part of the same programme step, do only (b) and close this line with it. Do not keep a NaN identity case after (b): it would assert something that can no longer be built.

### Tests
In each *-limit-of-the-host file: resolve a context with the limit NaN, resolve again from { productRuntime: that context }, expect toBe the same object. It fails today and follows only a return value. With (b) these cases become refusal cases.

### Risk
Object.is(0, -0) is false, so a host that re-passes -0 over a stored 0 gets one new context, then settles; harmless. No platform difference. NaN stays useless as a limit until line 1's command-line half: the broker's socket.setTimeout throws on it.

## Overlaps
- Lines 1 and 2 share requireTimerLimit in agent-core: one SDK PR with agent-core, agent-tools, agent-subagent-runner and the doc text in agent-product.
- Lines 1 and 3 share the host limits of the command line: hostLimitsOf in product/runtime-context.ts, product-bootstrap.ts:50-53, and the two *-limit-of-the-host tests. Line 1's command-line half makes line 3 moot.
- Open lines of the same issue that add new host limits on this path should use the same check instead of handing values to a timer: the serve-mode handshakeTimeoutMs line (body line 16; it touches the same ICliHostLimits), openRegisteredOwnerLink/openRegisteredSpawnerLink timeoutMs (body line 81, which itself notes that 0 ends the opening at once), and the MCP start limit of composeMcpClientForStartup (body line 87).
- cli-options-types.ts:41-50 is touched by line 1 and by any of those new host options.

## Order
1. Command line, now: line 3 as Object.is with its two cases (tiny, independent). Skip it if the pin move is in the same step.
2. SDK PR: requireTimerLimit and LONGEST_TIMER_MS in agent-core with cases; managed-liveness uses the constant; createGrepTool, createDefaultTools and ChildProcessSubagentRunner adopt it; Grep doc text corrected (closes line 2 and the SDK half of line 1). Changesets: agent-core minor; agent-tools, agent-subagent-runner and agent-product patch, or the level the release owner sets.
3. Optional SDK follow-ups before the release, one package each, starting with the provider idle timeout and HTTP hook defects listed under `beside`.
4. Release and pin move. Then hostLimitsOf checks both host limits, the private agent-local-host replaces its two constants and checks its broker limits, OpenRouter OAuth uses the shared check, and mcp.callTimeoutMs gets its bounds.

## Found beside the lines
Verified by reading at the tip; timer behaviour was measured with a scratch script, the product paths themselves were not run.

1. A very long provider `timeout` fails every ordinary model call at once. execution-provider-call.ts:68-70 hands a value above 2^31-1 to setTimeout, so the idle timeout fires after about 1 ms, while managed runs clamp the same setting (execution-managed-liveness.ts:56). The settings schema has no bound (agent-framework config-types.ts:32,42). Smallest repair: the bound belongs in normalizeTimeoutMs, which both paths already call. SDK source.

2. An HTTP hook with a fractional timeout can always fail on Node. http-executor.ts:34-53 computes seconds * 1000 and gives it to AbortSignal.timeout, which refuses a fraction: 2.01 s becomes 2009.9999999999998 and throws. Measured on Node 22.23.5: 15 of the 1000 values from 0.01 to 10.00 s throw. The call sits inside the executor's try, so it surfaces as a hook error. Bun accepted the one fraction I tried. Round before the call. SDK source.

3. `mcp.callTimeoutMs` accepts 0 and values above 2^31-1 (agent-cli mcp-settings.ts:69 checks only integer >= 0). It becomes toolCallMs (mcp-client-composition.ts:112) and then the request timeout of every MCP tool call (agent-mcp connection.ts:481). By the timer rule both values should time out every call at once; the MCP client library's own handling of `timeout` was not read. 0 is meaningful only for autoBackgroundMs. Command line.

4. The `timeout` of an MCP server definition is accepted, documented (content/guide/mcp.md:98) and part of the identity hash (agent-mcp definition/identity.ts:94), but I found no code in agent-cli, agent-mcp, agent-framework or apps that applies it to a connection; the only readers are identity.ts and projection.ts:103.

5. A scheduled task with timeoutMs 0 has each firing killed at once (scheduled-task-runner.ts:340-351 tests `!== undefined`), while 0 means no limit for a process task (managed-shell-process-runner.ts:148).

6. requestWorkspaceRootBroker (agent-local-host workspace-root-broker.ts:1010-1022) opens the socket before socket.setTimeout validates the value. For a negative, NaN or infinite brokerTimeoutMs that call throws, the promise rejects, and the connected socket is left without an error listener and undestroyed. isReady then answers false, so the user sees 'could not be attached' instead of the bad limit. Checking the option first (line 1's private half) closes it.
