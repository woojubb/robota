# @robota-sdk/agent-framework

## 3.11.0
### Minor Changes

- Use a common subagent definition and tool argument resolver. Hosts can pass the requested settings scope to `resolveProviderSettingsWriteTarget`. A missing authorized store for that scope stops the write.

### Patch Changes

- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-os@3.5.1
  - @robota-sdk/agent-core@3.9.0
  - @robota-sdk/agent-roundtable@3.5.0
  - @robota-sdk/agent-tools@3.5.2
  - @robota-sdk/agent-executor@3.4.0
  - @robota-sdk/agent-session@3.9.0
  - @robota-sdk/agent-interface@3.9.0

## 3.10.0
### Minor Changes

- a45db4b: Provider setup rejects incompatible credentials before saving a profile. Settings flag existing incompatible keys without displaying their values. Replace the credential with a supported key or reference.

### Patch Changes

- Updated dependencies [de81413]
  - @robota-sdk/agent-core@3.8.0
  - @robota-sdk/agent-executor@3.3.2
  - @robota-sdk/agent-interface@3.8.1
  - @robota-sdk/agent-session@3.8.1
  - @robota-sdk/agent-tools@3.5.1

## 3.9.0
### Minor Changes

- b279f8c: Report the current turn or waiting state of live workspace conversations to drivers. Keep the question private to drivers attached to its session, including those who joined after it opened.
- 51ff8c2: Use `/agent status` to find parallel groups and review progress, results and retained Git worktrees in launch order. Distinct assignments can use `--isolation worktree`. Malformed batches fail before launch, and a partial launch keeps the jobs that started reachable.
- 2fe675c: Give confined shell commands and goal checks a private `TMPDIR` per session and remove it at shutdown. Linux keeps literal `/tmp` writes on a private mount per command. On macOS, use `"$TMPDIR"` instead of a shared folder. An explicit write grant can still name a shared folder. Hidden paths stay protected against reads, writes, moves and replacement.

### Patch Changes

- Updated dependencies [b279f8c]
- Updated dependencies [2fe675c]
  - @robota-sdk/agent-interface@3.8.0
  - @robota-sdk/agent-tools@3.5.0
  - @robota-sdk/agent-session@3.8.0
  - @robota-sdk/agent-executor@3.3.1

## 3.8.0
### Minor Changes

- 525acc4: A session that is shut down while an agent job works in a worktree of its own saves the worktree that is kept with the job's task, so a resumed session can say where the work is. The record was saved before the job had left its worktree, and only a warning in the log named it.
  
  `InteractiveSession.shutdown()` saves the record as before and once more when every such job has let go of its worktree and one is kept. A host that gives up on the shutdown between the two saves loses the name of the worktree and nothing else of the record. One that gives up before the first loses that save too, and with it the end of a turn that was still running can be missing.
- 47d27e1: A forked skill that a command runs stops with the session. `abort()` and `shutdown()` stop it as they stop a turn: it ends as interrupted, with an `interrupted` event, and a shutdown is over only once it has ended. Before, neither reached it, and it went on running tools and writing to the conversation after the session was shut down.
- 208cd1c: - Edit checkpoints kept in a directory of their own refuse a link anywhere under it, on every platform. Before, a linked directory was followed when a file behind it was read, written, replaced or listed, and on Windows a linked file was followed too.
  - The permission classifier no longer loses the git remotes of a repository when git takes more than two seconds. The host's `readGitRemotes` is given the cancellation of the call being judged and has no time limit of its own; a read that was cancelled is not remembered as "no remotes". A command the model runs is told of the cancellation of its tool call, so the check of a `/monitor` command stops with the turn.
  - `scriptedSession` leaves no temporary workspace behind when it refuses its options or cannot start.
- d1fe4c6: An edit checkpoint store given a clock (`now`) also bounds the reclamation of abandoned turn directories by it, where only the dates of its checkpoints followed it before. A store without one behaves as it did.
- e4ddeeb: Four limits of this package are refused where they are given when a timer cannot hold them: each takes a whole number of milliseconds from 1 to 2147483647. `Infinity` or a longer number used to end the wait after one millisecond.
  
  - `idleGraceMs` of `SessionPool`, and `pool.idleGraceMs` of `startRuntimeHost`, which refuses it before it builds a session. Zero is refused too.
  - `timeoutMs` of a `createGitProcess` run. The run rejects before git is started. Zero, a negative number and `NaN` used to run git without a limit; leave the option out for two minutes.
  - `toolCallHandoff.thresholdMs`, when the session is built. For no handoff, give no policy.
  - `timeout` of the `BackgroundProcess` tool, which answers with an error that names it. Zero still sets no limit, and the tool's description says so now.
- f25d66a: `resolveGitBranchFromNodeHost` takes an optional `{ ceiling }`: moving up from the working directory, the search for a repository looks neither in that directory nor above it, as git treats `GIT_CEILING_DIRECTORIES`.
- 4dbef87: A git run of `createGitProcess` that is stopped by its timeout, an abort or the output cap settles only after git has exited, so whoever goes by the outcome finds no git that still writes or holds the repository. What git started, such as a hook, ends with it on Windows and in secure mode. A git that ignores the signal is killed after the grace, and an executable the system refuses at once is reported as `not-found` instead of thrown.
- 391d531: `Session.shutdown()` and `whenBackgroundHooksSettled()` wait for every hook fired for the session without being awaited, whichever package fires it: `SubagentStart`, `SubagentStop`, `WorktreeCreate`, `WorktreeRemove`, and the hooks of a subagent or fork that runs in the same process. Before, they knew only the hooks the session fired itself, and the others could still run after the shutdown. `agent-core` exports the owner, `BackgroundHooks`, and `Session` accepts one as `backgroundHooks`. The options of `createWorktreeSubagentRunner` state `trackBackgroundHook`, which hands its hooks to that owner.
- b6d55d0: Leaving a session has one bound and an outcome. `shutdownSessionBounded(session, message, { reason, startTimer })` is exported with its one limit, `RUNTIME_SHUTDOWN_TIMEOUT_MS`. It waits for the session's shutdown, ends the session's claim on its record in every case, and resolves with `finished`, `left` (the bound ended first) or `failed` (with the error) for the caller to say; before, a session left behind or a shutdown that failed was dropped without a word.
  
  `startRuntimeHost` accepts `shutdown`, which shuts down the host's own session and every session of its pool, so a host can say what became of each.
  
  `SessionSlot.replace`, the options of the `SessionSlot` constructor and `ISessionSlotOptions` are removed. Use `moveTo(next)` and then `shutdownSessionBounded` on the session it left.
- e0b52c8: The identity of a workspace takes one git process instead of two, and on Windows that process opens no console window. A session asks for it about a hundred times while it starts. A background session has no console on Windows, so there each git opened one: a start in a trusted repository could run out of its time. A worktree in a folder whose name ends in a space no longer gets the identity, and so the trust, of a worktree of the same repository beside it that is named the same without the space; a separate repository there no longer gets that folder as its root. A folder whose path contains a line break has no identity, since git does not tell where such a path ends.
- d9612e0: `InteractiveSession.shutdown()` resolves only once the running turn has ended with everything that finalizes it, so the saved record holds the whole turn and nothing of it writes to the workspace any more. A submission that is still being admitted when the shutdown begins is refused. A listener that throws while a turn is finalized no longer leaves the session held: the turn's handle rejects and the session goes on.
  
  `abort()` and `shutdown()` stop a turn in any part of it: one stopped while its prompt is prepared ends as interrupted without a model call instead of failing, and one stopped after its model run no longer starts its goal's checks.
  
  `ScriptedSessionHarness.submit()` and `submitPeer()` answer with the turn they submitted, not with the next turn that ends.
- 33cff77: A workspace trust grant given right after `git init` is kept. The key a grant is stored under took the repository's birth time only once its `.git` directory had changed in a later tick of the file system's clock, so on a file system with coarse times (ext4) an early grant was recorded under another key and dropped by the next change. The key now has one form for the life of the directory. A grant recorded under the other form asks for trust once more.

### Patch Changes

- dbebc3e: The memory events of a candidate the policy refuses hold nothing made from its text. Before, `memory_candidate_extracted` could carry the first word of a text refused as a secret as its topic, and both events an id made by hashing that text. They now name only the candidate type and the reason.
- 496b355: An SDK package installs the other `@robota-sdk` packages it needs at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.
  
  None of them is left to install as a peer: `agent-interface`, `agent-mcp` and `agent-tools` bring `agent-core`, `agent-roundtable-robota` brings `agent-core` and `agent-session`, and `agent-transport` brings `agent-keyring` and `agent-remote-pairing`.
  
  An application that names several SDK packages itself takes versions that agree on every SDK package they share, as the latest versions of all of them do, and saves them exactly. When the versions are mixed, a second copy of a package is installed, which `npm ls` shows.
- Updated dependencies [2d76a9d]
- Updated dependencies [3708047]
- Updated dependencies [2b4fc6c]
- Updated dependencies [b8621df]
- Updated dependencies [713468b]
- Updated dependencies [d744106]
- Updated dependencies [a2bbe73]
- Updated dependencies [46eb80b]
- Updated dependencies [a9002fa]
- Updated dependencies [e68a562]
- Updated dependencies [0cd8c5a]
- Updated dependencies [71498bc]
- Updated dependencies [cee8b0a]
- Updated dependencies [1d1cc45]
- Updated dependencies [98ed250]
- Updated dependencies [914af60]
- Updated dependencies [f66e8de]
- Updated dependencies [391d531]
- Updated dependencies [f1ac334]
- Updated dependencies [450a64f]
- Updated dependencies [496b355]
- Updated dependencies [7ba880d]
- Updated dependencies [f1c6efb]
- Updated dependencies [835be53]
- Updated dependencies [1f88133]
- Updated dependencies [2fa3f94]
  - @robota-sdk/agent-executor@3.3.0
  - @robota-sdk/agent-core@3.7.0
  - @robota-sdk/agent-os@3.5.0
  - @robota-sdk/agent-session@3.7.0
  - @robota-sdk/agent-interface@3.7.0
  - @robota-sdk/agent-tools@3.4.0

## 3.7.0
### Minor Changes

- 22e5c42: A project's session writer markers and checkpoint writer leases are files their holder keeps locked, from `@robota-sdk/agent-os/node-lock`. A project session or a checkpoint turn whose process was killed is free at once, a holder that runs is never displaced, and a forced release of a record that is being replaced is refused instead of answered with "busy".
  
  No lock file is kept beside a marker any more: `claims/<id>.guard` and `.writer/active.guard` are no longer written, a released lease leaves its `.writer` directory empty, and a deleted project session leaves nothing in `claims`. A sealing migration leaves a record whose writer is alive or unknown and seals one whose writer is gone.
  
  A writer marker an earlier version left reads as unknown: its session or checkpoint turn stays refused until the marker is released by force or removed by hand.

### Patch Changes

- 00eb823: A turn that ends in a provider error records what its answered calls spent, with the call that failed counted as an unpriced part of the cost, so usage reports and a goal's result no longer read a paid run as free. The session emits that turn's `error` once its record is complete, as it does `complete` and `interrupted`.
- d135313: When a model fallback chain compacts a conversation, it passes over a model that accepts less input than the primary, even when that model's context window is as large.
- 1544074: The `error_code` of a failed headless JSON result says what failed instead of what words the message holds. A provider call that failed is `api_error`: refused, overloaded, rate limited, failed on the server, dropped or ended by the idle timeout. A setup no call can be made with, whatever keeps the session from starting, is `config_error`, and a failed tool or execution stays `tool_error`.
- Updated dependencies [05a1a80]
- Updated dependencies [c9c8693]
- Updated dependencies [22591e6]
- Updated dependencies [98e3f50]
- Updated dependencies [d135313]
- Updated dependencies [ddf842e]
  - @robota-sdk/agent-core@3.6.0
  - @robota-sdk/agent-interface@3.6.0
  - @robota-sdk/agent-os@3.4.0
  - @robota-sdk/agent-session@3.6.0
  - @robota-sdk/agent-roundtable@3.4.1

## 3.6.0
### Minor Changes

- 9b40ce9: A goal's verification and pull request no longer use git settings the agent changed. git runs programs its settings name, such as a clean filter, and the host runs git outside the sandbox. The settings the repository, and each one inside it, had when the goal started are saved with the goal as digests. When one was added, changed or removed, the goal does not end satisfied, nothing is pushed, and the message names the setting. A goal that is continued later is held to the same settings. Common settings that name neither a program nor a place, such as `user.name` or `pull.rebase`, may change, and so may the person's own settings outside the repository. The host runs no hook of the repository. A goal with requirements now needs git 2.26 or newer. A host with its own `IGoalCheckPort` has to follow its contract: `readSource(signal, settings?)` always returns a reading, without `source` where there is no repository or no commit yet. The reading's own `settings` are the ones it was read with; the `settings` passed in are the ones the goal started with, and `readSource` throws, before git uses them, when the repository's are no longer those.

### Patch Changes

- 03307e9: An autonomous goal turn counts as progress only when a tool call other than the goal report started. A turn whose calls were all refused (by a permission rule or a hook, unknown tool, invalid arguments or skipped) now counts toward the no-progress limit, so a goal stops with `no-progress` instead of running to its iteration limit. A call that started and then failed (a timeout, a signal, an error it reported or threw, or a body that completed with no result) is still progress. `IToolSummary.outcome` gains `'failed'` for such a call: `'executed'` is a call that succeeded, `'not-executed'` one that never started. Only a report that succeeded can satisfy a goal.
- b2f46e5: `ScriptedSessionHarness` in `@robota-sdk/agent-framework/testing` gains `requestTools`, the tool schemas each provider request carried, as the provider was sent them. A test can now check the tool text a request received after a sandbox or settings change.
- Updated dependencies [70b529b]
- Updated dependencies [9b40ce9]
- Updated dependencies [03307e9]
- Updated dependencies [b1e12ed]
- Updated dependencies [ce0b15f]
- Updated dependencies [429592d]
  - @robota-sdk/agent-core@3.5.1
  - @robota-sdk/agent-interface@3.5.1
  - @robota-sdk/agent-session@3.5.1
  - @robota-sdk/agent-tools@3.3.5

## 3.5.0
### Minor Changes

- afeec4f: A goal can carry requirements: `setGoal(objective, { requirements: { checks, commit } })`. When the agent reports the goal satisfied, the host runs the checks as the session's own shell commands run, on one unchanged source, and only a pass ends the goal; a failure goes back to the agent as the next iteration. The goal state keeps the requirements, the starting source and the latest verification.
  
  Headless goal runs report one result that is a success only for a satisfied goal: an interrupted, refused or failed run no longer hangs or exits 0, JSON output is JSON only and carries the goal state and the last reply, `continueGoal` goes on with an unfinished goal, and `onEnded` lets a product add to the result. A turn left from an earlier goal no longer advances a new one, and how a goal ended stays in the record when its session is resumed.
  
  `buildGoalStartPrompt` takes the goal instead of its objective. The unused `planSelfHostingVerification` and `transitionSelfHostingLoop` are removed.

### Patch Changes

- bd7faba: Require a successful tool execution receipt before a goal completion report can satisfy a goal, including when providers reuse tool call IDs across rounds.
- Updated dependencies [bd7faba]
- Updated dependencies [afeec4f]
- Updated dependencies [afeec4f]
- Updated dependencies [11fdf9a]
  - @robota-sdk/agent-interface@3.5.0
  - @robota-sdk/agent-session@3.5.0
  - @robota-sdk/agent-tools@3.3.4

## 3.4.0
### Minor Changes

- be9b990: A delegated run reports its spend to its parent. The agent background-task result gains `spendByModel`, the run's settled provider calls folded by the model that answered with core's fold. The in-process runner and the child-process worker collect their session's calls through `onProviderCall` (now accepted by `createSubagentSession`), and the parent records the child's usage observation with one share per model and the folded cost, so a child's billed calls stay billed and its unpriced calls are counted as calls instead of one unpriced run. The framework exports `createChildSpendCollector` and `createSubagentSession` accepts `onProviderCall`. The session record decoder accepts the new result member.
- 403330d: A context state can say that no window is known. `IContextWindowState.maxTokens`, `usedPercentage` and `remainingPercentage` become optional and are stated together or not at all; `IUsageSnapshot.contextMaxTokens` and `contextUsedPercentage` likewise, and the wire compaction event's `beforeUsedPercentage` and `afterUsedPercentage` are optional. Readers of these members must handle their absence. The session log codec and the personal-usage decoder accept the share all present or all absent and report anything else. A side request and a source-attributed usage summary no longer record a zero maximum, and `/context`, `/compact`, the terminal status bar and usage summary, and the web status control print the used tokens alone when there is no maximum.
- 2eb6bee: A provider definition declares its execution kind and, through `credentialRequirement.held`, that its profile names where the secret lives and never holds its text. `createProviderFromConfig` refuses a provider whose kind differs from the declaration, so a managed-run definition must declare `executionKind: 'managed-run'`, and refuses a profile that holds the secret text. The profile write and the settings check refuse plaintext for such a definition, and the setup prompt asks for an environment reference as it does under an organization policy. `credentialMustBeReference` answers that one question for every caller.
- a425bdf: Effort is read from the serving provider when asked. `Session` and the framework's `ICommandSessionModel` expose `getModelEffortCapability()`, the effort levels the provider declares for the active model. `/effort` reads that capability and the session's selection when it runs, so its choices follow `/model`, a level the model lacks is refused with the supported list, and a model with no effort entry reports that it has no effort levels. `createEffortCommandModule()` takes no capability.
  
  `@robota-sdk/agent-framework` removes `resolveModelEffort`, `IModelEffortResolution`, `IModelEffortInputs`, `TEffortDisposition`, `TEffortSource`, `ICommandEffortAdapter` and `ICommandHostAdapters.effort`. The headless runner and channel option `effortResolution` becomes `reportEffort`, which reports the session's effort resolved by its provider. The CLI folds its own effort sources and no longer imports the framework resolver.
- 93e2d49: The session title, the advisor and the auto-mode classifier ask through the session's side-call port, and the session records each side call from its observation as one pair of usage records, priced from what the route reported (a charge the advisor's route states is recorded as the cost). Changed: `generateSessionName(provider, firstMessage, options)` is now `generateSessionName(sideCall, provider, firstMessage, options)`; `createModelPermissionClassifier(provider, options)` is now `createModelPermissionClassifier(options)`; `IAdvisorConsultRequest.recordUsage` and `IAdvisorSessionAccess.recordUsage` are now `sideCall`; `sessionAdvisorAccess` takes no usage callback. Removed: the `onUsageRecorded` option of `createSession` and `InteractiveSession`, and the title's own usage pricing. Usage the advisor reports is now counted only when its adapter attested it.
- 904c8bb: The neutral layers name no model and invent no provider. `ISessionOptions.model` is required (and so is `SessionHostOptions.model` of `agent-roundtable-robota`, which is derived from it): a `Session` built without one throws instead of sending a Claude model name to whichever provider it holds. The settings loader resolves no provider when no profile is current and no model when the profile names none (`IResolvedConfig.provider` and its `model` are optional), and `createSession`, `createQuery` and the runtimes built on them fail by name when neither the `model` option nor the settings name one. `createProgrammaticAgent` and `createInteractiveRuntime` gain a `model` option, and the scripted test harness names its own scripted model.
  
  Short model names in an agent definition are injected, not built in. `createSubagentSession` loses its Anthropic `sonnet`/`haiku`/`opus` table and resolves a definition's model through the new `modelAliases` option, a map keyed by provider name (`TModelAliases`) threaded through session assembly, the agent tool's dependencies and `ISubagentWorkerComposition` of `agent-subagent-runner`. A name the map defines only for other providers is refused by name, and with no map a name is sent as written. `IInProcessSubagentRunnerDeps` gains a required `model`: the model the parent session runs on, which child-process subagents are started with.
- 6421668: A cost and a call's usage are each one value in the record contracts. `TUsageCost` (a status of `billed`, `estimated` or `unknown`, the amount in whole micro-USD, and how many parts were left unpriced) replaces `costStatus` and `costUsd` on `IUsageSnapshot` and `IUsageModelShare`, and `costUsd`, `costStatus`, `costExact` and `unpricedTurns` on the per-source report and the personal-usage totals and dimensions. `IProviderCallTraceEntry` carries `usage` (`TUsageCallUsage`) and `cost` in place of `usageProvenance`, the token counts, `billedCostUsd` and `estimatedCostUsd`. A turn's cost is the fold of its calls' costs: the sum of the priced calls with the number left out, no longer withheld when one call is unpriced, and `billed` when every priced call was billed. The analytics reducers read every stored cost and usage through core's readers, so a malformed stored cost is an unknown one in each of them, and they print the status beside the amount. Provider-call spans carry `agent.cost.status` and the billed or estimated amount, the same live and stored, in place of `agent.cost.provenance`. The personal-usage dashboard no longer shows a sub-cent total as zero. Core's `readCallUsage` never upgrades a stored value that says `partial`.
- ea77d8a: A session's provider and its execution value are one type, `TSessionProviderOptions`, at every layer that carries them: `provider` beside an optional `execution` of `{ journals, providerOwnership }`, or a managed provider beside a required `execution` of `{ journals, providerOwnership, helperProvider }`. A managed provider without journals, or a helper beside a model-step provider, no longer compiles.
  
  The per-layer fields `executionJournals`, `helperProvider` and `providerOwnership` are removed from `IInteractiveSessionStandardOptions`, `IInteractiveSessionInjectedOptions`, `ICreateSessionOptions`, `IHeadlessInteractionChannelOptions`, `IRenderOptions` and `ITuiInteractionChannelOptions`; pass them as `execution.journals`, `execution.helperProvider` and `execution.providerOwnership`. `ICreateSessionOptions.journalSource` is replaced by `execution.journals` and `assertJournalWriter`, and `createSession` refuses a managed provider without journals, a helper beside a model-step provider, and journals without the writer proof, each with the reason. The framework exports `sessionProviderOptions` to carry the two fields from one options object to the next by reference.
  
  `assembleProduct` no longer fills in the product's own provider for a standard session whose options name none.
- 409f7ae: A usage observation is the only stored usage record. A turn, each call a session makes beside its turns (a title, advice, a permission verdict, a compaction) and each child run is one observation, named by its source; the session no longer writes `usage-summary`. `IUsageSource.scope` `side` replaces `tool`, `IUsageSnapshot.source` is removed, `IUsageObservation.turnId` is optional (present for a turn and for a unit that ran inside one), and `IPersonalUsageCoverage.invalidObservations` replaces `legacyObservations`. A stored usage entry that does not decode, or is in a shape the session no longer writes, is counted as invalid and adds nothing; it is never read through a second path. `agent-session-analytics` reads usage through `decodeUsageObservation` and `decodeProviderCallTrace`, takes a turn's observation as the timeline boundary, and no longer matches a turn's observation to a summary by content. `agent-framework` removes `getSessionUsage`, `ISessionUsageRecord` and the session role's `getSessionTokenUsage` (and `agent-session` its `getSessionTokenUsage`), adds `onProviderCall` to the interactive session options for a host that meters, and adds `getFullHistory` to the command host's session access. `/cost` composes the per-source usage reducer over the session's recorded history, so it and the usage report give the same totals, lists a side call under its own source, and says how many parts could not be priced; `agent-product` now depends on `agent-session-analytics`. The terminal prints one usage line per turn from its observation and none for a side call, and the usage dashboard says how many usage records could not be read.
- 6171f8e: A turn's tokens, cost and per-model shares fold from the provider calls the session reports (`foldCalls`, `foldCallsByModel`), keyed by call ID, so a managed provider's turn counts through its native requests. The turn states a cost only when no call is unpriced, and the flat `provider-call-trace` history entry is projected from the same observation. `createSession` accepts `onProviderCall`. A turn with no provider call reports no usage.
- 8be37ac: The `/cost budget` subcommand and the monthly figure behind it are removed, since nothing enforced the figure. `agent-framework` no longer exports `ICommandCostBudget` or `ICommandCostBudgetAdapter`, and `ICommandHostAdapters` no longer has `costBudget`. `/cost` takes no arguments and answers any argument with its usage.
- b116aa0: Every layer asks the provider's capability statement instead of probing its kind. The SDK packages no longer raise `ManagedRunUnavailableError` or `ManagedHelperProviderError`; they remain exported only for packages still built against published pins. A refusal is the `ExecutionCapabilityError` that names the capability and the use (`modelRequests` for a helper, subagent, fallback model, title, model-backed hook or pre-built session; `compaction`; `reconfiguration`; `requestOptions`). The managed option rules (`assertManagedOptions`, `TManagedOptionRule`, `TManagedOptionTable`) are exported so a host holds its own table. The Session keeps a table over its per-turn run options and refuses by the option's own name (`ephemeralSystemContext`, `peerTurn`, `toolChoice`, `traceContext`) before the core is reached. A provider without compaction gets a tracker with the trigger off, and a numeric auto-compact threshold for it is refused. A provider or model change the provider's reconfiguration does not allow is refused with the reason and the conversation continues, where it used to end the live continuation without a word; `applyModelOptions` refuses effort, temperature and output limits by `requestOptions`. The interactive session closes a provider the Session refused. `getExecutionCapabilities()` joins the command session identity port and `switchProvider(profileName)` joins the command host's session access (`InteractiveSession.switchProvider` is public). `/model` to another profile and `/provider switch|edit` now perform the swap themselves instead of returning a `provider-hot-swap` host action, and write the previous settings back when the Session refuses, so a refused change persists nothing. The roundtable adapter refuses a provider without `requestOptions` as an unmetered caller.
- aee76c3: The session plans against the window its provider declares. `ContextWindowTracker` takes a reader of the window and loses `setModel`; the session reads the host's `contextMaxTokens`, else what the provider it holds states for the active model, so a model switch or a provider swap is followed, and forwards `contextMaxTokens` to the agent so core plans against the same number. A model nobody states a window for reports usage without a maximum and never compacts automatically. `createSession` and the interactive session options accept `contextMaxTokens`. `FallbackProvider` answers `modelLimits` and `modelPrice` for the model serving the run's route, applies the context-window check to a fallback when the chain reaches it using the windows the instances declare, and loses `contextWindowOf`. `IAdvisorTarget` loses `contextWindow`; the advisor sizes its request from its target's own declared window and declines by name when there is none.
- d0da9a8: A Session holds its own journal. A managed provider is built with `executionJournal` (the conversation's journal and the proof this process may write it) and a Session without one is refused with the reason; `Session.run` then routes a managed turn itself, refuses behind unfinished executions, seals each execution when the turn settles and offers `refreshUnresolvedExecutions` and `abandonUnresolvedExecutions`. Emptying the conversation retires the saved native position and restoring keeps it, `Session.getExecutionProvider` is the one provider accessor and `runRecoverable` refuses a managed provider.
  
  Removed from `@robota-sdk/agent-session`: `runJournaledTurn`, `abandonUnresolvedExecutions` and `revokeSessionManagedRestart` as functions, `IJournaledSessionRunOptions`, `retireRestartPosition`, `sealRestartPosition`, the `helperProvider` and `permissionClassifierFromHelper` session options, `Session.getProvider`, `Session.getHelperProvider`, `Session.holdUnresolvedExecutions` and `Session.releaseUnresolvedExecutions`, and the `managedRestartHost` and `sealManagedCheckpoint` run options. The framework keeps the helper provider, builds the classifier and the title route from it, and hands the Session its journal.
- 62de6ba: The session status snapshot carries `capabilities`, what the session's provider lets the host do, read from the live provider each time. The member is required: the wire decoder refuses a `session_status` frame without it or with it malformed, so a newer client cannot attach to an older daemon.

### Patch Changes

- bdf4381: A provider states what it lets the host do in one place. `executionCapabilities(provider)` answers `IExecutionCapabilities` (model requests, request options, reply streaming, compaction, reconfiguration, parked approvals, and `continuation`: `history`, `none`, `live` or `restartable`); `isExecutionCapabilities` recognises it after it crosses the wire; `requireCapability` and `modelStepProvider` refuse with the new `ExecutionCapabilityError`, which names the capability and the use. `ManagedProtocolError` and `ManagedTurnRefusedError` join it as execution control errors, so a refusal raised inside a tool body ends the run instead of becoming a tool failure. A managed run refuses each run option, agent setting and default-model setting its provider cannot honour by the option's own name, from option tables that must list every key. `IModelStepProvider` and `TDiscriminatedExecutionProvider` are removed; the provider slot is `TExecutionProvider`. A session no longer hands a managed provider a reply-streaming callback it cannot feed.
- 9772c58: Preserve recorded provider cost estimates and explicit unknown costs in live prompt traces so consumers can use the executing provider's pricing decision.
- 8c18842: A managed run is bounded like a model call. The configured provider timeout is the run's idle bound: the host restarts it on a new `activity` event, a usage report or a reasoning delta, and stands it still while a tool batch or approval is in the host's hands. A run still pending `stopWithinMs` after the host's abort is ended as a failure and its port is closed. A configured provider timeout now reaches a managed session instead of being dropped.
- 0253725: The model list leaves out a model its catalog marks unavailable and carries a preview or deprecated lifecycle on the offered model. The `/model` picker and listing and the web model menus show it as a tag after the label. The profile's own configured model always stays listed.
- 0f0272c: Carry verified route-specific list-price estimates into session cost.
- 0021fbf: A host can give sessions an optional `sessionActivity` admission. Every start of model work holds a permit from before it starts until it has fully settled; a start a person or client asks for fails clearly while the host refuses permits, and a wake, loop or goal iteration the session starts on its own is held untouched and runs once the host reopens. A runtime passes the admission to every session it builds. A session and a session pool can checkpoint their records durably, and refuse unless every session confirms the flush.
- 073bb9f: Core adds the settled-call value kit (`readCallUsage`, `foldCosts`, `estimateCallCost`, the token-count and micro-USD checks, and the telemetry label and ID checks). A provider call whose total or cache counts disagree with its parts is now `partial` wherever core reads its usage, instead of losing its counts on the completion event or silently dropping its cache counts. The framework no longer sums a stored session cost that is negative or not finite.
- Updated dependencies [be9b990]
- Updated dependencies [403330d]
- Updated dependencies [31f81c8]
- Updated dependencies [9bb5735]
- Updated dependencies [4e30f66]
- Updated dependencies [2eb6bee]
- Updated dependencies [8d30918]
- Updated dependencies [1da535b]
- Updated dependencies [837e5b1]
- Updated dependencies [a7c7a06]
- Updated dependencies [a425bdf]
- Updated dependencies [bdf4381]
- Updated dependencies [763c1d1]
- Updated dependencies [9ef73d1]
- Updated dependencies [2a6dd53]
- Updated dependencies [71d27f3]
- Updated dependencies [22c001c]
- Updated dependencies [8c18842]
- Updated dependencies [d143817]
- Updated dependencies [0253725]
- Updated dependencies [904c8bb]
- Updated dependencies [262abd6]
- Updated dependencies [6421668]
- Updated dependencies [93e2d49]
- Updated dependencies [2603e05]
- Updated dependencies [409f7ae]
- Updated dependencies [f26dadb]
- Updated dependencies [ae4f3fe]
- Updated dependencies [74e7c11]
- Updated dependencies [6171f8e]
- Updated dependencies [6171f8e]
- Updated dependencies [0253725]
- Updated dependencies [2fb094c]
- Updated dependencies [f56a304]
- Updated dependencies [fef4f94]
- Updated dependencies [9b6be09]
- Updated dependencies [95e7fa9]
- Updated dependencies [a0779ff]
- Updated dependencies [883d1bd]
- Updated dependencies [0f0272c]
- Updated dependencies [37709a4]
- Updated dependencies [b116aa0]
- Updated dependencies [d1b5e3f]
- Updated dependencies [0021fbf]
- Updated dependencies [0021fbf]
- Updated dependencies [aee76c3]
- Updated dependencies [d0da9a8]
- Updated dependencies [93e2d49]
- Updated dependencies [78a49ef]
- Updated dependencies [073bb9f]
- Updated dependencies [62de6ba]
- Updated dependencies [488ecc3]
  - @robota-sdk/agent-interface@3.4.0
  - @robota-sdk/agent-session@3.4.0
  - @robota-sdk/agent-core@3.4.0
  - @robota-sdk/agent-roundtable@3.4.0

## 3.3.9
### Patch Changes

- 741a200: The session cost command preserves an explicitly unknown turn cost. It no longer estimates that turn from aggregate input and output counts without a verified per-request split.
- f7ba655: Allow an opted-in managed provider to attach to a verified saved position under the session's writer claim. Retire the position before later work or a workspace rewind.
- 56e764d: Record charges from the official OpenRouter Chat Completions endpoint once per request, including streamed turns and non-streamed session titles. Provider-call traces and usage exports distinguish reported billing from list-price estimates, including verified zero charges.
- 797fa10: Include automatically generated session titles in session token and cost totals when the provider attests the usage. Report Session title separately with its provider and model. Cost remains unknown when the model has no registered price.
- Updated dependencies [f7ba655]
- Updated dependencies [6e8159d]
- Updated dependencies [56e764d]
- Updated dependencies [b03404f]
  - @robota-sdk/agent-core@3.3.6
  - @robota-sdk/agent-session@3.3.2
  - @robota-sdk/agent-interface@3.3.5

## 3.3.8
### Patch Changes

- c9d727e: Model prices now come from a registry that each provider fills for its own models. `MODEL_PRICES` remains a deprecated view of the registry for existing SDK consumers. Claude, OpenAI and Gemini register their list prices when a provider or definition is created. Models without a registered price have no estimated cost. A model with prompt-length pricing (Haiku 5.5) is priced per request. `/cost` leaves its turn unpriced when only turn totals are available.
- b1be823: The headless channel and the terminal UI accept a managed-run provider together with the durable execution journal its turns are recorded in and the model-step helper provider for its side requests, and pass both to the session they build, as the served runtime host already did. A host can now run a managed provider in print mode and in the interactive terminal.
- c9d727e: Costs now price prompt-cache reads and writes at the rates each provider registers, and a part of the prompt with no declared cache rate bills at the input rate. Usage carries the cache write count beside the read count through the provider call, the session observation and the persisted trace. Gemini usage now counts thinking tokens as output, so those calls are priced instead of rejected, and reports cached prompt tokens as cache reads. These packages ship together.
- Updated dependencies [c9d727e]
- Updated dependencies [ecdf682]
- Updated dependencies [b1be823]
- Updated dependencies [b1be823]
- Updated dependencies [daf9fbd]
- Updated dependencies [c9d727e]
  - @robota-sdk/agent-core@3.3.5
  - @robota-sdk/agent-session@3.3.1
  - @robota-sdk/agent-interface@3.3.4

## 3.3.7
### Patch Changes

- 147e339: Deleting the session a client is on no longer tries to move that client to a saved session whose writer claim another process, another store instance or a child it is lent to holds, so the delete moves to the next free session or starts a fresh one instead of failing with `has_writer`.
- 91548d1: A session built on a managed provider isolates the host's helper requests from it. `createSession` accepts a managed execution provider together with an explicit model-step `helperProvider` (a managed one is refused with `ManagedHelperProviderError`; none is ever inferred from environment variables or defaults) and omits the provider timeout the managed run refuses. A managed provider may declare `isolatesHelperRequests`; only then, and only with a classifier built from the helper, does `auto` mode run, and otherwise it is refused with a message naming what to configure. Session naming uses the helper or leaves the session unnamed with one visible notice instead of failing silently. Compaction under a managed provider is refused with a reason and does not end continuation.
- b9a02ec: Managed turns can be journaled durably and recovered safely. `@robota-sdk/agent-session` adds `runJournaledTurn` (a managed turn through an `ISessionExecutionJournal`, sealed when it settles, refused behind an unresolved execution) and `abandonUnresolvedExecutions` (seals an unfinished execution as abandoned, so it can never be resumed, and reports what may already have happened outside), plus `Session.holdUnresolvedExecutions` / `releaseUnresolvedExecutions` for a crash the session's own history cannot show. `@robota-sdk/agent-framework`'s interactive session accepts a managed `provider`, an explicit `helperProvider` and an `executionJournals` store: a managed turn runs through the journal, a model-step turn is unchanged, unfinished executions found at start refuse input, and every code rewind ends the managed continuation. It gains `abandonUnresolvedExecutions()` on the command host and the `ABANDON_EXECUTION_COMMAND_DESCRIPTION` constant. `@robota-sdk/agent-product` adds the user-only `/abandon-execution` command, never offered to the model.
- 452a7cc: A served runtime's "New session" no longer lands a client on an empty saved session whose writer claim another process, another store instance or a child it is lent to holds, so it starts a fresh session instead of refusing with `has_writer`.
- 816a38c: A saved or live conversation can have matched text replaced while keeping every message, id and tool-call pairing: `redactSessionRecord` and `persistSessionRedaction` redact a stored record (refusing one another writer holds, one with a pending execution, or one that cannot be read), and an idle `InteractiveSession` redacts itself in memory and on disk and emits `history_rewritten`.
- Updated dependencies [1ce4329]
- Updated dependencies [91548d1]
- Updated dependencies [4df38ca]
- Updated dependencies [b9a02ec]
- Updated dependencies [9d2777d]
- Updated dependencies [7e88f38]
- Updated dependencies [4f4c0ca]
- Updated dependencies [816a38c]
- Updated dependencies [b00bd8f]
- Updated dependencies [4c10293]
- Updated dependencies [e221ebc]
- Updated dependencies [1b2c8b6]
- Updated dependencies [0252ad0]
- Updated dependencies [8aa2e4b]
- Updated dependencies [5aa99c6]
- Updated dependencies [6dd87cb]
- Updated dependencies [1ce4329]
- Updated dependencies [f57874b]
- Updated dependencies [a9d1131]
  - @robota-sdk/agent-core@3.3.4
  - @robota-sdk/agent-session@3.3.0
  - @robota-sdk/agent-os@3.3.3
  - @robota-sdk/agent-tools@3.3.3
  - @robota-sdk/agent-interface@3.3.3
  - @robota-sdk/agent-roundtable@3.3.0

## 3.3.6
### Patch Changes

- 386def1: A product can now contribute prompt sections of its own with `productSections`, a list of `{ id, title?, content }` entries accepted by `createSession`, `InteractiveSession` and the headless channel. They are composed in list order just above a preset's own system prompt and below an output style, rendered as bare content when untitled and under a heading when titled, and listed in the prompt manifest and `harnessVersion` with the `product` source. Unlike `presetSystemPrompt`, which a live preset switch replaces, the list is carried unchanged by every rebuild of the prompt, so text a product keeps there survives a switch to a preset that brings its own system prompt. Blank content adds no section and a duplicate `id` is refused when the prompt is first composed. A replacement `systemPrompt` still replaces everything, so the sections are not applied to it. Sections that share a priority now keep the order they were supplied in instead of being ordered by id.
- 8bb5204: The system prompt no longer names a tool the session denies outright (by `deniedTools` or a bare `deny` rule). The model is never offered such a tool, so describing it only invited calls that were refused.
- Updated dependencies [0da6a59]
  - @robota-sdk/agent-core@3.3.3

## 3.3.5
### Patch Changes

- 393c036: `createServeSessionDirectory` gives each client of a served session pool its own view of the sessions: listing them, switching, starting a new one, renaming and deleting, with refusals carrying codes. It is the directory `robota --serve` uses, moved into the framework so every composition root that serves a session pool shares one implementation.
- 9642508: `IAgentRuntime.sessionRecipe(options)` returns the recipe `createSession` builds from, and the `SessionRecipe` type is exported. A composition root uses it to give a runtime host or a session pool the same sessions the runtime would create, such as one per chat a client opens.

## 3.3.4
### Patch Changes

- 1c31c9e: A session record kept every background task event for the life of the session and was rewritten in full on every output chunk a job streamed, so a long-running streaming job made the record grow without bound and each save cost more than the last. The record now carries a bounded recent window of task events, with lifecycle events and output or tool-activity events windowed separately so a stream of output cannot push a job's lifecycle out of it. Output is saved at most once a second; a task's lifecycle changes, its end and the session's shutdown still save at once, and a crash loses at most the last second of output events.
- 7b312a3: Restoring or rolling back an edit checkpoint threw "outside the authorized project" for a checkpointed file whose name merely starts with two dots, such as `..notes.txt`, because the check read any path beginning with `..` as an escape. A path now leaves the project only when its first segment is exactly `..` or it is anchored on another root, so these files restore and roll back like any other, and real escapes are still refused.
- 4bfcf78: An edit checkpoint store keeps its own state from being snapshotted as a project file by recognizing the state root by name, which failed on a volume that ignores case: the same directory reached as `.A/CP` instead of `.a/cp` was taken for an ordinary project file and captured. A path spelled another way is now inside the root when the directory it names at the root's depth is the root itself, as the volume reports it, so a case-variant spelling is recognised, a different directory is never taken for the root by its name, and a link to the root is not followed.
- adb13b2: A project session store given `deletion` (the `checkpoints` state facet, a subagent log remover and the log sinks to tell) removes everything a deleted session left: its log, payloads, checkpoints and subagent logs, and its record last, so a delete that stops part-way keeps the session listed and deleting it again finishes it. A checkpoint writer holding the session's lease refuses the delete (`ProjectSessionDeletionStoppedError`, reason `checkpoint-writer`) with no checkpoint touched, a directory still `partial` after a bounded number of retries stops it (`incomplete-removal`), and a host that cannot remove directories is refused before anything is touched; without `deletion` a delete removes only the record, as before. The claim markers' lock file stays by design; a link, FIFO or socket planted under the session's record, log, payload, checkpoint or subagent log name is removed by name, never followed, so it cannot make the session undeletable. The mutation boundary's `removeDirectory` now removes a target that is not a directory (a file, link, socket or FIFO) by unlinking that name through its pinned parent, never following or opening it, where it used to refuse it; a linked or non-directory ancestor, a replaced root, a mount-point target and mount crossings are still refused. `removeSubagentLogs(baseLogsDir, parentSessionId)` removes one parent's `subagents/` directory on every platform, following no link: a link or other non-directory at the parent or `subagents/` name is unlinked by name, the log root is resolved once (it may be a link to another disk), and an id that is not a session id or a root that does not resolve to a directory is refused. The mutation boundary's `append` (and the state facet's `appendText`) takes `{ create: false }`, which creates nothing and answers `false` when the file or a directory on the way is missing, and now returns whether it appended; a host boundary must return it. `WorkspaceSessionLogSink` creates a session's log only with its first line, so a line flushed after the session was deleted, by this process or by another sink that has written for it, creates nothing and is dropped quietly, and it drops every line and payload of an id a store tells it was deleted until that id is claimed again.
- b44c72e: `@robota-sdk/agent-product/personal` (Node-only) adds the personal capability pack's knowledge wiki. It keeps linked pages of claims with their source and trust, retires superseded claims with validity intervals, recalls claims read from elsewhere as data, refuses likely secrets, forgets everywhere, and lints for contradictions, stale claims, orphans and missing links. It comes with file and memory stores behind one store port and the tools an agent uses to maintain it. `agent-framework` exports `containsSensitiveMemoryContent`, the heuristic the wiki shares with project memory.
- 1f82ef7: The project mutation boundary can now remove a directory and everything under it (`removeDirectory`), and the project state and edit checkpoint state facets forward it; nothing calls it yet. It is Linux-only like every project mutation and refuses elsewhere. Every directory is reached from a held descriptor chain under the trusted root, never a path string; a link, socket or FIFO entry is unlinked by name and never followed or opened; a directory on another mount, a bind mount with the same device number included, is refused before anything under it is touched; a directory is removed only while its name still opens the directory that was emptied, so a replacement swapped in under that name is refused rather than removed. Each call is bounded by an entry and a time budget and answers `removed`, `absent` or `partial` (budget spent, or an entry created concurrently), so a caller repeats it until the directory is gone. A host boundary without the operation makes the facets fail closed.
- daff4d9: `EditCheckpointStore` reclaims the turn directories a checkpoint writer that stopped before finalizing left behind (empty claims and claims holding pre-images but no manifest): once per session per store, at the session's first `beginTurn`, under the writer lease and before the new turn is claimed. A turn counts as abandoned only when it is a directory with a canonical turn name whose listing shows no `manifest.json` entry of any kind; no manifest is read or opened, so a damaged checkpoint or one sealed with locked keys is kept, and a link, FIFO or file under a turn name, other names, the `.writer` lease directory and other sessions are never touched. Reclamation is best-effort: a removal still `partial` after a bounded number of retries is left, a lost lease or any error stops it, and the turn always goes on. State that cannot remove directories (a directory kept outside the project) reclaims nothing. Checkpoints with a manifest are never expired by age or size; a session's checkpoints otherwise go only with its delete.
- Updated dependencies [19c75f1]
  - @robota-sdk/agent-core@3.3.2

## 3.3.3
### Patch Changes

- 93d2324: The refusal of a project write on a platform other than Linux now says why (the host can prove a write stays under the trusted workspace root only on Linux) and what to do (run on Linux, or change the project's files yourself).
- Updated dependencies [285627c]
  - @robota-sdk/agent-os@3.3.2

## 3.3.2
### Patch Changes

- b3a19bc: The error thrown for a missing `host`, or for `createNodeFrameworkHost` called without `createDefaultTools`, now names `@robota-sdk/agent-tools/defaults`, where `createDefaultTools` lives, instead of the retired `@robota-sdk/agent-tool-defaults` package.
- 21d52f7: A session now stores the sections its system prompt was composed from, beside the prompt: each section's id, source and rendered length, in prompt order, plus a digest of the product's own harness text (`none` when a run carries none). `/context prompt` lists them with their sizes and `/context prompt <section-id>` prints one exactly as the model receives it. A prompt a caller supplied whole has no known composition and is reported as such, and a fork inherits its parent's sections with the prompt.
  
  Breaking for code that wires a session by hand: the rebuilder returned from session assembly now returns `{ message, manifest }` instead of a string, `Session.updateSystemMessage` takes the manifest of the message it replaces (omit it and the session reports none), and `ICommandSessionRuntime` gains `getSystemMessage` and `getSystemPromptManifest`. The `careful-reviewer` preset no longer documents a verification loop that never existed; its `selfVerification` is a prompt directive.
- Updated dependencies [21d52f7]
  - @robota-sdk/agent-interface@3.3.2
  - @robota-sdk/agent-session@3.2.8

## 3.3.1
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.
- Updated dependencies
  - @robota-sdk/agent-core@3.3.1
  - @robota-sdk/agent-executor@3.2.5
  - @robota-sdk/agent-interface@3.3.1
  - @robota-sdk/agent-os@3.3.1
  - @robota-sdk/agent-roundtable@3.2.2
  - @robota-sdk/agent-session@3.2.7
  - @robota-sdk/agent-tools@3.3.2

## 3.3.0
### Minor Changes

- 8242eff: Serialize each session's checkpoint writer and restore, and claim checkpoint directories atomically so concurrent processes cannot overwrite or reorder pre-images. Custom checkpoint-state hosts and project mutation boundaries must supply writer leases and atomic directory claims. The Node core exposes process markers anchored to an open directory descriptor (the caller supplies its operation lock) and a check that refuses links in an owned directory chain, for host implementations.

### Patch Changes

- 8242eff: Protect subagent log directories, refuse linked prompt-history targets, decode refused tool handoffs, and capture project files whose names start with two dots.
- a0bc53f: Keep a session's record claim through normal underlying session shutdown so another writer cannot take the record while shutdown is still writing the session log.
- Updated dependencies [8242eff]
- Updated dependencies [8242eff]
  - @robota-sdk/agent-core@3.3.0
  - @robota-sdk/agent-session@3.2.6

## 3.2.5
### Patch Changes

- The previous version of this package was tagged but never published to npm, because `main` moved past its release commit first. This version carries the same consolidated package set from the current `main`, with comment and test-name cleanups and no behavior change.
- Updated dependencies
  - @robota-sdk/agent-executor@3.2.4
  - @robota-sdk/agent-session@3.2.5
  - @robota-sdk/agent-tools@3.3.1

## 3.2.4
### Patch Changes

- 86fc3d4: On Windows, a working directory spelled with an 8.3 short name (`RUNNER~1`) is no longer refused as outside its trusted root. `createNodeFrameworkHost().canonicalizePath`, the Node file system's `realpathSync` and the workspace identity now resolve a directory the same way, and a session in a trusted project works in that spelling of its directory, so a directory reached by its short name (or, on any platform, through a symlink) reads `@path` references and project context from the right place instead of failing on the first prompt.
- 327999e: The contract packages are now one package, `@robota-sdk/agent-interface`, with one subpath per family: `session` (and `session/testing`), `session-mobility`, `command`, `execution`, `analytics`, `transport` (and `transport/testing`) and `tui`. Import the subpath of the family you use (`@robota-sdk/agent-interface/session`); there is no root export. `@robota-sdk/agent-core` is now an optional peer dependency: `analytics` and `tui` need nothing, and a project that imports another family installs `agent-core` itself (the SDK packages that import those families declare it). The exported names and signatures are unchanged. `@robota-sdk/agent-interface-session`, `-session-mobility`, `-command`, `-execution`, `-analytics`, `-transport` and `-tui` no longer receive releases. The SDK packages that import a contract depend on `@robota-sdk/agent-interface`.
- 913d334: The host primitives are now one package, `@robota-sdk/agent-os`, with one subpath each: `file-authority` (and `file-authority/testing`), `node-lock` and `process`. Import the subpath you use (`@robota-sdk/agent-os/process`); there is no root export, and a bundle that imports `process` contains no native binding. Koffi is now an optional peer dependency pinned to `3.3.1`: a project that imports `file-authority` or `node-lock` installs it itself, and a project that imports only `process` installs nothing. The exported names and signatures are unchanged. `@robota-sdk/agent-file-authority`, `@robota-sdk/agent-node-lock` and `@robota-sdk/agent-process` no longer receive releases. The framework, session, tools, executor and subagent-runner packages depend on `@robota-sdk/agent-os`; the packages that used the file authority or the lock declare `koffi` themselves, so their installs are unchanged.
- 589df44: The provider packages are now one package, `@robota-sdk/agent-provider`, with one subpath per vendor: `anthropic`, `openai`, `gemini`, `google`, `bytedance`, `deepseek`, `qwen`, `gemma`, `openai-compatible` and `builtin`. Import the subpath of the vendor you use (`@robota-sdk/agent-provider/anthropic`); the vendor SDKs (`@anthropic-ai/sdk`, `openai`, `@google/genai`) are optional peers, so installing the package adds only the SDK you install yourself, and a bundle that imports one subpath contains no other vendor. The abstract classes, interfaces and helpers you implement to write your own provider are unchanged. `@robota-sdk/agent-provider-anthropic`, `-openai`, `-openai-compatible`, `-gemini`, `-bytedance` and `@robota-sdk/agent-builtin-providers` no longer receive releases. The shipped type comment of the framework package names the new import path.
- 87449a3: The default tool set is now the Node-only `defaults` subpath of `@robota-sdk/agent-tools`: import `createDefaultTools` from `@robota-sdk/agent-tools/defaults`. It maps `browser: null` like `./node`, and the root and `./node` entries are unchanged. The exported names and signatures are unchanged, and a consumer's install does not grow: the subpath adds no dependency to the package. `@robota-sdk/agent-tool-defaults` no longer receives releases.
- 16795cb: The transport carriers are now subpaths of `@robota-sdk/agent-transport`: `ws`, `http`, `mcp`, `acp`, `webrtc` and `link`, next to the existing root, `client` and `node`. Import the subpath of the carrier you use (`@robota-sdk/agent-transport/ws`); a bundle that imports one carrier contains no other carrier, and the root and `client` entries still run in the browser. Every carrier except `http` is Node only and maps `browser: null`. The carrier libraries (`ws`, `hono`, `@modelcontextprotocol/server` and `@modelcontextprotocol/node`, `@agentclientprotocol/sdk` and `zod`, `bittorrent-dht`, `multicast-dns`, `nostr-tools`, `node-datachannel`) and the `@robota-sdk/agent-remote-pairing` and `@robota-sdk/agent-keyring` packages that `webrtc` and `link` build on are optional peer dependencies: install the ones for the carriers you import. The exported names and signatures are unchanged. `@robota-sdk/agent-transport-ws`, `-http`, `-mcp`, `-acp`, `-webrtc` and `-link` no longer receive releases.
- Updated dependencies [1f900da]
- Updated dependencies [327999e]
- Updated dependencies [913d334]
- Updated dependencies [87449a3]
- Updated dependencies [bf901d7]
- Updated dependencies [44f28ee]
- Updated dependencies [f377a57]
- Updated dependencies [6953fad]
  - @robota-sdk/agent-core@3.2.3
  - @robota-sdk/agent-interface@3.3.0
  - @robota-sdk/agent-executor@3.2.3
  - @robota-sdk/agent-session@3.2.4
  - @robota-sdk/agent-os@3.3.0
  - @robota-sdk/agent-tools@3.3.0

## 3.2.3
### Patch Changes

- Drop dangling tracker references (deleted backlog IDs, stage labels and closed issue numbers) from shipped comments, type declarations and runtime messages, so agents reading this package are not sent after tickets that no longer exist. No behavior change.
- Updated dependencies
  - @robota-sdk/agent-core@3.2.2
  - @robota-sdk/agent-interface-analytics@3.2.2
  - @robota-sdk/agent-interface-command@3.2.3
  - @robota-sdk/agent-interface-execution@3.2.3
  - @robota-sdk/agent-interface-session@3.2.3
  - @robota-sdk/agent-interface-session-mobility@3.2.3
  - @robota-sdk/agent-interface-transport@3.2.3
  - @robota-sdk/agent-session@3.2.3
  - @robota-sdk/agent-tool-defaults@3.2.3

## 3.2.2
### Patch Changes

- 8d05c9b: Allow compatible SDK dependencies to update independently.
- Updated dependencies [8d05c9b]
  - @robota-sdk/agent-executor@3.2.2
  - @robota-sdk/agent-interface-command@3.2.2
  - @robota-sdk/agent-interface-execution@3.2.2
  - @robota-sdk/agent-interface-session@3.2.2
  - @robota-sdk/agent-interface-session-mobility@3.2.2
  - @robota-sdk/agent-interface-transport@3.2.2
  - @robota-sdk/agent-session@3.2.2
  - @robota-sdk/agent-tool-defaults@3.2.2
  - @robota-sdk/agent-tools@3.2.2

## 3.2.1
### Patch Changes

  - @robota-sdk/agent-session@3.2.1
  - @robota-sdk/agent-core@3.2.1
  - @robota-sdk/agent-executor@3.2.1
  - @robota-sdk/agent-file-authority@3.2.1
  - @robota-sdk/agent-interface-analytics@3.2.1
  - @robota-sdk/agent-interface-command@3.2.1
  - @robota-sdk/agent-interface-execution@3.2.1
  - @robota-sdk/agent-interface-session@3.2.1
  - @robota-sdk/agent-interface-session-mobility@3.2.1
  - @robota-sdk/agent-interface-transport@3.2.1
  - @robota-sdk/agent-roundtable@3.2.1
  - @robota-sdk/agent-tool-defaults@3.2.1
  - @robota-sdk/agent-tools@3.2.1

## 3.2.0
### Minor Changes

- e5ce7d6: Preserve restored background task identities and prepare scheduled tasks before resuming them. A resumed schedule activates only after the store confirms a complete save; an unknown result stops initialization without assuming which record is present. Paused schedules stay paused, and a normal shutdown retains scheduled tasks for the next resume.

  When a claimed session has a background manager, it requires an exclusively bound built-in manager. Scheduled tasks in a claimed session require the built-in scheduled runner and a verifiable writer claim. Restoring schedules also requires a store that supplies the restore transaction. Custom managers and scheduled runners remain available to unpersisted sessions, but their saved schedules cannot be resumed. A manager must reserve restored IDs before a session with stored tasks can resume; an already-used manager is refused for a restore.

  The built-in stores serialize claim verification and record replacement with cooperating marker transitions. This requires all writers sharing a session directory to use the operation lock; older writers must be stopped before upgrading. A same-user program that replaces the lock path can bypass this coordination. External commands do not have an exactly-once guarantee.

  When a claimed session detects that it no longer owns the writer claim, it stops admitting wakes and reports a failure without intentionally saving over the new owner. A claim lost after an effect check can still permit an external effect. In-flight subprocess cancellation is best effort, and a process that has already started may still have effects.
- 12ab3f5: Follow a running fork without stopping its parent, steer its job, and continue its record after it ends.
- ffaf7d5: Add the runtime half of owner-link admission. Secure mode remains dormant until the product enables it.

  The transport provides the spawner-pair exchange and bounded delivery of queued link frames. The CLI
  uses the exchanged runtime identity to admit owner links, receives read grants without a passphrase,
  locks keys when access ends, and refuses unsecured listener and control paths. The child-session spawn
  paths can be held while a handed-over descriptor is consumed, and the runtime uses that hold during the
  exchange.
- 9da9c6c: Rename `daemon unlock` to `daemon clear-start-lock` so clearing an abandoned start lock is distinct from unlocking secure runtime keys.

  Allow the session view to hand secure attach to its host for credential-based confirmation.

  Allow hosts to constrain the environment used for workspace identity Git probes.
- ad5e9fb: Allow a verified owner driving an attached terminal to review an unverified stored session. Bind each decision to the attached surface and the exact claimed bytes, and discard it when the owner cancels or the link or keys are lost.

### Patch Changes

- Updated dependencies [e5ce7d6]
- Updated dependencies [12ab3f5]
- Updated dependencies [ffaf7d5]
- Updated dependencies [384a855]
- Updated dependencies [ad5e9fb]
  - @robota-sdk/agent-executor@3.2.0
  - @robota-sdk/agent-interface-session@3.2.0
  - @robota-sdk/agent-session@3.2.0
  - @robota-sdk/agent-interface-execution@3.2.0
  - @robota-sdk/agent-core@3.2.0
  - @robota-sdk/agent-interface-session-mobility@3.2.0
  - @robota-sdk/agent-interface-command@3.2.0
  - @robota-sdk/agent-interface-transport@3.2.0
  - @robota-sdk/agent-tool-defaults@3.2.0
  - @robota-sdk/agent-tools@3.2.0
  - @robota-sdk/agent-file-authority@3.2.0
  - @robota-sdk/agent-interface-analytics@3.2.0
  - @robota-sdk/agent-roundtable@3.2.0

## 3.1.2
### Patch Changes

  - @robota-sdk/agent-core@3.1.2
  - @robota-sdk/agent-executor@3.1.2
  - @robota-sdk/agent-file-authority@3.1.2
  - @robota-sdk/agent-interface-analytics@3.1.2
  - @robota-sdk/agent-interface-command@3.1.2
  - @robota-sdk/agent-interface-execution@3.1.2
  - @robota-sdk/agent-interface-session@3.1.2
  - @robota-sdk/agent-interface-session-mobility@3.1.2
  - @robota-sdk/agent-interface-transport@3.1.2
  - @robota-sdk/agent-roundtable@3.1.2
  - @robota-sdk/agent-session@3.1.2
  - @robota-sdk/agent-tool-defaults@3.1.2
  - @robota-sdk/agent-tools@3.1.2

## 3.1.1
### Patch Changes

- Updated dependencies [7e55f21]
  - @robota-sdk/agent-file-authority@3.1.1
  - @robota-sdk/agent-session@3.1.1
  - @robota-sdk/agent-tools@3.1.1
  - @robota-sdk/agent-tool-defaults@3.1.1
  - @robota-sdk/agent-core@3.1.1
  - @robota-sdk/agent-executor@3.1.1
  - @robota-sdk/agent-interface-analytics@3.1.1
  - @robota-sdk/agent-interface-command@3.1.1
  - @robota-sdk/agent-interface-execution@3.1.1
  - @robota-sdk/agent-interface-session@3.1.1
  - @robota-sdk/agent-interface-session-mobility@3.1.1
  - @robota-sdk/agent-interface-transport@3.1.1
  - @robota-sdk/agent-roundtable@3.1.1

## 3.1.0
### Minor Changes

- d46727b: The local unlock gate for secure conversations (issue #3679), dormant until secure mode can be turned
  on: no product process is given a key holder yet, so nothing below runs and nothing reads differently.

  - `@robota-sdk/agent-ui-terminal` exports the key custody port types (`IKeyCustodyPort`,
    `TUserReadRequest`, `TReadPurpose`, `TReadability`) and `isUserReadRequest`, which answers whether
    the UI's own mint made a request: an object of the same shape made by a cast is not one.
    `ITuiCliAdapter` gains an optional `keyCustody`. Attaching to a fork sealed while the keys are
    locked asks the port to unlock for it, only when the attach would be honoured. While the terminal
    is handed over to another program, the composer's stdin proxy now forwards nothing.
  - `@robota-sdk/agent-command` adds `/unlock` and `/lock` (`createKeyCustodyCommandModule`,
    `IKeyCustodyCommandPort`), user-only, registered by `createDefaultCommandModules` only when given a
    `keyCustodyPort`.
  - `@robota-sdk/agent-framework`: `lockedSessionMessage` and `lockedSessionsNotice` take an optional
    `unlockCommand` and name it for locked keys, and `editCheckpointsLockedMessage` words a locked
    rewind the same way; without one the wording is unchanged. The TUI passes `/unlock` where it has
    the key custody, in the resume picker, Ctrl+R and fork attach; `/rewind`, `/validate-session`,
    `/agent read` and `/background read` name it where the session registered it.
  - `@robota-sdk/agent-cli` composes the gate for the TUI in secure mode: the passphrase is asked on the
    secret terminal inside the terminal handoff, one question at a time, never where nobody can answer.

  What to do: nothing.
- bc8de21: Resuming a session whose record is there but unreadable — corrupt, written by a newer build, or
  sealed and locked — is refused instead of starting an empty session under that id, which the next
  save would have written over the record. `robota -r <id>` (terminal UI and print mode alike) prints
  `Cannot resume session <id>: …` and exits 1 before anything starts; `-r <name>` that matches no
  readable session says how many sealed sessions are locked instead of "not found".
  `InteractiveSession` throws the same refusal when given such a `resumeSessionId`, and
  `resumeRefusal` is exported for hosts that check first.

  What to do: repair, move or delete the record named in the message, or start a new session without
  `-r`.
- bc8de21: Edit checkpoints can be sealed, and every `EditCheckpointStore` now states how it keeps them.

  - `EditCheckpointStore` requires `sealing`: `{ sealer }` seals every manifest and pre-image, bound to
    its session, turn and pre-image number so one moved elsewhere does not open there; `'plain'` keeps
    them as they are. `stateStorage` only says where they live (the project's checkpoint directory when
    omitted), and `sealedOnly: true` is for state made for one process, which never held a plain
    checkpoint. A sealed store numbers new checkpoints from directory names alone and refuses with
    `EditCheckpointNumberingExhaustedError` at the highest number, after which an interactive turn runs
    without a checkpoint and its history says why.
  - `IEditCheckpointStateStorage` requires `replaceBytes(path, content, purpose)`, which replaces a file
    whole; `createDirectoryEditCheckpointState` and the project's checkpoint state have it.
  - A checkpoint that cannot be read (damaged, written by a newer build, or sealed and locked) is
    reported instead of failing the whole read: `EditCheckpointsLockedError` (an `ArtifactLockedError`
    with its `reason`) for locked keys or no keys, `EditCheckpointUnreadableError` for a restore or
    rollback range holding one, refused before any project file is written. The store takes an optional
    `keysLocked` gate, and `countUnreadable()` and `listing()` say how many `list()` left out. `/rewind
  list` prints that count and `/rewind inspect` marks a recorded size and a plan that would be refused.
  - The branch head moves to a new checkpoint only once its manifest is written; a failed write used to
    leave the head on the unwritten checkpoint, so the next turn became its own parent and walking its
    ancestors never ended. `CheckpointTree.ancestors` (`@robota-sdk/agent-session`) also stops where
    parent edges loop back.

  What to do: pass `sealing: 'plain'` to every `new EditCheckpointStore(...)` that does not seal, and add
  `replaceBytes` to a storage of your own.
- bc8de21: `secure migrate`, still reserved for secure mode (which cannot be turned on yet), now converts every
  conversation store after the prompt history: the user's session records, the subagent transcripts,
  and the state of each trusted project on a host that can write project state (session records, replay
  logs with their payload files, edit checkpoints, and pending memory candidates, which are deleted). It
  then deletes what earlier runs left behind: temp files of crashed writes, sessions kept aside during a
  hand-off, `/editor` buffers in the shared temporary directory and the scratch directories of
  processes that are gone. What it cannot seal safely (a link or a file with another hard link,
  untrusted and non-Linux projects, the SDK's spill directories, anything that does not open with the
  keyring) is listed and left as it is. `--dry-run` shows exactly what a run would do and changes
  nothing. A run that leaves plaintext which a rerun or moving a file aside would remove ends
  incomplete (exit 5) and says what to do; plaintext it can never seal (a project record or log past
  the project read limit once sealed, checkpoint turns kept plain) is listed, and the run still ends
  done. A run stopped part-way finishes when started again. `/rewind` names `<cli> secure migrate`
  for a checkpoint whose sealed copy is still waiting.

  `@robota-sdk/agent-session` adds `migrateNodeSessionStore`, `readSessionStoreWorkingDirectories`,
  `migrateSessionLogDirectory`, `readPromptHistoryProjects` and the format helpers they share.
  `@robota-sdk/agent-framework` adds `migrateWorkspaceProjectSessionRecords`,
  `migrateWorkspaceProjectSessionLogs`, `migrateWorkspaceEditCheckpoints` and
  `migrateSubagentTranscripts`; `EditCheckpointUnreadableError` gains `unfinishedMigration`; and
  `createNodeWorkspaceTrustStore(path, { tightenOnRead: false })` reads a trust store without narrowing
  its mode. Nothing calls the converters outside a migration.

  What to do: nothing.
- bc8de21: `TSessionLoadOutcome` gains a fifth status, `locked`: the record is there and sealed, and this
  process cannot open it right now (`reason: 'no-keys'` when the store keeps its records `'plain'`,
  `'changed'` when a held session's file changed since). `list()` leaves locked sessions out, since
  there is no record to describe; the optional `scan()` returns the listing together with how many it
  left out — `locked`, which an unlock would list, and an optional `noKeys` for those sealed with keys
  this process does not have — and `scanSessionStore`/`listResumableSessions` in
  `@robota-sdk/agent-framework` read it. `lockedSessionReason`, `lockedSessionMessage(id, reason)` and
  `lockedSessionsNotice(locked, noKeys)` word a sealed session by why it does not open, so only locked
  keys are ever met with "unlock"; resume, rename, hand-off, usage and the CLI's notices follow them. A
  served session listing carries how many sealed sessions the host cannot open, its keys locked or
  none that open them, as `lockedSessionCount`; the reason does not cross the wire, so the terminal
  picker and the web session list say how many are sealed and not listed, never to unlock.

  `@robota-sdk/agent-interface-analytics` adds an optional `IPersonalUsageCoverage.lockedSessions`, the
  number of sealed sessions a usage report could not open (locked keys, or none that open them).
  `@robota-sdk/agent-session-analytics` adds an optional `IPersonalUsageSnapshot.lockedSessionCount`,
  which fills it, and the formatted report then reads `locked N` in its coverage line.

  What to do: a `switch` over `outcome.status` handles `locked`; when you write, treat it like
  `corrupt` (do not save over it). A surface that lists sessions can show `scan().locked` and
  `scan().noKeys` so sealed sessions do not look deleted.
- bc8de21: A session file whose record carries an id other than the one in its file name now loads as
  `corrupt` (issue `the record belongs to another session id`) instead of as that other session, and
  a project replay log whose entries name another session no longer rebuilds one. A record copied or
  renamed to another id's file was being resumed, listed and saved under the wrong id. A load that
  cannot read the file for a reason other than "no such file" also reports `corrupt`, never `missing`.

  What to do: if you renamed session files by hand, rename them back to `<record id>.json`.
- bc8de21: Every store that keeps conversation content now states how it seals (`TArtifactSealing`, from
  `@robota-sdk/agent-core`), and has no plain default: a store left plain beside sealed ones would
  write plaintext next to them. `{ sealing: { sealer } }`
  seals with an `IArtifactSealer` (bound to the record, line or file it belongs to), and
  `{ sealing: 'plain' }` writes plain JSON, lines and files as before. A store that seals reads plain
  content too and seals what it rewrites; a store that does not seal meets a sealed file as `locked`.

  What breaks, and what to do: the `sealing` option is required (omitting it is a compile error and a
  `TypeError` at run time) wherever a store is built or read, so pass `{ sealing: 'plain' }` to keep
  what you have.

  - `@robota-sdk/agent-session`: `NodeSessionStore(baseDir, { sealing, ownedRoot? })`, where `ownedRoot`
    moves from a positional argument into the options; `NodePromptHistoryFile`, `NodeSessionLogSink`,
    `NodeSessionLogSource`, `NodeExternalPayloadSource` (with an optional `ownerId`) and
    `NodeToolResultSpillStore` take it in their options.
  - `@robota-sdk/agent-framework`: `createUserSessionStore(dir, { sealing })`,
    `createNodeHostSessionStore(dir, { sealing, ownedRoot? })` (same move of `ownedRoot`),
    `createProjectSessionStore(sessions, logs, { sealing })`, `WorkspaceProjectSessionStore`,
    `createUserPromptHistoryFile`, `WorkspaceSessionLogSink`, `WorkspaceSessionLogSource` and
    `createNodeToolResultSpillStore`. `IWorkspaceProjectStateStorage.replaceBytes` is required: the
    project session store replaces a record whole through it, so a storage of your own implements it
    (the framework's storage does).

  A sealing append store writes each append as one sealed line and each log sidecar sealed under a
  random name. The log sources gain `readStoredLines()`, which returns every line as readable, locked,
  not opening, or sealed by a newer build, while `readText()` stays strict and throws
  `ArtifactLockedError`, `ArtifactCorruptError` or `SessionLogDecodeError`. `StoredLines`,
  `StoredPayloads` and `splitStoredLines` are exported for hosts that build their own append stores.
  `IPromptHistoryBlock` gains an optional `unreadable: { locked, noKeys }`, and the terminal's Ctrl+R
  search says how many prompts are sealed and whether an unlock would let it search them. A project
  store reads its replay logs with its own sealing and reports a log it cannot read as `locked`,
  `corrupt` or `unsupported`; a plain log whose payload file is missing or does not match is now
  `corrupt` too, where `load` and `list` used to throw, and `/validate-session` says when the log is
  sealed instead of failing with an error.

  A sealing spill store writes each result sealed and bound to its reference as `<token>.sealed` and
  answers `read-failed` for one that does not open. In either mode a result whose file is already gone
  when it expires or at shutdown now counts as removed, where that cleanup used to fail with
  `cleanup-failed` every time, and with it every later write.
- 82663df: One session has one writer across processes. Every claim of a session id now holds the id's writer
  marker in a `claims/` directory beside the records, so a second opener of a session another process
  has open is refused with `has_writer`, naming that process — `-r`, `-c`, the resume picker, ACP
  `session/load`, the served and desktop pool, a served switch, rename and delete. This is a break: a
  session that two processes could open at once before is now refused in the second one.

  `@robota-sdk/agent-core` adds exclusive process markers: the neutral `IProcessMarkers` port with its
  result types, and `createProcessMarkers` on `./node`. A marker is published by hard-linking a flushed
  temp file, moved or removed only under its break lock, and re-verified by its handle before each
  write. The owner record and its liveness rule are now one exported classifier,
  `classifyProcessOwner`, shared with process-scoped directories.

  `@robota-sdk/agent-interface-session` and `@robota-sdk/agent-session`: `StoredSessionRecords` takes
  the marker port, and a store without one does not exist. `claim(id, { lease })` takes over a lent
  marker and `claim(id, { copy: true })` reads a record to copy it without one. `lend(id)` is new: it
  lends a record to another process for as long as that process runs and returns `{ nonce, end() }`.
  Every write of an id holds its marker, and a save whose marker another process broke is refused as
  `released`, never written. `hasWriter` now sees other store instances and processes. Removed, since
  `lend` replaces them: `ISessionAuthorship.exportEnded`, the store's export bookkeeping
  (`hasUnclaimedWriter`), the `exported` claim refusal and the `exported` adopt result.
  `TSessionClaimRefusal` is `has_writer | released`, `TSessionAdoptResult` has `has_writer` in place of
  `exported`, and `has_writer` is a session change and delete refusal code. A store may name its release
  command for a refusal (`releaseCommand`). A refusal of a record lent to a subagent names the
  subagent's process once it took the marker over, and says a subagent this process started holds it
  before (`holder.lent`); `SessionClaimedError.closing` is true only for a session of this process that
  has not let its claim go, which is the one refusal a caller may wait out (`still_closing`).

  `@robota-sdk/agent-subagent-runner`: the parent lends a fork job's record before it spawns the child,
  in either mode; the lease nonce rides on the start payload (`resumeLease`); the child claims its
  record under the lease, saves under that claim and releases it on every exit; the parent ends the
  lease once the child has exited and disconnected, then countersigns under its own marker. A running
  child-process fork therefore has one writer, and attaching to it is refused until the job ends.

  `@robota-sdk/agent-cli` adds `session release <id> [--force]`, the user's own command for a marker a
  crashed or planted process left: on its own it removes only a marker whose process has ended, and
  `--force` removes one whose process may still run only at a terminal and after a y/N. `secure migrate`
  leaves a session open in another process as it is and names it.

  A terminal start whose resumed session another process holds now ends with the store's refusal, as print
  mode does, instead of Ink's error screen; `@robota-sdk/agent-framework` exports `claimRefusalMessage`
  for it, and `claimChangeRefusal` / `claimDeleteRefusal`, which turn a store's claim refusal into the
  client's: `still_closing` for a switch or rename (and `running` for a delete) when a session of this
  process is still closing, `has_writer` in the store's words otherwise. Served rename and delete now
  let the store's write refuse in those words. `@robota-sdk/agent-ui-terminal`: picking a session another process or a subagent holds in the
  resume picker leaves the person on their session, with the store's words as a notice, instead of
  stopping it and blocking the UI on a retry of the same refusal.
- bc8de21: Subagent transcripts and fork jobs work with sealed conversation stores.

  What breaks, and what to do:

  - `createChildProcessSubagentRunnerFactory` and `ChildProcessSubagentRunner` require `logSealing`:
    how the children keep their logs, `{ sealer }` or `'plain'`. A host that seals passes its sealer
    and implements `bindWriteGrant(grant)` in its worker composition; any other host passes `'plain'`.
  - `createSubagentLogger(parentSessionId, agentId, baseLogsDir, { sealing }, fs?)` requires `sealing`
    as its fourth argument, ahead of the optional file system; pass `'plain'` for a plain log.
  - `TSubagentWorkerParentMessage` gains `{ type: 'sealing_key'; grant }`, which
    `isSubagentWorkerParentMessage` accepts: a worker of your own handles it by binding the new grant,
    or stops when it cannot seal to it.

  What is new:

  - A fork job's log is now read from the file the child writes. The child names its log after the
    session it runs (the forked record, else the task) and the parent read `<taskId>.jsonl`, so
    `/agent read` on a fork job showed "No log lines", and with worktree isolation (the default for
    `/fork`) the read was not offered at all. `resolveSubagentLogSessionId`,
    `resolveSubagentTranscriptPath` and `readSubagentTranscriptPage(path, { sealing })`
    (`@robota-sdk/agent-framework`) are the one rule both sides use.
  - In a sealed log a page's offset counts stored records, so it names the same record whether or not
    the keys are locked. `IBackgroundTaskLogPage` gains an optional `unreadable` count of records the
    page could not show (`locked`, `noKeys`, `doesNotOpen`); a run of locked records shows as one fixed
    line, and `/agent read` and `/background read` say whether an unlock would read them.
  - `IInteractiveSessionStore.save` takes optional `{ handoff }`, and the store port gains optional
    `exportHeld(id, { keep })` and `importHeld(id, token)`, implemented by `NodeSessionStore` and
    `WorkspaceProjectSessionStore`: a record written for a fork job is kept apart from the sessions a
    sealing store runs and handed to the job once. A fork job restores from a read made the way a
    writer reads, so an in-process fork job restores the fork `/fork` just wrote while the keys are
    locked. A sealed record a write-only store cannot open loads as
    `{ status: 'locked', reason: 'no-keys' }`.
  - `@robota-sdk/agent-subagent-runner`: with a sealer, the start payload carries the write grant (no
    secret) the sealer issues when the payload is sent and, for a fork job, the parent's held record as
    `resumeHeld` (at most 32 MiB; the job is refused before anything is made for it when none can be
    handed over, naming "unlock" only when locked keys are why). A child already sent its payload gets
    a newer grant as a `sealing_key` message, and one that cannot follow it stops. `bindWriteGrant`
    must return a sealer whose `writeGrant()` equals the grant, or the job fails. `ISubagentRunner`
    gains optional `preflight(job)`, which refuses what `start` would and changes nothing; the worktree
    runner calls it before it prepares a worktree. A job whose start payload cannot be built or sent
    after its child was spawned now cancels the child before it rejects.
  - Job handles may say `transcriptSealed`, and the manager projects it into the task state beside
    `transcriptPath` (`IBackgroundTaskState`, `ISubagentJobState`), where the session record codec
    accepts it. A job-group result gets `transcriptSealed` too. SubagentStart/Stop hooks get
    `transcript_sealed: true` beside the transcript path, and `summarizeBackgroundJobGroup` points at
    `/agent read <taskId>` instead of the path, also for a group restored in a later session.
- a8c9e25: `--no-session-persistence` now also covers what a run writes besides its session record: edit checkpoints live in an owner-only, per-process directory that is removed when the run ends (so `/rewind` still works within the run), subagent transcripts are not written, and prompts are not added to the prompt history.

  `EditCheckpointStore` takes an optional `stateStorage` (`IEditCheckpointStateStorage`) for where its manifests and file pre-images are kept, and `createDirectoryEditCheckpointState(directory)` builds one over an owner-only directory. Without it the store keeps writing under the project, as before.
- fab48ad: The CLI keeps spilled tool results and the `/editor` buffer in owner-only, per-process directories of its state root instead of the shared operating-system temporary directory. They are removed when the run ends, including on a hangup, interrupt or termination, and the next start removes those a killed run left behind.

  `NodeToolResultSpillStore` and `createNodeToolResultSpillStore` take a `parentDirectory`: an existing owner-only directory the host owns, used as it is. A store there records its owner, is removed when the process ends without `shutdown()`, and can be cleaned up after a kill with the new `sweepStaleToolResultSpillDirectories(parent)`. The process-scoped directory helpers behind this are exported from `@robota-sdk/agent-core/node`.
- ee7f7ef: Make the main entries of `@robota-sdk/agent-tools`, `@robota-sdk/agent-framework`, `@robota-sdk/agent-command`, `@robota-sdk/agent-preset` and `@robota-sdk/agent-product` platform-neutral. They run unchanged in a browser, a Web Worker, Node, Deno and Bun, and no longer map `"browser": null` on `.`. Every package is now in exactly one of ARCHITECTURE.md's three platform lists; the "Not yet neutral" list is gone.

  - `@robota-sdk/agent-tools` no longer re-exports `GrepIsolationError`, `ReadByteLimitError`, `ReadCancelledError`, `createBashTool`, `createEditTool`, `createGlobTool`, `createGrepTool`, `createReadTool`, `createShellTool`, `createWriteTool` and `webFetchTool` from its main entry. They are on `@robota-sdk/agent-tools/node` only, which is where `@robota-sdk/workflows` 0.0.4 imports them.
  - The five packages build once into `dist` (not `dist/node`) and their `exports` map `import` and `require` only. A Node-only subpath keeps `"browser": null`: `./node` on `agent-tools`, `agent-framework`, `agent-command` and `agent-preset`, and `./testing` on `agent-framework`. Specifiers and the code behind them are unchanged; only a deep import of `dist/node/*` breaks.
  - `/user-local` and `executeUserLocalDirectCommand` read and write their storage root through an injected file system, as `/doctor` does through `doctorDeps`: `createUserLocalCommandModule(storageRoot, fsAsync)`, the `userLocalFileSystem` option of `createDefaultCommandModules` and the `fsAsync` option of `executeUserLocalDirectCommand`. They no longer import `NodeFileSystemAsync` themselves, and absent a file system the command is listed and answers that it is unavailable on this host; nothing is read or written.
  - `@robota-sdk/agent-cli` passes `new NodeFileSystemAsync()` from `@robota-sdk/agent-framework/node` for both, so `/user-local` and `agent user-local` behave as before.
- a2d36ea: Session assembly, the runtime and the query read what the host lends instead of reaching for Node. A capability the host leaves out is absent, and `{}` is a valid host.

  - `@robota-sdk/agent-framework`: the home directory, workspace path resolver and path canonicalizer a `Session` receives come from `host.homeDirectory`, `host.createWorkspacePathResolver` and `host.canonicalizePath`; one the host omits is not passed, and the session treats it as agent-session documents. The hook executors come from `host.createHookExecutors` (given the shell a product chose for command hooks): a host that lends none seeds none, and a config that declares a command or HTTP hook is refused at assembly, naming the host member. A subagent given no executor list gets the host's; when the host lends none, `createSubagentSession` refuses a declared hook at construction, as its parent does, instead of letting a hook on an advisory event run nothing. The default tool tier comes from `host.createDefaultTools`: a host that lends none has no default tier, `defaultTools` still replaces it, and the framework's runtime code no longer imports `@robota-sdk/agent-tool-defaults` at all (the dynamic import is gone). `createQuery({ host: {}, ... })` therefore has no built-in tools; pass `createNodeFrameworkHost({ createDefaultTools })` for the tools the CLI has. The background task runners of `createAgentRuntime` default to `host.createBackgroundTaskRunners()`, else none, and a task kind with no runner is refused by the manager. A failed lifecycle observer goes to `host.reportObserverFailure`, else the executor's own `console.warn` line. The auto-mode classifier lists git remotes through `host.readGitRemotes`; a host that lends none trusts no remote. A trusted `projectAccess` on `createQuery` or `createAgentRuntime` needs `host.canonicalizePath`; without it they throw `WorkspaceAuthorityRequiredError`. `createSession` no longer imports `node:crypto`. `BackgroundJobOrchestrator` takes `reportObserverFailure` in its options. `createSubagentLogger`, `migrateSubagentTranscripts`, `readSubagentTranscriptPage`, `resolveSubagentLogDir`, `resolveSubagentLogSessionId`, `resolveSubagentTranscriptPath` and their types move from the main entry to `@robota-sdk/agent-framework/node`.
  - `@robota-sdk/agent-executor`: exports `reportObserverFailureAsConsoleWarning`, the line a manager writes when no reporter is given, for an owner that delivers to observers itself.
  - `@robota-sdk/agent-subagent-runner`, `@robota-sdk/agent-cli`: import the subagent transcript functions from `@robota-sdk/agent-framework/node`.
- 7ce5e73: Add the framework host and make `host` and `cwd` required wherever the framework builds a session. The host is passed and accepted but nothing reads it yet, so behaviour is unchanged.

  - `@robota-sdk/agent-framework`: `IFrameworkHost` lists what a platform lends the framework (home directory, workspace resolver, path canonicalizer, exit flush, environment, files, git, git remotes, hook executors, background task runners, default tools, observer failure report, async scope, project mutation support). Every member is optional and an absent one means the capability is off, so `{}` is a valid host. `IAsyncScope` is the port behind `createAsyncScope`.
  - `@robota-sdk/agent-framework/node` (new, `"browser": null`) exports `createNodeFrameworkHost({ createDefaultTools })`, which fills every member for a Node process. The composition root names `createDefaultTools` from `@robota-sdk/agent-tool-defaults`; pass `() => []` for sessions with no default tier. `@robota-sdk/agent-framework/testing` exports `createTestFrameworkHost(overrides?)`, the same host with the real default tools, where an override replaces a member and an explicit `undefined` removes it.
  - `host` is required on `InteractiveSession` (both construction shapes, so on `buildRuntimeSession` and `startRuntimeHost` too), `createSession`, `createSubagentSession`, `createQuery`, `createAgentRuntime` and `createStatelessRuntime`, and on the options of `createInteractiveRuntime`, `createProgrammaticAgent`, `HeadlessInteractionChannel` and an in-process subagent runner. A missing `host` throws at construction, naming `createNodeFrameworkHost`.
  - `cwd` is required, and absolute as it already had to be, on `createSession`, `createQuery`, `createStatelessRuntime` and an injected-session `InteractiveSession`. The `process.cwd()` fallback is gone: a caller that relied on it passes `process.cwd()` itself.
  - `@robota-sdk/agent-cli`: `startCliCore` takes the host as its second argument and `runPrintMode` as its second after the product runtime; `startCli` and the headless entry build it with `createNodeFrameworkHost`. `IRunEvalDeps.host` is required unless `runFn` is given.
  - `@robota-sdk/agent-subagent-runner`: `ISubagentWorkerComposition.host` is required; the worker builds its child session on it, and the product's composition supplies it.
  - `@robota-sdk/agent-ui-terminal`: `IRenderOptions` and `ITuiInteractionChannelOptions` take `host`.
  - `@robota-sdk/agent-command`, `@robota-sdk/agent-product`: their tests and scenario scripts pass a host; no published surface changes.
- a2d36ea: Make `InteractiveSession`, the git reads, the headless output and the task context read their platform from the host instead of from the process they run in. Where the Node host supplies a capability, behaviour is as before; where a host leaves it out, the code says so.

  - `@robota-sdk/agent-framework`, session: the session reads `host.git`, `host.files`, `host.canonicalizePath`, `host.homeDirectory`, `host.registerExitFlush`, `host.supportsProjectMutation` and `host.createAsyncScope`. Without `git`, `readProjectStatus` and `readProjectDiff` return `failed`; without `files` a project diff is refused (containment cannot be proven), an Edit diff carries no context lines from the file, `pluginDirectories` makes the constructor throw, and a workspace manifest's local entries are refused by name; without `files` or `canonicalizePath` `/cd` refuses, and `/cd ~` refuses without `homeDirectory`; without `supportsProjectMutation` "allow for project" is not offered and checkpoints report `host-cannot-write-project`; without `registerExitFlush` the session log is not flushed at an abnormal exit. Session ids, loop ids and history entry ids use `randomId`.
  - `@robota-sdk/agent-framework`, commands: a host without `createAsyncScope` (a browser) cannot tell overlapping commands apart, so the skill router stays strictly nested. It runs one user or remote command at a time and answers a second with `Another command is already running on this host`; it admits a model command only when no such command runs or that command has started its own turn, and refuses any other the same way; and it refuses a forked skill before it starts, in a message naming `createAsyncScope`, because a fork's resource window needs a scope that follows the fork's own calls. The Node host's `createAsyncScope` keeps every command's scope and every fork's resource window on its own call chain, as before.
  - `@robota-sdk/agent-framework`, git: `createGitProcess`, `gitEnvironment`, `GIT_DEFAULT_TIMEOUT_MS`, `GIT_ENV_DENYLIST`, `GIT_MAX_OUTPUT_BYTES` and `ICreateGitProcessOptions` move from the main entry to `@robota-sdk/agent-framework/node`. `gitFailureMessage`, the port types and the status and diff readers stay on the main entry. `readProjectGitDiff` takes the host's `files` as a required fourth argument.
  - `@robota-sdk/agent-framework`, headless: `createHeadlessRunner`, `createHeadlessTransport` and `HeadlessInteractionChannel` take a required `output` (`IHeadlessOutput`: `stdout` and `stderr`, each anything with `write(text)`), and write nothing to `process`. `readCurrentGitBranchFromNodeHost` takes its file system as a required second argument; a relative `cwd` has no branch.
  - `@robota-sdk/agent-framework`, internal signatures: `buildDiffState` and `applyToolEnd` take the host's `files` instead of defaulting to the Node file system.
  - `@robota-sdk/agent-cli`: print mode passes `{ stdout: process.stdout, stderr: process.stderr }` as the headless `output`, and the open-invocation host takes `createGitProcess` from `@robota-sdk/agent-framework/node`.
  - `@robota-sdk/agent-command`: `createGitProcess`, `gitEnvironment` and `ICreateGitProcessOptions` are no longer re-exported; import them from `@robota-sdk/agent-framework/node`.
- a2d36ea: Move the last two Node-reading exports off the framework's main entry, and give the session's replay-validation read to the host.

  - `resolveGitBranchFromNodeHost` is now on `@robota-sdk/agent-framework/node`, not the main entry. It reads a checkout's `.git` directory with `node:fs`; the terminal UI imports it from `/node`.
  - `validateWorkspaceSessionReplayLog` is now on `@robota-sdk/agent-framework/node`. The session reaches it through a new host member, `validateSessionReplayLog(projectAccess, sessionId)`, which `createNodeFrameworkHost` fills. A host that supplies none leaves the session unable to read its log: `validateCurrentSessionReplayLog()` throws an error that names the member, and `/validate-session` reports it. On Node it behaves as before: the log is read as plain, and a sealed one is reported as sealed.
- 0fec62f: Start making the framework platform-neutral: thirty-eight leaf modules no longer import `node:path`, `node:crypto`, `node:util`, `node:fs` types or `Buffer`, and use the `@robota-sdk/agent-core` helpers instead. Persisted ids, digests and comparison results are unchanged. The package stays Node-only until the rest of the split lands.

  Behaviour that changes:

  - A path that is not absolute is never anchored to the process directory. A working directory that is not absolute is refused where a project prompt or context reference is resolved ("The session working directory must be absolute"). A plugin path that is not absolute is refused with `PluginPathContainmentError`, and `resolveContainedRelative` refuses a relative root. `isWorkspacePathContained` answers `false` for a root or candidate that is not absolute, where two relative paths were resolved together and `repo` held `repo/a`.
  - A root-relative path that is spelled as a root on either platform (`\x`, `C:\x`) is refused on every platform; a POSIX host used to let a Windows spelling through.
  - Project state directories are kept in the spelling the host supplied, so the host's own comparison with its layout holds on every platform. A POSIX host used to get a backslash spelling back with `/`.
  - On a Windows host, the `instructions:` entries of `listFrameworkProjectContributionPaths` (their ids and their `relativePath`) are spelled with `/` (`packages/app/AGENTS.md`). Its `skill:` and `tasks:` entries pass the host's root through and keep `\`, as do the entries the CLI adds. The working directory is read with either separator, so on a POSIX host a directory name that contains a backslash is read as two segments.
  - Labels built from a layout root are spelled with one separator, never a mix. The `path` of a skipped skill is `/`-spelled for every source. An agent's `definedIn` and the `source` of a skill diagnostic are `/`-spelled for a project definition (`authorized workspace project/.robota/agents/x.md`) on every host, and take the host directory's own separators for a definition read from one (`C:\Users\me\.robota\agents\x.md`); both used to follow the host's separator. A skill's `skillDirectory` is unchanged.

  Unchanged on Windows: a memory topic `path`, the root of a project state storage, and the `system:` context reference ids keep the host's separators. Unchanged everywhere: a directory entry's name reaches the reader as it is, so on POSIX a file named `..\..\x.md` under an agents or skills root is refused as a parent-directory segment.
- be32d9b: Make the provider, org-policy, plugin and user-local modules of the framework platform-neutral. They no longer reach for the process environment, the process streams or the file system; each takes what it needs from its caller, and an absent one means the capability is off.

  - Provider environment: `$ENV:` references and a definition's default credential variable are read against the `env` the caller passes, which is either a map or a resolver function (`readProviderSettings`, `createProviderFromSettings`, `resolveEnvDefaultProvider`, `resolveActiveProvider`, `validateProviderProfile`, `buildProviderProfile`, `buildProviderSetupPatch`, `checkSettingsDocument`, `buildProviderProfilesSnapshot`, `testProviderProfileCommand`). With none, every reference reads as unset instead of falling back to `process.env`: `resolveEnvDefaultProvider` finds no provider, `readProviderSettings` throws `ProviderConfigError`, and a profile whose credential is an unset reference fails its credential check. `TProviderEnvironment` and `resolveProviderEnvironment` are exported for a host that builds its own. A session reads its `environment` option, then `host.env`. `@robota-sdk/agent-cli` always passes its environment snapshot; a host that passed none to the workflows commands gets the unset behaviour.
  - Org policy and settings check: `loadOrgPolicy` and `checkNodeHostSettingsFile` read files, so they moved to `@robota-sdk/agent-framework/node`. `formatOrgPolicyViolationMessage`, `isApiKeyPlaintext` and `checkSettingsDocument` stay on the main entry.
  - Plugins: `fs` is required, with no `NodeFileSystem` default, on `BundlePluginLoader` (third argument, after `enabledPlugins`, which may be `undefined`), `BundlePluginInstaller`, `MarketplaceClient`, `NodeHostPluginSettingsStore`, `createHostBundlePluginLoader`, `loadHostBundlePluginsFromScopes` and `loadHostBundlePluginInspectionFromScopes`, whose options are now required. Each refuses at construction without it, naming `NodeFileSystem`. A registry record refused as outside the plugin root was written to `process.stderr`; it goes to the new `onWarning` option, or the library logger when there is none. `TExecFn` returns `string | Uint8Array` instead of `string | Buffer`. A session whose `pluginDirectories` are set needs `host.files`, and throws at construction without it.
  - User-local: `fsAsync` is required on the memory and storage functions, and `activeRepositoryRoot` must be absolute (a relative one used to be resolved against the process directory). A storage root inside a repository directory whose name starts with two dots is now refused. The absolute check accepts either platform's spelling (`/x`, `C:\x`, `\\srv\share`) and does not know which one this host is, so a Node root resolves its path first, as `@robota-sdk/agent-cli` now does; a Windows `\x` otherwise takes its drive from the process and is refused as relative, and on POSIX `C:\x` is accepted as the absolute path it spells.
  - `@robota-sdk/agent-framework/node` exports `NodeFileSystem` and `NodeFileSystemAsync`.
  - `@robota-sdk/agent-command`: the provider commands (`IProviderCommandModuleOptions.env`, `providerEnvironment` of the default command modules, the startup `env`) take a map or a resolver, and no longer read `process.env` when there is none; `/provider add` with a `$ENV:` key now checks it against the same environment `buildProviderSetupPatch` does.
  - `@robota-sdk/agent-cli`, `@robota-sdk/agent-command`: pass `NodeFileSystem`, `NodeFileSystemAsync` and a stderr `onWarning` where they compose these modules, so their behaviour is unchanged; the user-local storage root is resolved against the platform before the framework sees it.
- a2d36ea: Make the settings, contribution-root and transport-settings modules of the framework platform-neutral. Settings layers and stores on the main entry no longer open a settings file; they ask the host for text and for a store, and the file-backed halves moved to `@robota-sdk/agent-framework/node`. Plugin enablement still works on the user settings file by the source's `path`, through an `IFileSystem`, so a user source with no `path` enables no plugins.

  - Settings sources: a host source is now `IHostSettingsSource` (replacing `INodeHostSettingsSource`) with `kind`, `scope`, `displayName`, an optional `path` and a required `read()` that returns the document's text, `undefined` when it does not exist, and throws when it exists but cannot be read. `readSettingsSourceText` and every settings layer read through it, so an absent, empty, corrupt or unreadable layer is classified and refused exactly as a file layer is. A host with no file system passes its own sources and stores. `createNodeHostSettingsSource` and `createNodeHostSettingsStore` moved to `/node`; the Node source reads the file the way it always did, and the store still writes owner-only.
  - Settings files: `readSettings`, `writeSettings`, `updateModelInSettings`, `deleteSettings` and `resetUserConfig` (with `IResetUserConfigResult`) moved to `/node`, unchanged. `TSettingsData` is exported from the module that defines `ISettingsDocumentStore`, and `TSettingsScope` from the scope types; both stay on the main entry.
  - `applyStatusLineSettings` and `applyAppearanceSettings` take an `ISettingsDocumentStore` instead of a settings file path, so they read and write through whatever store the host built. `@robota-sdk/agent-cli` passes a `createNodeHostSettingsStore` over the product's user settings file.
  - Contribution roots: `createNodeHostContributionSource` and `createDefaultUserContributionSources` moved to `/node`. `createContributionSourcesForProjectAccess(access, userSources)` takes the user `IContributionSource[]` the caller built, where it took a home directory and built the Node source itself; with none, a session has the trusted project's sources only.
  - Transport settings: `TransportRegistry` takes an `ITransportSettingsRepository` only. A file path string is no longer accepted; pass `createFileTransportSettingsRepository(path)` from `/node`. `createMemoryTransportSettingsRepository` stays on the main entry.
  - `readPackageVersion` moved to `/node`.
  - `@robota-sdk/agent-command`: the doctor names a host settings source that has no `path` by a slug of its `displayName` (`settings.<scope>.<slug>`, `settings.user.unnamed` when the name has no letters or digits), labels the check with that name, reports no path for it and never offers a repair for it. A source with a `path` is unchanged.
  - `@robota-sdk/agent-cli`, `@robota-sdk/agent-ui-terminal`: import the moved symbols from `/node`; behaviour is unchanged.
- a2d36ea: Move the edit checkpoint store and the session stores off the framework's main entry, so a session's checkpoints and stored sessions are typed by contracts a host with no files can implement. The package stays Node-only until the rest of the split lands.

  What a session now takes:

  - `editCheckpointStore` is an `IEditCheckpointStore` (new, on the main entry: `beginTurn`, `captureFile`, `finalizeTurn`, `list`, `countUnreadable`, `listing`, `inspect`, `restoreToCheckpoint`, `rollbackThroughCheckpoint`, the branch methods and the active-branch pointer), not the `EditCheckpointStore` class. A host that keeps checkpoints somewhere other than a project's files implements the interface; absent, a session has no checkpoints and says why, as before. `createEditCheckpointStore` options of the CLI and the terminal UI are typed the same way.
  - `IInteractiveSessionStore`, `IInteractiveSessionRecord`, `IResumableSessionSummary` and `TSessionLoadOutcome` are now exported from the main entry, so a host with no files can implement the store it passes as `sessionStore` without reaching into `@robota-sdk/agent-interface-session`. `IHostToolResultSpillStore`, the listing and resolving helpers (`scanSessionStore`, `listResumableSessions`, `resolveSessionIdByIdOrName`, `lockedSessionsNotice` and the rest) and `decorateSessionStore` stay on it; they work over any store.

  Moved to `@robota-sdk/agent-framework/node` (no longer on the main entry): `EditCheckpointStore`, `createDirectoryEditCheckpointState`, `migrateWorkspaceEditCheckpoints` and the types `IEditCheckpointStateStorage`, `IEditCheckpointMigration`, `IMigrateEditCheckpointsOptions` and `TEditCheckpointKeptPlainReason`; `createProjectSessionStore`, `createNodeHostSessionStore`, `createUserSessionStore`, `createUserPromptHistoryFile`, `createNodeToolResultSpillStore`, `sweepStaleToolResultSpillDirectories`, `WorkspaceProjectSessionStore`, `WorkspaceSessionLogSink`, `WorkspaceSessionLogSource`, `projectSessionClaimsDirectory`, `migrateWorkspaceProjectSessionLogs`, `migrateWorkspaceProjectSessionRecords` and their option and result types. They seal, read and migrate exactly as before, through `@robota-sdk/agent-session/node`. The repository's lint rule that keeps product packages from building a conversation store outside the product factory now names the same constructors on the Node entry too.
- a2d36ea: Make the workspace trust modules of the main entry platform-neutral: they no longer import `node:fs`, `node:path`, `node:crypto`, `node:child_process`, `process`, `Buffer` or `@robota-sdk/agent-file-authority`. The package stays Node-only until the rest of the split lands.

  What is now required:

  - `WorkspaceTrustService` takes `projectFiles` (`IWorkspaceProjectFiles`: `readBytes`, `listDirectory`, `inspectKind`, `createMutationBoundary`, `createStableWriter`), the host's own file operations. A service built without them, or with one of them missing, throws `WorkspaceAuthorityRequiredError` at construction. The service binds them to each authority it mints; nothing else in the framework opens a project path, and the authority brand, its records and the issuer stay unexported, so a look-alike object is refused as before.
  - A host with no file operations builds no service: it passes `createRestrictedWorkspaceProjectAccess('untrusted', cwd)` as `projectAccess`, which carries no authority and so reads and writes nothing, exactly as a Restricted session did.
  - A Node host builds a trusted session with `createNodeWorkspaceTrustService(storePath, directories)` from `@robota-sdk/agent-framework/node`, or composes `new WorkspaceTrustService({ identityResolver, store, projectFiles: createNodeWorkspaceProjectFiles() })`. Reads, listings, kinds and writes are the same root-relative, link-refusing, stable operations as before, and a write is still refused off Linux.

  Moved to `@robota-sdk/agent-framework/node` (no longer on the main entry): `createNodeWorkspaceIdentityResolver`, `createNodeWorkspaceTrustService`, `createNodeWorkspaceTrustStore`, `inspectPreTrustProjectPaths`, `supportsWorkspaceProjectMutation`, and the types `INodeWorkspaceTrustStoreOptions`, `IPreTrustProjectPathInspection` and `TPreTrustProjectPathKind`. New there: `createNodeWorkspaceProjectFiles`. New on the main entry: the types `IWorkspaceProjectFiles`, `IWorkspaceProjectMutationBoundary` and `IWorkspaceProjectStableWriter`.

  `.` and `./node` share one module instance in both the ESM and the CJS output, so an authority the Node service mints is accepted by `assertWorkspaceProjectAuthority`, `getWorkspaceProjectReader`, `getWorkspaceProjectIdentity` and `assertWorkspaceProjectMutationForAuthority` on the main entry, which `@robota-sdk/workflows` 0.0.3 calls.

  The service, the reader, the state storage, the mutation and the settings writer keep what they hold in `#` fields and methods, so no property or method of one of them, reachable at runtime, carries the host's file operations, the generations that decide an authority's liveness or the step that mints one.

  Unchanged on Windows and POSIX: the `relativePath` of a `readTextAlongAncestors` entry and the `projectRelativePath` of a state storage keep the separator of the host's own root.
- 42d595e: Split `@robota-sdk/agent-tools` into a platform-neutral main entry and a Node-only `@robota-sdk/agent-tools/node`.

  - `@robota-sdk/agent-tools/node` (new, `"browser": null`) holds what touches a host: `createShellTool`, `createBashTool`, `createReadTool`, `ReadByteLimitError`, `ReadCancelledError`, `createWriteTool`, `createEditTool`, `createGlobTool`, `createGrepTool`, `GrepIsolationError`, `webFetchTool`, `createWebFetchTool`, `DEFAULT_OS_SANDBOX_SETTINGS`, `detectOsSandbox`, `OsSandboxClient`, `bubblewrapArguments`, `protectedWorkspaceEntries`, `seatbeltProfile`, their option and status types, and the new `createNodeWorkspaceHostFiles`. `fast-glob`, `@robota-sdk/agent-process` and `@robota-sdk/agent-file-authority` are reached only from it. Import these from `/node`.
  - The main entry keeps `createFunctionTool`, `createZodFunctionTool`, `createAskUserQuestionTool`, `createToolSearchTool`, `matchDeferredTools`, the sandbox ports, `E2BSandboxClient`, `InMemorySandboxClient`, `applyWorkspaceManifest`, retrieval and computer use, and the option types of the built-in tools. Its source reaches no Node built-in or Node global: `AskUserQuestion` ids come from `randomId`, `E2BSandboxClient` decodes a binary file read with `TextDecoder` (a leading byte-order mark is kept, as before), and `PageComputerDriver` encodes screenshots with `btoa`.
  - `applyWorkspaceManifest` no longer reads the host itself. The `hostRoot` option is replaced by `hostFiles` (`IWorkspaceHostFiles`: `resolve`, which turns a `src` into a host path, `readText`, `readDirectory`). Absent, a manifest that names a `localFile` or `localDir` entry is refused before any entry is applied, with an error naming `hostFiles`; a manifest with no local entry still applies. `createNodeWorkspaceHostFiles(root)` from `/node` is the Node implementation, and `agent-framework` passes it with the session's working directory.
  - Temporary: the main entry still re-exports the eleven Node names that the published `@robota-sdk/workflows` 0.0.3 (bundled by `agent-cli`) imports from it, and keeps `"browser": null`. They leave with the next workflows release, and the main entry becomes platform-neutral then.
  - `agent-tool-defaults`, `agent-framework` and `agent-cli` import the Node tools and the OS sandbox from `@robota-sdk/agent-tools/node`.

### Patch Changes

- 51ad6a4: Children in their own session for secure mode (issue #3679). Nothing turns secure mode on yet, so
  spawning in every product process is unchanged except for the pull-request opener below.

  `@robota-sdk/agent-core/node` adds the child-session policy: `enableOwnChildSessions()` (one-way,
  process-wide, nothing on Windows), `withChildSession(options)`, `execFileInChildSession(...)`,
  `endWithProcess(child)` and `signalChildGroup(child, signal)`, with `resetChildSessionsForTesting()`
  in `@robota-sdk/agent-core/testing`. While the policy is off each returns or runs exactly what the
  caller did before. While on, a child leads its own session and process group, may not inherit a
  terminal descriptor, and its group is killed when the process ends. Command hooks, the identity
  readers, stdio MCP servers, git, the sandbox, background tasks and the CLI's own children use it; the
  terminal handover (`/editor`, `/keybindings`, `/shell`, the workspace-move re-exec) does not.

  Breaking: `removeProcessScopedDirectoriesNow()` is renamed `runProcessEndNow()`, since it now also
  ends the groups of children in their own session. What to do: call `runProcessEndNow()` where a
  crash handler called the old name.

  Plain-mode changes in `@robota-sdk/agent-cli`: the session view opens a pull request with the
  product's own browser opener instead of the `open` package, which is no longer a dependency. macOS
  still runs `open <url>`; Linux runs the `xdg-open` found on `PATH`; Windows runs
  `rundll32 url.dll,FileProtocolHandler <url>` rather than PowerShell's `Start`; and only an https
  link opens. That opener, which sign-in also uses, is now started detached and let go: it settles once
  the opener has started rather than when it exits (it no longer fails after 15 seconds when
  `xdg-open` stays in the foreground), and it is never ended with the process. What to do: nothing.
- bc8de21: Rolling back through a session's first checkpoint now survives a resume. The next turn after such a
  rollback starts a fresh root line, as documented, but the saved session kept no pointer for that
  cleared head, so a resumed session continued the line that was rolled back. The session record now
  saves `activeBranch` as `{ branchId, checkpointId: null }` for it, and `IActiveBranchPointer.checkpointId`
  is `string | null`.

  What to do: code that reads `activeBranch.checkpointId` handles `null`, which means the head was
  cleared on purpose, not that the pointer is missing.
- eabce48: A record a store that seals does not verify as the owner's is never resumed, chosen or vouched for
  without the owner's word.

  - Resume: `-c` continues the newest verified session and stops when a newer unverified one exists
    (asking at a terminal, exiting elsewhere). `-r` takes a verified or plain record's exact id, then
    such a record's name, then any other record's id, and refuses a text that is both a verified
    record's name and the id of a record that is unverified or does not read
    (`ambiguousSessionNameMessage`); a store that never seals has no verified record, so there an
    exact id answers before a name and nothing is refused as ambiguous. Breaking:
    `resolveSessionIdByIdOrName` returns a `TSessionIdResolution` (`found`, `ambiguous` with `namedId`
    and `otherId`, `not-found`) instead of an id. An unverified id, or one picked in the picker, is
    shown in fixed text (`unverifiedSessionNotice`, `UNVERIFIED_SESSION_QUESTION`) and asked about —
    before startup only when stdin, stdout and stderr are all a terminal; a yes hands the session the
    digest of exactly the bytes shown. Surfaces with no one to ask refuse
    it, a served switch with the new change-refusal code `unverified`. Listings put unverified records
    after verified ones, the picker marks them first and cuts their names short, and
    `session list --json` adds `authorship`.
  - Forks: a child handed a sealed record runs it only when the parent held it as the owner's, and
    reports each save of it as the new `record_saved` member of
    `TSubagentWorkerChildMessage`, and the parent vouches for the last one once the child is gone, when
    the job started from the owner's own record and no save was refused.
  - Migration: `secure migrate` offers once, at the end of a finished interactive run, to mark the
    sessions it sealed from plaintext (`sealedRecords` on the migration results) as yours. Each store
    is marked on its own; one it could not reach is named, and records the keys locked before marking
    are said to be not marked, to be marked when resumed, apart from changed ones.

  What to do: handle `unverified` and `record_saved` where you switch on `TSessionChangeRefusalCode`
  or `TSubagentWorkerChildMessage`, and read `resolveSessionIdByIdOrName`'s `status`.
- eabce48: Session stores claim the sessions a process runs, and a store that seals says whose each record is.

  - Breaking: `IInteractiveSessionStore.claim(id, { fresh })` and `hasWriter(id)` are required.
    `claim` reads the record as the hold read a running session restores from and claims the id; a
    second claim, or a claim of a record handed to a subagent process that may still save it, throws
    `SessionClaimedError` (`isSessionClaimedError`, from `@robota-sdk/agent-session`; reasons
    `claimed`, `released`, `exported`), and a save of a claimed id must carry its live claim
    (`ISessionSaveOptions.claim`), so a one-off save of a running session's id (a rename or a handoff
    receive from elsewhere) is refused. `hasWriter` says whether a claim or such an export stands for
    the id. `NodeSessionStore` and the project store claim whether or not they seal.
  - A store that seals tags what an unlocked process writes with an authorship tag only the unlocked
    keys make, and every `valid` outcome carries `authorship: 'verified' | 'unverified'`, the `digest`
    of the stored bytes, and `diverged: true` for a running session's id whose file something
    unverifiable changed. Its sealing-only operations are one member, `authorship?: ISessionAuthorship`
    (`adopt`, `heldDigest`, `exportEnded`, `onUnlock`), absent from a store that never seals; `adopt`
    raises exactly the bytes with that digest and never a record handed to a process that may still
    save it (`'adopted' | 'pending' | 'changed' | 'exported'`). The token `exportHeld` hands a child
    says whether the store held the record as the owner's, and the child reads it as verified only then.
  - New: `ISessionSaveOptions.provenance`, `ISessionExportOptions.handoffOnly`,
    `IResumableSessionSummary.authorship`. `StoredSessionRecords` reaches a store's files through one
    adapter, `IStoredSessionFiles`, and keeps its bookkeeping internal. `decorateSessionStore`
    (`@robota-sdk/agent-framework`) wraps a store without dropping a member.

  What to do: a session store of your own implements `claim` and `hasWriter`. A store that keeps its
  records plain writes no authorship and has no `authorship` member.
- eabce48: Every `InteractiveSession` claims its record and restores only from the claim's read.

  - Breaking: a session store that offers no `claim` is refused when the session is built, and so is
    one given to the in-process subagent runner. `restoreSessionRecordIntoSession` takes the read to
    restore from (a claim's, or a write-only child's of its handed record) and refuses an unverified
    one; it no longer reads the store itself.
  - A record a store that seals calls unverified is refused (`SessionAuthorshipRefusedError`,
    `isSessionAuthorshipRefusedError`: fixed text, nothing the record says) unless the new
    `acceptedDigest` option names exactly its bytes. Those bytes are raised to the owner's only once the
    session has restored from them, and never by `--fork-session`, whose new record is the owner's.
    `checkRestoredRecord` judges the record the session actually restores.
  - Every save of the session's id carries the claim, and every way the session ends releases it —
    `releaseSessionClaim()` for a host that stops waiting on a shutdown. A pool asked for an id
    something here still holds refuses with the new change-refusal code `still_closing`
    (`SESSION_STILL_CLOSING_MESSAGE`, or the store's words for a record a subagent may still save:
    `claimedSessionMessage`).
  - Attach to a fork is no longer offered, and is refused with the reason, while a job in this process
    runs the fork or a child it was handed to may still save it: attaching opens the record as a second
    session, a second writer. Breaking: `ICreateExecutionWorkspaceSnapshotInput.sessionHasWriter` and
    `IResolveExecutionAttachInput.hasWriter` are required, and both read the store's `hasWriter`.
  - When something the session cannot verify changes its record on disk, the session stops saving that
    id and starting work on its own, saves its whole state once under a new id as the owner's, and
    says which. A save only the locked keys refused is tried again at the unlock, and a session that
    ends while either refusal stands, or whose copy could not be written, writes that copy as it ends.

  What to do: give a session store of your own `claim`; handle `still_closing` where you switch on
  `TSessionChangeRefusalCode`.
- bc8de21: `NodeToolResultSpillStore` and `createNodeToolResultSpillStore` require `parentDirectory`, an existing
  owner-only directory the host owns, and no longer fall back to a private directory under the shared
  operating-system temporary directory. Spilled tool results are conversation content, so they never go
  anywhere the host did not choose.

  What to do: pass your own owner-only directory (the CLI passes one in its state root). The store's
  directory in it is removed by `shutdown()`, when the process ends without reaching it, and, after a
  kill, by `sweepStaleToolResultSpillDirectories(parent)`.
- 830d3d2: Bind CLI and desktop workspace approval to a live root broker and route project file operations through its retained folder authority.
- 0a677e9: Make model-native web search a provider construction option. Sessions no longer switch it on (`IAIProvider.configureNativeWebTools` is removed); an Anthropic profile enables it with `options.nativeWebTools.webSearch`, and a provider definition declares the hosted web tools it supports in `nativeWebTools`. The CLI turns native web search on by default for every definition that declares it, unless the profile sets `nativeWebTools` itself.
- 0a677e9: Remove the built-in `WebSearch` tool, its `IWebSearchProvider` port and the Brave adapter (`webSearchTool`, `createWebSearchTool`, `createBraveSearchProvider`). Web search now comes from model-native provider search and from MCP servers. `createDefaultTools` holds only tools that need no external service or adapter: its `retrievalAdapter` and `computerDriver` options are gone, as is the framework's `retrievalAdapter` session option; a composition root that has such an adapter builds `createRetrievalTool` / `createComputerTool` itself.
- 44e9640: Serialize cooperating session record mutations and marker transitions with a crash-released per-session operation lock. Marker construction now requires a host lock, and hosts must stop older writers before sharing their session directory with the new version. Forced release does not stop a running writer or its children.
- 4e4c92a: Enumerate trusted Windows project directories through retained, root-relative directory handles while refusing links and changed directory identities. Windows network, UNC and device paths are refused until their ancestor and identity guarantees are verified.
- 6ba10ef: Resolve Windows short and long Git common-directory paths to the same trusted identity without changing how Git interprets the caller's environment.
- Updated dependencies [bc8de21]
- Updated dependencies [51ad6a4]
- Updated dependencies [bc8de21]
- Updated dependencies [bc8de21]
- Updated dependencies [bc8de21]
- Updated dependencies [bc8de21]
- Updated dependencies [eabce48]
- Updated dependencies [bc8de21]
- Updated dependencies [eabce48]
- Updated dependencies [bc8de21]
- Updated dependencies [eabce48]
- Updated dependencies [bc8de21]
- Updated dependencies [82663df]
- Updated dependencies [bc8de21]
- Updated dependencies [bc8de21]
- Updated dependencies [04c3233]
- Updated dependencies [9bc13f9]
- Updated dependencies [45c11a2]
- Updated dependencies [830d3d2]
- Updated dependencies [0a677e9]
- Updated dependencies [5b46d43]
- Updated dependencies [fab48ad]
- Updated dependencies [ea0e424]
- Updated dependencies [ee7f7ef]
- Updated dependencies [a2d36ea]
- Updated dependencies [0fec62f]
- Updated dependencies [b7b6cd0]
- Updated dependencies [8069d0e]
- Updated dependencies [f5e3057]
- Updated dependencies [d8cb04f]
- Updated dependencies [42d595e]
- Updated dependencies [437ca9e]
- Updated dependencies [0a677e9]
- Updated dependencies [44e9640]
- Updated dependencies [b56b5a9]
- Updated dependencies [1c19435]
- Updated dependencies [4e4c92a]
  - @robota-sdk/agent-core@3.1.0
  - @robota-sdk/agent-tools@3.1.0
  - @robota-sdk/agent-executor@3.1.0
  - @robota-sdk/agent-interface-session@3.1.0
  - @robota-sdk/agent-session@3.1.0
  - @robota-sdk/agent-interface-analytics@3.1.0
  - @robota-sdk/agent-interface-execution@3.1.0
  - @robota-sdk/agent-file-authority@3.1.0
  - @robota-sdk/agent-tool-defaults@3.1.0
  - @robota-sdk/agent-interface-transport@3.1.0
  - @robota-sdk/agent-interface-command@3.1.0
  - @robota-sdk/agent-interface-session-mobility@3.1.0
  - @robota-sdk/agent-roundtable@3.1.0

## 3.0.7
### Patch Changes

- Republish the 3.0.6 changes as 3.0.7. `@robota-sdk/agent-framework@3.0.6` did not appear on the npm registry until about an hour after the other 3.0.6 packages, so the packages that depend on it could not be installed during that time.
- Updated dependencies
  - @robota-sdk/agent-core@3.0.7
  - @robota-sdk/agent-executor@3.0.7
  - @robota-sdk/agent-file-authority@3.0.7
  - @robota-sdk/agent-interface-analytics@3.0.7
  - @robota-sdk/agent-interface-command@3.0.7
  - @robota-sdk/agent-interface-execution@3.0.7
  - @robota-sdk/agent-interface-session@3.0.7
  - @robota-sdk/agent-interface-session-mobility@3.0.7
  - @robota-sdk/agent-interface-transport@3.0.7
  - @robota-sdk/agent-roundtable@3.0.7
  - @robota-sdk/agent-session@3.0.7
  - @robota-sdk/agent-tool-defaults@3.0.7
  - @robota-sdk/agent-tools@3.0.7

## 3.0.6
### Patch Changes

- Updated dependencies
- Updated dependencies
- Updated dependencies [7c4eb0d]
  - @robota-sdk/agent-session@3.0.6
  - @robota-sdk/agent-file-authority@3.0.6
  - @robota-sdk/agent-tools@3.0.6
  - @robota-sdk/agent-tool-defaults@3.0.6
  - @robota-sdk/agent-core@3.0.6
  - @robota-sdk/agent-executor@3.0.6
  - @robota-sdk/agent-interface-analytics@3.0.6
  - @robota-sdk/agent-interface-command@3.0.6
  - @robota-sdk/agent-interface-execution@3.0.6
  - @robota-sdk/agent-interface-session@3.0.6
  - @robota-sdk/agent-interface-session-mobility@3.0.6
  - @robota-sdk/agent-interface-transport@3.0.6
  - @robota-sdk/agent-roundtable@3.0.6

## 3.0.5
### Patch Changes

  - @robota-sdk/agent-core@3.0.5
  - @robota-sdk/agent-executor@3.0.5
  - @robota-sdk/agent-file-authority@3.0.5
  - @robota-sdk/agent-interface-analytics@3.0.5
  - @robota-sdk/agent-interface-command@3.0.5
  - @robota-sdk/agent-interface-execution@3.0.5
  - @robota-sdk/agent-interface-session@3.0.5
  - @robota-sdk/agent-interface-session-mobility@3.0.5
  - @robota-sdk/agent-interface-transport@3.0.5
  - @robota-sdk/agent-roundtable@3.0.5
  - @robota-sdk/agent-session@3.0.5
  - @robota-sdk/agent-tool-defaults@3.0.5
  - @robota-sdk/agent-tools@3.0.5

## 3.0.4
### Patch Changes

  - @robota-sdk/agent-core@3.0.4
  - @robota-sdk/agent-executor@3.0.4
  - @robota-sdk/agent-file-authority@3.0.4
  - @robota-sdk/agent-interface-analytics@3.0.4
  - @robota-sdk/agent-interface-command@3.0.4
  - @robota-sdk/agent-interface-execution@3.0.4
  - @robota-sdk/agent-interface-session@3.0.4
  - @robota-sdk/agent-interface-session-mobility@3.0.4
  - @robota-sdk/agent-interface-transport@3.0.4
  - @robota-sdk/agent-roundtable@3.0.4
  - @robota-sdk/agent-session@3.0.4
  - @robota-sdk/agent-tool-defaults@3.0.4
  - @robota-sdk/agent-tools@3.0.4

## 3.0.3
### Patch Changes

  - @robota-sdk/agent-core@3.0.3
  - @robota-sdk/agent-executor@3.0.3
  - @robota-sdk/agent-file-authority@3.0.3
  - @robota-sdk/agent-interface-analytics@3.0.3
  - @robota-sdk/agent-interface-command@3.0.3
  - @robota-sdk/agent-interface-execution@3.0.3
  - @robota-sdk/agent-interface-session@3.0.3
  - @robota-sdk/agent-interface-session-mobility@3.0.3
  - @robota-sdk/agent-interface-transport@3.0.3
  - @robota-sdk/agent-roundtable@3.0.3
  - @robota-sdk/agent-session@3.0.3
  - @robota-sdk/agent-tool-defaults@3.0.3
  - @robota-sdk/agent-tools@3.0.3

## 3.0.2
### Patch Changes

  - @robota-sdk/agent-core@3.0.2
  - @robota-sdk/agent-executor@3.0.2
  - @robota-sdk/agent-file-authority@3.0.2
  - @robota-sdk/agent-interface-analytics@3.0.2
  - @robota-sdk/agent-interface-command@3.0.2
  - @robota-sdk/agent-interface-execution@3.0.2
  - @robota-sdk/agent-interface-session@3.0.2
  - @robota-sdk/agent-interface-session-mobility@3.0.2
  - @robota-sdk/agent-interface-transport@3.0.2
  - @robota-sdk/agent-roundtable@3.0.2
  - @robota-sdk/agent-session@3.0.2
  - @robota-sdk/agent-tool-defaults@3.0.2
  - @robota-sdk/agent-tools@3.0.2

## 3.0.1
### Patch Changes

  - @robota-sdk/agent-core@3.0.1
  - @robota-sdk/agent-executor@3.0.1
  - @robota-sdk/agent-file-authority@3.0.1
  - @robota-sdk/agent-interface-analytics@3.0.1
  - @robota-sdk/agent-interface-command@3.0.1
  - @robota-sdk/agent-interface-execution@3.0.1
  - @robota-sdk/agent-interface-session@3.0.1
  - @robota-sdk/agent-interface-session-mobility@3.0.1
  - @robota-sdk/agent-interface-transport@3.0.1
  - @robota-sdk/agent-roundtable@3.0.1
  - @robota-sdk/agent-session@3.0.1
  - @robota-sdk/agent-tool-defaults@3.0.1
  - @robota-sdk/agent-tools@3.0.1

## 3.0.0
### Major Changes

- 9c19c50: `/fork [name] [--same-dir]` copies the live conversation into a background session.

  The session writes a copy of its own record under a fresh id — messages, system prompt, tool schemas
  and full history, and deliberately not the sandbox snapshot, goal, plan or branch — then spawns a
  background job carrying only `resumeSessionId`. The child restores that record itself, so no
  conversation crosses the child-process boundary and the worker start payload's key set is unchanged.
  The background panel gains an `attach` control that switches the terminal onto the forked session; it
  is a view switch, never a merge, and a missing record or a terminal task is refused with the task's
  own status.

  **`@robota-sdk/agent-framework` is `major` for one reason: `ICommandHostSessionAccess` gains a
  required member.** `forkSession({ name? })` is not optional, so an external implementation of that
  role port stops compiling until it adds the method. Every other change in this set is additive:

  - `agent-interface-execution` — `TExecutionControl` gains `'attach'`.
  - `agent-interface-command` — `TCommandUiIntent` gains `{ type: 'switch-session'; sessionId }`.
  - `agent-subagent-runner` — `ISubagentWorkerComposition` gains the optional `openSessionStore`, and
    the worker resumes a record when the job names one. A composition that registers no store and
    receives no `resumeSessionId` behaves exactly as before.
  - `agent-framework` also gains the fork-record builder, `SessionTurnMemory`, and
    `IAgentBackgroundTaskRequest.resumeSessionId?`; `loadSessionRecord` now returns
    `restoredSystemPrompt`, which makes a record field that was written and never read take effect on
    restore.
  - `agent-executor`, `agent-command`, `agent-transport-tui`, `agent-cli` — the spawn input, the
    `/fork` module and the attach control that carry it to the surface.
- 818f0c8: `createSession` and `ICreateSessionResult` are no longer exported from the package root.

  **Migration — `createSession`.** Use `InteractiveSession`, or `createAgentRuntime().createSession(IHeadlessSessionOptions)`, or `createQuery()`. It was the low-level assembly seam, not the intended session entry point; the session-creation route is unchanged for consumers already using one of those three.

  **Migration — `ICreateSessionResult`: there is none, and that is stated rather than glossed.** The package's `exports` map exposes only `.` and `./testing`, so the assembly barrel that still declares the type is unreachable from outside the package. A released consumer importing this type has no replacement path and must stop referring to it. What it _named_ is largely still reachable — its `session` field is a `Session`, which `@robota-sdk/agent-session` exports and which `InteractiveSession.getSession()` returns — so the loss is the aggregate type itself, not the things it described. This is the break the `major` bump declares.

  **Impact on published consumers differs between the two symbols, and the earlier draft of this note got it wrong.** Resolved against the published `3.0.0-beta.79` `dist/node/index.d.ts` (466 exported names), not against the source barrel:

  - `createSession` is **absent** from the published surface. It was root-exported on 2026-08-16, after the 2026-07-06 release, so no released consumer can be calling it.
  - `ICreateSessionResult` **is published** — root-exported since 2026-06-14 and present at the release commit. Removing it is a genuine break to the published type surface, which is what the `major` bump declares.

  Neither fact is the reason for the removal. `.agents/project-structure.md` § Forward-Provisioned Surface Rule bans consumer-count reasoning about a public surface at any count. The reason is that the surface does not fit the design — `ICreateSessionOptions` is a 60-field internal projection target, and the 2026-03-26 SDK scope redesign already decided this factory is internal. The published-surface facts are recorded so a consumer can tell which removal can affect them, not to justify either.

  `ICreateSessionOptions` remains exported: four packages read indexed-access types off it as the option SSOT, and it is this package's own type.

  Closes issue #2270's export half. Its no-opt-out half stays open against issue #2238 — this change does **not** make the unconditional executor seeding safe, and the SPEC deliberately declines to reinstate that argument even though the un-export makes it literally true again.
- 9368d00: Advisor escalation: the main model can consult a second model at the decision points it chooses.

  With an advisor configured (`--advisor <profile>[:<model>]`, or the `advisorModel` setting that
  `/advisor` saves; the flag wins), the session gets an `Advisor({ question? })` tool. The advisor reads
  the whole conversation — system prompt, messages, tool calls and results — serialized into one prompt
  and sent with `toolChoice: 'none'`, truncated from the front to fit its window with the system prompt
  kept, and declines when even that does not fit. Its answer comes back framed as guidance to verify;
  an empty or refusing answer reads as declined. Calls are limited to two per turn and a fixed number
  per session, parallel calls in one round share those limits, and a repeated question in the same
  turn returns the earlier answer. A request that was sent counts even when the provider failed (the
  decline is reported by class, never by its text); only a call declined before sending gives its slot
  back.

  Advisor usage, including in-process subagents', is recorded where each turn's usage is recorded —
  the persisted session history, under the advisor's own provider and model — so `/cost`, usage reports
  and resumed sessions include it. `/cost` now totals that history and prices each part on its own
  model, showing "mixed" when more than one model was priced.

  `/advisor <model>` and `/advisor off` change only where calls go, never the tool list, so the main
  model's prompt cache is not invalidated mid-session; the tool is added only when a session starts
  with an advisor. Sending history to a destination (provider type and endpoint host) the main model
  does not already use needs a one-time consent per destination, kept in the user settings file; a
  refusal is remembered for the session. The organization's `allowedProviders` applies, and
  `PRODUCT_DISABLE_ADVISOR=1` turns it off completely. In-process subagents inherit the advisor, bound
  to their own conversation; child-process subagents do not get it.

  **`@robota-sdk/agent-framework` is `major` for one reason: `ICommandHostSessionAccess` gains a
  required member,** `getSessionUsage()`, the session's persisted usage records. An external
  implementation of that role port stops compiling until it adds the method. The rest is additive.

  - `agent-session` — `formatConversationEntries`, the one text rendering of a conversation, now used
    by compaction too. It keeps tool calls and results, marks a user message a peer session sent
    (`user [from "peer:<id>"]`), and JSON-encodes every message onto one line so no content can forge
    another entry; compaction previously flattened all of this. `Session.getProvider()` returns the
    provider the session currently uses.
  - `agent-framework` — `AdvisorController`, `createAdvisorTool`, the advisor spec helpers, provider
    destinations (`describeProviderDestination`, `rememberProviderDestination`), `getSessionUsage` and
    `ISessionUsageRecord`, the `onUsageRecorded` session option, and the optional `advisor` command
    host adapter. Session assembly binds a host-supplied Advisor tool to the session holding it.
  - `agent-command` — the `/advisor` command module; `/cost` reads the session's persisted usage.
  - `agent-cli` — the `--advisor` flag, `advisorModel` setting, per-destination consent store and kill
    switch.
  - `agent-ui-terminal` — a usage line from another source (the advisor, a background task) names that
    source and leaves out the context window it does not have.
  - `agent-session-analytics` — personal usage counts an advisor call's tokens and cost toward its
    turn without counting it as a turn.
- f336838: One permission evaluation order for every caller. The interactive session, background tasks and
  subagents used to run two different resolvers, so the same call could be decided differently
  depending on who made it. They now share `evaluatePermission`, and a background policy only adds a
  ceiling, an ask-everything flag and the task's own lists to it:

  deny → caller ceiling → unevaluable deny (ask) → never-auto-approve set (ask) → ask-everything →
  bypassPermissions → allow → mode.

  - **`ask` rules.** `permissions.ask` patterns always ask, in every mode including
    `bypassPermissions`. They are matched per command like a deny rule, and are validated at
    construction alongside `allow` and `deny`.
  - **Never auto-approved, bypass included:** removing a critical path with `rm`/`rmdir` (the root, a
    top-level directory, home, the working directory or a parent), and a modify-class write into
    `.git`, the configured project-state directory, `.claude`, `.agents`, `.mcp.json`, `.gitconfig`, `.npmrc` or a shell rc file.
    Files inside an isolated worktree (`the configured project-state directory/worktrees/<name>/…`) are ordinary files. With no
    approver attached, an ask is a denial.
  - **A ceiling is checked before bypass and before any ask.** A subagent's `inherit-allowlist` ceiling
    is now the parent's *effective* rules, read live at spawn: settings, preset lists and command
    auto-allows. It used to be the raw settings file. An unevaluable deny under a policy now asks,
    like everywhere else, where it used to deny outright; with no approver it is still a denial.
  - **Settings layers union `permissions.allow`**, as they already did `deny`. A checked-in project
    file no longer silently discards the user's allow list.
  - **Print mode, `createQuery()` and headless sessions default to `default` mode**, not
    `bypassPermissions`. They have no approver, so a call that would ask is denied. Pass
    `--permission-mode` / `permissionMode: 'bypassPermissions'` explicitly for unattended runs.

  **Breaking:**
  - `@robota-sdk/agent-core` removes `resolvePermissionByPolicy` and `TPermissionPolicyDecision` in
    favour of `projectPermissionPolicy` plus `evaluatePermission`'s new `context` argument.
  - `@robota-sdk/agent-framework` changes the settings merge rule for `permissions.allow`, and the
    default permission mode of `createQuery()` and headless sessions.
- 9843fe6: Sign in to a remote MCP server from inside a session, and use its tools without restarting.

  - **`/mcp login <server> [--no-browser]`** runs the same per-server OAuth sign-in as
    `robota mcp login` (discovery checks, PKCE, `state`, RFC 9207 `iss`, RFC 8707 resource, the
    loopback listener, the lock-guarded store). It opens the browser through the argv opener; with
    `--no-browser`, or when no browser can be opened, it shows the authorization URL and asks for the
    redirect URL in the session's own prompt (masked), held to the same rules as a pasted redirect in
    the terminal. A failed, refused, timed-out or cancelled sign-in changes nothing and is reported by
    a fixed reason only. `/mcp login <server> --client-secret` is refused: a secret is never typed into
    a session, and `robota mcp login <server> --client-secret` is named instead (also after a failed
    token exchange for a pre-registered client). `/mcp` stays user-only (`modelInvocable: false`).
  - **Connected in the same session:** after a sign-in, a server that could not connect for want of
    one goes through the normal admission (approval, fingerprint, trust) and connects, and its tools
    are offered from the next message; a server that was already connected is admitted again and
    reconnects, and its authenticator drops what it held and reads the new credential. A tool left out
    because the session already has its name is reported, and only tools actually added get
    provenance. In browser mode the authorization URL is shown in the session prompt before the
    browser opens, where the user can also choose to paste the redirect instead or cancel.
  - **`runMCPOAuthLogin`** takes `readRedirectWhenBrowserFails`: when `openBrowser` rejects, the
    loopback listener stops and the pasted redirect is read instead, for the same redirect URI. The
    loopback listener's time limit now runs from its first `wait()` — once the authorization page is
    handed over — so time spent at a prompt before the browser opens does not count against it.
  - **`Session.addTools`** (and `ICommandSessionTools.addTools`) offers tools that became usable
    mid-session, through the same permission gate and — via `ISessionOptions.wrapAddedTools`, which
    `createSession` sets — the same edit-checkpoint and reversible-execution wraps as the assembled
    tools. A name the session already has is left out, never replaced. Calls are serialized, and tools
    added while a turn runs are applied when the next turn starts, so a turn's rounds all see one
    tool list and the prompt cache misses once, at that boundary.
  - **Breaking (`agent-framework`, major):** `addTools` is a new required member of the
    `ICommandSessionTools` role port (and so of `ICommandSessionRuntime`). A host that implements the
    port itself must add it; one that passes an `agent-session` `Session` already has it.
  - **`ICommandMCPActivationAdapter.oauthLogin`** (`ICommandMCPOAuthLoginRequest`,
    `ICommandMCPOAuthLoginResult`, `ICommandMCPOAuthRedirectPrompt`) is the port behind it.
  - The sign-in notice and `/mcp status` now suggest `/mcp login <server>` in a session and
    `robota mcp login <server>` in a terminal; the server's name is shown only when it is safe to paste
    into any shell, otherwise `<server>`.
- 6ae3f28: A served runtime can list its workspace's sessions, start a new one and switch to another without the
  process or any client connection restarting. The GUI shows them in a sessions sidebar.

  - `agent-interface-session` is **`major`** for two reasons:
    - It adds `ISessionListing`, `ISessionDirectory` and `ISessionSwitchedEvent`.
    - `IInteractiveSessionEvents` gains a required `session_switched` event. An exhaustive map over the
      event names stops compiling until it classifies the new event.
  - `agent-transport` is **`major`** for the same kind of reason:
    - It adds the wire messages `list-sessions` → `sessions`/`sessions_error`, `new-session`,
      `switch-session`, and the broadcast `session_switched`.
    - It adds a `sessionDirectory` handler option. A refusal to switch comes back as a
      `protocol_error` carrying the reason.
    - An exhaustive map over message types must add the new variants.
  - `agent-transport-ws` passes a configured `sessionDirectory` to every connection.
  - `agent-framework` is **`major` because `IRuntimeHostHandle.session` is now a `SessionSlot`**, not the
    `InteractiveSession`, and `bindTransports` receives the slot.
    - The slot is an `IInteractiveSession` that forwards to the current session. Members outside that
      interface are read through `host.session.current`, which changes on a switch.
    - Adds `InteractiveSession.whenInitialized()`.
    - Exports `listUnreadableSessions`.
  - `agent-ui-web` is **`major`**:
    - `IWsSessionState` gains session listing state and actions.
    - It adds a `SessionSidebar`.
    - `/resume` opens the sidebar.
  - `agent-cli`: `robota --serve` provides the session directory, and refuses a switch that would lose
    work in progress. External-event grants belong to the run: a switch reopens them on the new session,
    as the TUI already does.
  - External-event grant history (spent tokens, rate windows, revocations) belongs to the run. The new
    option `externalEventGrantHistory` (from `createExternalEventGrantHistory()`) is shared by every
    session that a served runtime or the TUI builds. A session switch therefore replays no spent token
    and resets no rate limit. The TUI previously had this gap when it switched sessions.
- 807d161: **BREAKING — ARCH-010: the execution root is a required contract field, and the containment guard now fails closed.**

  The file-tool containment guard was fail-open: with no root configured it answered "allowed". A tool
  built with no `cwd` therefore had no boundary — measured, a `Read` constructed that way returned the
  contents of `/etc/hostname` — and the child-process subagent worker called `createDefaultTools()` with
  no argument at all, so subagents got exactly that. Three independent auditors found three different
  symptoms of this one missing field.

  **Removed — seven context-free tool singletons.** `readTool`, `writeTool`, `editTool`, `globTool`,
  `grepTool`, `shellTool`, `bashTool` are gone from `@robota-sdk/agent-tools`. A module-level instance is
  bound at import time and can carry no containment root, so after the guard was inverted they could only
  refuse everything.

  Migrate to the factory of the same name, passing the directory the tool is allowed to work in:

  ```ts
  // before
  import { readTool, globTool } from '@robota-sdk/agent-tools';
  const tools = [readTool, globTool];

  // after
  import { createReadTool, createGlobTool } from '@robota-sdk/agent-tools';
  const cwd = process.cwd(); // or the workspace this agent is scoped to
  const tools = [createReadTool({ cwd }), createGlobTool({ cwd })];
  ```

  `webFetchTool`, `webSearchTool` and `askUserQuestionTool` are unchanged — they touch no filesystem, so
  there is no root to contain them by.

  **`cwd` is now REQUIRED** on `ISandboxToolOptions`, `IContainedBuiltinToolOptions` (and everything
  extending them), `ICreateDefaultToolsOptions`, `ISessionOptions` and `ISubagentOptions`. The `= {}`
  default parameter was removed from every builtin factory — that default was the mechanism by which
  "forgot the root" was legal. `new Session({...})` without `cwd` no longer compiles, and also throws at
  construction, because a required field is only required to a TypeScript caller.

  **`Session` no longer reads `process.cwd()`.** It uses the root it was given, and `getCwd()` exposes it
  so a fork or subagent asks the session instead of re-deriving a root that can disagree with it.

  **Behavioural change even for callers that already passed a root**: a tool that somehow reaches the
  guard with no root now REFUSES with an explicit error ("no containment root is configured … this is an
  assembly bug, not a path problem") instead of allowing the access.
- e82215f: **ARCH-011: replace the ambiguous transport lifecycle stub with executable conformance.**

  `ITransportAdapter` now requires a frozen `service | runner` lifecycle descriptor. `start()` resolves
  at the concrete transport's documented readiness boundary; start before attach and repeated active
  start reject a stable lifecycle error, repeated stop is safe, and stopped adapters can reattach and
  restart.

  Runner adapters launch separately and expose a typed terminal outcome through
  `waitForCompletion()`. The registry accepts base adapters, rejects duplicate names, keeps
  configuration as an optional capability, returns complete ordered records whose pending slots become
  registry-owned `abandoned` outcomes on stop/rollback, and exposes a real-runner-only first-failure
  wait. It serializes startup/stop, rejects active restart before mutation, and reverses partial startup
  from the currently failing adapter with typed safe rollback details. Runtime host and serve mode
  propagate real nonzero runner results without treating normal shutdown abandonment as failure.

  HTTP, MCP, both WebSocket adapters, WebRTC, and headless invoke one shared public conformance kit.
  The former `TuiTransport` export is removed because it ignored the attached session; use `renderApp`
  or `TuiInteractionChannel`, which honestly own their session lifecycle.
- 52b7346: **BREAKING — ARCH-012: three `IInteractiveSession` members become required, and the conformant test double moves.**

  `isInitialized`, `getPendingCount` and `getActiveDriverId` were OPTIONAL. A consumer reading
  `session.getActiveDriverId?.() ?? undefined` received the same `undefined` for two unrelated
  situations — the host attributes turns and none is active, and the host cannot attribute turns at all
  — with no error, no log, and nothing to tell them apart. The second loses every co-drive attribution
  silently.

  **Any implementation of `IInteractiveSession` must now provide all three.** `null` from
  `getActiveDriverId()` means exactly one thing: nobody is driving.

  ```ts
  // before — a host could simply omit these
  class MySession implements IInteractiveSession {
    submit(/* … */) {
      /* … */
    }
  }

  // after
  class MySession implements IInteractiveSession {
    readonly isInitialized = true;
    getPendingCount(): number {
      return this.queue.length;
    }
    getActiveDriverId(): TDriverId | null {
      return this.activeDriver ?? null;
    }
    submit(/* … */) {
      /* … */
    }
  }
  ```

  **`createTestInteractiveSession` moved** from `@robota-sdk/agent-framework` (its `./testing` subpath)
  to `@robota-sdk/agent-interface-transport/testing`, beside the contract it doubles. It is **not**
  re-exported from the old location: pass-through re-exports of another package's symbols are banned in
  this repo, and the old export had no in-repo consumers — every transport package sits below
  `agent-framework` and could never import it, which is why 41 hand-rolled partials existed instead.

  ```ts
  // before
  import { createTestInteractiveSession } from '@robota-sdk/agent-framework/testing';
  // after
  import { createTestInteractiveSession } from '@robota-sdk/agent-interface-transport/testing';
  ```
- 2ebff01: Remove the obsolete session-level permission and ask callback options and the stale
  `permission-resolved` display event. Prompt requests now settle exclusively through the canonical
  request events and session resolution methods, while leaf adapters fail closed when callbacks reject.
- 2d3b2c0: Remove pass-through exports for agent-core environment-reference helpers and agent-session session-id
  guards. Import `formatEnvReference`, `hasUsableSecretReference`, `isEnvReference`, and
  `resolveEnvReference` from `@robota-sdk/agent-core`, and import `assertSafeSessionId` and
  `isSafeSessionId` from `@robota-sdk/agent-session`.
- 2d3b2c0: ARCH-024 replaces framework knowledge of command-owner ids with optional, owner-declared semantic
  roles. `ISystemCommand` can declare `skillActivation`, `contextReduction`, or `subagentSpawn`;
  `SystemCommandExecutor` exposes the selected role projection and rejects duplicate owners with the
  typed `DuplicateSystemCommandSemanticRoleError`, atomically across construction, registration, and
  replacement.

  This is a beta-line breaking contract correction: unannotated commands named `skills`, `compact`, or
  `agent` no longer receive special framework behavior. `@robota-sdk/agent-command` now declares the
  roles on its shipped skills, compact, and agent commands.
- 3a8876b: ARCH-029: decompose the command host into role ports

  `ICommandHostContext`, `ICommandSessionRuntime` and `IAgentJobHostContext` are now empty `extends`
  aggregates over 26 named role ports, so a command declares only the capability it uses. A role port
  is a supertype of the aggregate, so narrowing a declared parameter still satisfies
  `ISystemCommand.execute` by contravariance.

  All 79 members are preserved (46 + 18 + 15) with the declaration kind unchanged, so implementors and
  callers stay source-compatible.

  **Breaking:** every role-port member is now required except the adapter bag, whose contents are
  genuinely variational. 38 members went from optional to required. A host that previously omitted a
  member must now provide one — including `validateCurrentSessionReplayLog`, which was an override
  with a framework-computed default and no implementor. `createTestCommandHost`,
  `createTestAgentJobHost` and `createTestSessionRuntime` are published from
  `@robota-sdk/agent-framework/testing` as conformant, cast-free doubles for exactly this.

  Also removed: the `clearConversationHistory` fallback that reached past the host into
  `getSession().clearHistory()`. Those were never the same operation — the host path also broadcasts
  `history_cleared` to every attached surface, so a fallback clear left other surfaces still showing
  the transcript.
- 4772067: **BREAKING — ARCH-031: the subagent seam is derived from its transport SSOT instead of copied.**

  One field family — what a subagent job IS — was declared three times as independent shapes and carried
  between them by six hand-written object literals that nothing checked for totality. A field added to
  either side had to be hand-copied at every hop, and a miss compiled clean as a silent no-op. TYPE-003
  named this cause and derived one hop; the next two changes each dropped a field at a hop it had skipped
  (CORE-025's permission policy, and ANALYTICS-001's `usage`, dropped in the very commit that added it).

  ```ts
  // now, in @robota-sdk/agent-interface-transport
  export type ISubagentSpawnRequest = Omit<IAgentBackgroundTaskRequest, 'kind'>;
  export type ISubagentJobResult = Omit<IBackgroundTaskResult, 'kind' | 'exitCode' | 'signalCode'>;
  ```

  All four projections collapse to spreads. `parentTaskId` and `providerProfile` now reach the runner
  because they exist on the source, not because someone remembered them.

  **Per package, classified against each barrel:**

  - **`agent-executor` (major)** — the barrel loses `ISubagentSpawnRequest` and `ISubagentJobResult` (they
    moved to their owner; re-publishing them here would be a pass-through re-export). `ISubagentJobStart`
    and `ISubagentJobHandle` rename `jobId` → `taskId`, `ISubagentJobStart` gains `worktree?`, and
    `ISubagentWorktreePrepareRequest` renames `jobId` → `taskId`.
  - **`agent-framework` (major)** — the barrel loses eleven type-only re-exports of `agent-executor`-owned
    types. They carried zero runtime values, so they bought none of the assembly convenience a runtime
    facade exists for, while making one field family look like it had three owners. Separately,
    `ISpawnAgentTaskRequest.permissionPolicy` goes optional → **required**.
  - **`agent-subagent-runner` (major)** — `ISubagentWorkerStartPayload` renames `jobId` → `taskId` and gains
    `worktree?`. This package is not in the item's declared `area:`; the audit that caught it is the reason
    it is here.
  - **`agent-interface-transport` (minor)** — two new barrel exports; nothing removed or renamed.
  - **`agent-core` (minor)** — **two** new barrel exports. `DEFAULT_BACKGROUND_PERMISSION_POLICY` is the
    intended one; collapsing the hand-listed permissions block to `export *` also surfaced
    `clearRegisteredToolArgumentKeys`, which the old list had omitted. It is documented as public rather
    than re-narrowed — a barrel that cannot fall out of step with its owner is the point of the collapse.
    Nothing was removed: all nine previously-listed permission types remain on the barrel.
  - **`agent-cli` (patch)** — migrated as the only in-repo implementer of `ISubagentWorktreeAdapter`; no
    barrel change.

  **`permissionPolicy` is now required at the spawn boundary**, and its default is one exported constant
  owned by the permission SSOT. It was previously applied as `?? 'inherit-allowlist'` in the middle of a
  projection, in **two** packages independently, with nothing keeping them equal — a security-relevant value
  whose default was declared twice. Every spawn site now states its own policy.

  **The worktree identity moved to the runner envelope.** It is runner-produced — the worktree does not
  exist when a caller builds a request — so it rides on `ISubagentJobStart.worktree` and crosses the IPC
  boundary there. The runner no longer also rewrites `request.cwd`, which had given ARCH-010's execution-root
  rule two carriers that could disagree. `branchName` **relocated rather than being deleted**: it has no
  reader in this repository today, and for a library that is not a reason to drop a legitimate contract.

  **Renames are consistent across the SPI** (`type` → `agentType`, `jobId` → `taskId`) rather than applied to
  one shape, which would have left two names for one identifier in a single file. The IPC validator's
  string-literal keys are now typed against the contract, so the next rename is a compile error instead of a
  runtime rejection of every start payload.
- 7b85767: ARCH-035 — the default tool set becomes a composition leaf.

  **New package: `@robota-sdk/agent-tool-defaults`.** It owns `createDefaultTools` and
  `ICreateDefaultToolsOptions`, including the adapter gating that adds `CodebaseRetrieval` when a
  `retrievalAdapter` is supplied and the Computer tools when a `computerDriver` is.

  **Breaking for `@robota-sdk/agent-framework`:** `createDefaultTools` and `ICreateDefaultToolsOptions`
  are no longer exported from it. Import them from `@robota-sdk/agent-tool-defaults`. The packages are
  pre-release and this repo keeps no compatibility shims, so they are moved rather than deprecated.

  **Also breaking:** the internal `createSession` assembly factory is now `async`. This does NOT affect
  `IAgentRuntime.createSession`, which stays synchronous — it does not call that factory, and a
  verification scenario now asserts that explicitly, because propagating async through it would break
  every consumer that builds a session without supplying `defaultTools`.

  **Zero-config behaviour is unchanged**, deliberately. `createQuery` and the headless runtime have no
  `defaultTools` seam, so a session built without one still receives the built-in tool tier —
  `agent-framework` reaches the new leaf through a dynamic `import()`. An earlier revision of this work
  proposed deleting the tier outright and was rejected on measurement: two published surfaces cannot
  express the alternative, and the failure mode was a silently toolless agent behind a green typecheck.

  **Why the move matters.** `agent-subagent-runner` legitimately depends on `agent-framework`, so while
  the aggregator sat on that barrel a neutral runner could compose the product's tool surface with only
  a scan in the way. It has no manifest edge to the new leaf, so that import does not resolve there at
  all — the guarantee is carried by the type system now, mirroring what `@robota-sdk/agent-provider-defaults`
  already does on the provider axis.

  `@robota-sdk/pack-coding` is a patch: it consumes the leaf instead of rebuilding the same list by
  hand. Its contributed tool surface is unchanged — verified from the published tarballs.
- 64ba748: **BREAKING — ARCH-042: project filesystem access is now an explicit, host-issued authority instead of an ambient consequence of `cwd`.**

  `@robota-sdk/agent-framework` adds `WorkspaceTrustService` and the opaque
  `IWorkspaceProjectAuthority`, plus bounded reader, settings-writer, state-storage, and mutation
  facets. Public session, settings, context, checkpoint, memory, contribution, query, and replay
  contracts consume those facets. A caller that does not supply `projectAccess` is deliberately
  restricted to user-owned host state and receives no project filesystem capability.

  The framework removes or renames ambient Node/project exports. Migrate `checkSettingsFile` to
  `checkNodeHostSettingsFile`, `readMergedProviderSettingsFromPaths` to
  `readMergedProviderSettingsFromSources`, `resolveProviderSettingsWriteTargetPath` to
  `resolveProviderSettingsWriteTarget`, `FileSystemMemoryStore` / `createFileSystemMemoryStore` to
  `WorkspaceMemoryStore` / `createWorkspaceMemoryStore`, and `PluginSettingsStore` to
  `NodeHostPluginSettingsStore`. Host-only git helpers now carry the `FromNodeHost` suffix.
  `projectPaths`, `resolveSettingsPathForScope`, and `getProviderSettingsPaths` are removed; project
  consumers must use the authority facets rather than recover absolute paths.

  `@robota-sdk/agent-session` renames the Node filesystem implementation `SessionStore` to
  `NodeSessionStore` and adds explicit session-log/external-payload source and sink ports. Session
  replay no longer resolves external payload files from an ambient directory.

  `@robota-sdk/agent-interface-transport` changes `ISkillExecutionPort.loadCommands(cwd, home?)` to
  the authority-bound `loadCommands()` and removes the optional absolute-path leak
  `IInteractiveSessionStore.getFilePath`. `@robota-sdk/agent-command` consequently replaces the
  `cwd` option of `createSkillsCommandModule` with required `contributionSources`; default command
  composition accepts explicit contribution sources and discovers no project skills when none are
  provided.

  `@robota-sdk/agent-cli`, `@robota-sdk/agent-transport`, and
  `@robota-sdk/agent-transport-tui` thread the trusted-or-restricted project decision through every
  session surface. Embedded callers that need project settings, state, context, skills, checkpoints,
  or mutation must mint access through `WorkspaceTrustService` and pass the returned
  `projectAccess` (and a separately approved mutation/settings facet where required). Omitting it is
  still type-compatible but is behaviorally breaking: the surface now fails closed instead of
  reading or writing the current directory.
- fe48835: Honor skill model selection in forked child sessions. Skill metadata that specifies a model now requires `context: fork` instead of silently ignoring the model during ordinary execution. Startup errors for configured hooks without executors now identify their settings and enabled plugin sources.
- 1e40b5b: Move handoff source/destination orchestration and its contract from agent-framework to the session-mobility owner. Import `HandoffSource`, `HandoffDestination`, and their option types from `@robota-sdk/agent-interface-session-mobility`. Mobility now applies offer and authority decisions directly, while the CLI supplies wire effects and the session-record decoder. A successful offer no longer returns a mutable authority transaction.
- 8865acf: The framework now defaults to neutral model-facing identifiers: projected command tools use
  `command_` and attached file content uses `<file_references>`. This changes the default output of
  `MODEL_COMMAND_TOOL_PREFIX`, `createProviderSafeModelCommandToolName`,
  `createModelCommandToolProjection`, and `buildPromptWithFileReferences` for SDK consumers.

  To preserve the previous identifiers, pass `modelCommandToolPrefix: '<configured-tool-prefix>_command_'` and
  `promptFileReferenceTag: '<configured-file-reference-tag>'` in session options, or pass those values to
  the projection and prompt-format helpers. The product profile supplies both values, so
  the configured CLI keeps its existing model tool names and prompt enclosure.
- 5134b3b: **BREAKING — RUNTIME-003 P2: `submit` hands back the submission's identity, so an answer belongs to
  the caller who asked for it.**

  `submit` returned nothing, so a caller that needed to know when ITS turn ended had only the
  session-global `complete` / `interrupted` / `error` events — which say that A turn ended and never
  which one. The MCP adapter did exactly that, and the result was measurable: a session runs one turn
  at a time and queues the rest, so two concurrent `submit` calls did not run concurrently. The second
  waited and then took the RUNNING turn's response as its own answer. Both callers were told about one
  turn; neither was told which.

  `submit` now returns an `ITurnHandle` — `{ turnId, completed }`. The id is minted when the submission
  is ACCEPTED and kept if it waits in the queue, so one submission is one identity from end to end.

  `completed` always settles, and that is the part that took the work. A queued submission is not
  promised a turn: the co-drive queue coalesces a same-driver input into the one behind it, drops at
  capacity, and discards everything when cleared. A handle that settled only for submissions that ran
  would leave the rest waiting forever — a worse failure than the ambiguity it replaces — so each of
  those rejects with a typed `TurnNotRunError` naming which happened (`coalesced`, `dropped`,
  `cancelled` — shutdown clears the queue through the same path, so it reports as cancelled).

  **Migration.** A caller that ignores the return value is unaffected: `await session.submit(...)`
  still means what it did, and the direct path still resolves only when the turn is over. An
  IMPLEMENTER of `IInteractiveSession` must now return a handle:

  ```ts
  // before
  async submit(input: string): Promise<void> {
    await runTurn(input);
  }

  // after
  async submit(input: string): Promise<ITurnHandle> {
    const turnId = crypto.randomUUID();
    return { turnId, completed: runTurn(input) };
  }
  ```

  `createTestInteractiveSession` already returns a conforming handle, so a double built on it needs no
  change.

  One thing this deliberately does NOT do: DAG run advancement (P3) stays with DAG-001.

  An earlier draft of this note claimed the HTTP route's documented TOCTOU had been measured and was
  not reachable. That was wrong, and it is corrected here rather than left for a reader to trip over.
  The probe behind it used a `submit` stub with no suspension point, so it could not exhibit the race
  it was written to rule out; the real `submit` opens with `await ensureInitialized()`. The race is
  real and is fixed in its own change (#1656), where the route CLAIMS the turn instead of asking
  whether one is running.
- 1f57e7f: **BREAKING — RUNTIME-006: align the exported concrete `InteractiveSession.submit` options with the
  transport-owned `IInteractiveSession` contract.**

  The concrete class no longer exposes framework-internal turn metadata through its fourth argument;
  public callers may pass only `ISubmitOptions` (`driverId`). New public and internal submissions
  always mint a fresh turn identity. An already accepted queued submission now resumes through a
  private required-identity path instead of re-entering public `submit`, so runtime extra properties
  cannot select or reuse another turn's identity.

  Queued entries, execution, and every settle/fail/refuse operation now require `turnId`. The former
  undefined no-op guards and the alternate settler lookup seam are removed, preserving the contract
  that every accepted handle settles for its own turn or typed refusal.
- db5c439: Framework query, runtime, interactive, and headless session creation now pass through one validated `SessionRecipe` constructor seam. Standard interactive options require provider and working directory; wrapping a host-owned session remains an explicit recipe mode, and test doubles use the package's `/testing` entry.
- 4a01a87: Use the shared strict frontmatter decoder for skill, command, bundle plugin, and agent discovery. Reject malformed authority metadata with source diagnostics, preserve plugin invocation restrictions, and reject invalid agent limits before registration.

  Remove the permissive public `parseFrontmatter` export as a breaking API change. Discovery sources now own validation; no compatibility parser is retained. The test-session harness accepts explicit project authority for trusted contribution fixtures.
- 242a644: Require versioned, event-decoded session replay logs. Reject unknown, malformed, and unsupported
  entries instead of dropping them or inventing message fields. Replay-only session loads and lists
  report damaged logs explicitly. Legacy unversioned JSONL is not accepted; snapshot encoding remains
  unchanged. Persisted logs now use schema version 1, and all replay entry points share the session-owned
  decoder and preserve sidecar integrity failures.

### Minor Changes

- 724fabb: External-event grants are given at start, carried exactly to a background session, listed without their
  principal, and revoked by the owner.

  - `agent-framework` (breaking) — `openExternalEventSource` and `ExternalEventIngress.open` take only
    `{ grant, audit? }`: the session builds each grant's verifier from `grant.verifier` with the
    `externalEventVerifierFactory` its host passed when the session was built (without one, no grant opens), and an
    open that supplies a verifier or a factory is refused. `IExternalEventSource.revoke()` stops the grant's queued and running turns,
    refuses its later events as `grant-revoked`, and keeps the label from being opened again. A submission the
    session refuses is `shutting-down` only while it shuts down, and `session-unavailable` otherwise. New command
    host adapter `externalEvents` (`ICommandExternalEventsAdapter`).
  - `agent-ui-terminal` — forwards `externalEventVerifierFactory` from the render options to the session.
  - `agent-interface-transport` — `TExternalEventRefusal` gains `session-unavailable`.
  - `agent-command` — `/events` lists the session's grants (label, principal kind, state, counts) and
    `/events revoke <grant-id>` withdraws one. User-only.
  - `agent-cli` — a grant file (`grantId`, `issuer`, `resource` ending in `/events/<grantId>`, exactly one of
    `subject` or `client`, `scopes`, optional `algorithms` and `rate`) is validated before anything starts, with a
    reason that names the grant and no configured value. `robota --external-event-grant <file>` (TUI) and
    `robota session start --background --external-event-grant <file>` open every grant or fail the start; a
    background session receives its grants through a private file, opens them before it reports ready, and the
    launcher refuses a readiness that names other grants. `robota session events list <id> [--json]` and
    `robota session events revoke <id> <grant-id>` work over the generation-bound control socket, and
    `robota session list --format json` shows each grant's counts. The retired `--external-event-allow` now points
    at `--external-event-grant`.
- bfe8ed5: An external event is admitted only by a bearer access token the session verifies itself, and its sender is the
  grant that token matched, never a name in the event.

  - `agent-interface-transport` — `IExternalEventGrant` (a label, an access-token verifier configuration that pins
    exactly one subject or client, the `message` kind, optional turn-rate windows), `IExternalEventDelivery` (the
    token and the event as a carrier received them), the closed `TExternalEventRefusal` set, `TExternalEventAdmission`
    and the content-free `TExternalEventAuditRecord`.
  - `agent-framework` (breaking) — `ExternalEventIngress.open` and `InteractiveSession.openExternalEventSource` take
    `{ grant, verifier, audit? }` instead of `{ id, allowedSenders, authenticate }`, and `receive` takes
    `{ token, event }`. A delivery is refused with a stable word when the token is missing or the verifier refuses
    it, when the token was already spent on an event (`jti`), when the event is malformed or oversize, or when the
    grant is over its rate; nothing refused reaches the queue. An admitted event is attributed
    `external:<grant>:<conversation>`, a payload display name appears in the envelope only as `claimed-name`, and the
    receipt (`TExternalEventReceipt`) answers at acceptance with the turn id. Every refusal and settlement is
    reported to the `audit` sink without content, conversation, name or token. `IAuthenticatedExternalEvent` and
    `IExternalEventReceipt` are removed.
  - `agent-cli` (breaking) — `--external-event-allow` is refused with the reason: a sender name relayed by an MCP
    server does not prove who sent an event.
- d4189b9: The rest of the per-server MCP OAuth lifecycle: signing in to a server without a local browser,
  signing out of it with token revocation, and each server's sign-in state in `/mcp`.

  - **`robota mcp login <name> --no-browser`** prints the authorization URL and reads the redirect URL
    the user pastes back (not echoed). `runMCPOAuthLogin` takes `readRedirect` for this; nothing
    listens on the redirect URI then. The pasted URL is held to the loopback listener's rules through
    `createPastedRedirectAcceptor`: it must be the registered redirect URI (same origin and path, no
    user info), carry the sign-in's `state` (compared in constant time), and is accepted once; an
    error redirect is `authorization-denied` without its `error_description`, and the RFC 9207 `iss`
    check applies as before. `openBrowser` now also receives the redirect URI. `readRedirect` gets a
    signal that aborts on cancel or at `callbackTimeoutMs` (5 minutes by default, as for the loopback
    listener); a paste longer than the prompt accepts fails as `redirect-too-long`.
  - **Signing out** (`runMCPOAuthLogout`; `robota mcp logout <name>`; `/mcp logout <serverId>`):
    deletes the stored credential under the refresh lock, then revokes the refresh token and the
    access token (RFC 7009) when the stored issuer advertises `revocation_endpoint`. Revocation is a
    POST through the egress policy that never follows a redirect and is byte-bounded; it authenticates
    the client by `revocation_endpoint_auth_methods_supported` when advertised, otherwise the way its
    refresh does. The local delete always happens. Each token's outcome is reported in `tokens`, and
    overall as `revoked`, `partial`, `unsupported`, `failed` or `not-attempted`, with fixed reasons
    only (new: `revocation-failed`, and `token-type-not-revocable` for RFC 7009
    `unsupported_token_type`). `/mcp logout` also makes the session's authenticator drop the token it
    holds (`IMCPOAuthAuthenticator.forget`).
  - **Sign-in state:** `readMCPOAuthCredentialState` answers `signed-in`, `expired-refreshable`,
    `sign-in-required` or `signed-out` — never anything token-derived. `/mcp` shows it for every
    OAuth server; a server this session was told needs a sign-in reads `sign-in-required`.
    `ICommandMCPActivationAdapter` gains optional `oauthStatus` and `oauthLogout`
    (`ICommandMCPOAuthStatus`, `ICommandMCPOAuthLogoutResult`).
  - **No in-session sign-in:** signing in stays `robota mcp login <server>` in a terminal, since it
    needs the terminal (browser, pasted redirect, hidden secret prompt) a running session owns. `/mcp`
    names that command for a server that needs a sign-in, as does the session's sign-in notice; the
    server name is shown there only when it is safe to paste into any shell — a plain token not
    starting with `-` or `=` — and is otherwise replaced by `<server>` (`shellArgumentForDisplay` in
    `agent-core`; nothing is quoted, since quoting rules differ between shells). Server names in OAuth
    notices have control and format characters escaped.
  - **Refresh hardening:** on `invalid_grant`, the store is read again under the lock; a refresh token
    another holder rotated in meanwhile is kept (and used when still valid) instead of being deleted.
    The expiry skew is capped at half the token's lifetime, so a short-lived token is not refreshed on
    every request; credentials now record `issuedAt` for this.
- 4078a72: Model fallback chain. `--fallback-model a,b` (or the `fallbackModel` settings array; the flag wins) names up to three models a turn moves to when its model is overloaded, unavailable or failing on the server. An entry is a provider profile, `profile:model`, a bare model on the primary's provider, or `default`. The move happens only before any output has streamed, lasts for the current turn, and is shown as a system note; entries that cannot be built are passed over and entries outside the organization's `allowedProviders` are dropped with a notice. `FallbackProvider` in agent-framework implements it over the session's provider; `IChatOptions` gains `executionId`, `onModelFallback` and `preserveContextWindow`, `IAIProvider` gains optional `resolveModelRoute`, and the execution loop emits a `provider_fallback` event and attributes requests, call observations, committed replies, the response cache and usage to the model that answered. A turn that ran on more than one model records per-model `modelShares` on its usage observation, which personal usage reports split by model and provider. A `/provider` switch keeps the chain, read again for the new primary.
- af2f2ad: `/cd <directory>` continues the conversation in another directory.

  - **A move is a new session in the target directory.** In the TUI, the configured CLI saves a copy of the
    conversation where the target's session store will find it, ends the current run through its
    normal end-of-life flow, and starts again in the target directory resuming that copy. The target's
    settings, trust decision, tools, skills and `AGENTS.md` apply, exactly as if the configured CLI had been
    launched there. The process boundary makes the move atomic, so no tool call can straddle it.
  - **The system prompt is kept as recorded**, so a provider's prompt cache survives. One appended
    `<workspace-move>` message tells the model the new directory, and which project instructions now
    apply.
  - **Refused** while a turn is running or a background task is still running, for a missing directory
    or the current one, and for a target a `Cd(...)` deny rule names.
  - **Access never widens:** a restricted session stays restricted after a move, and a trusted session
    takes the target's own trust decision.
  - New contracts: the `workspace-move` host action, `ICommandWorkspaceAdapter` /
    `IWorkspaceMoveRequest`, `InteractiveSession.moveWorkspace`, and the `workspaceMovedFrom` session
    option. The CLI's `--moved-from` and `--restricted-workspace` flags are internal.
- 34e50f0: A new permission mode, `auto`, lets a model classifier approve or block what would otherwise prompt.

  - **What it decides:**
    - Reads and in-workspace edits run as in `acceptEdits`.
    - Commands and other calls the mode leaves open go to the classifier, a side call to the
      session's own model. It sees the call, the working directory and the git remotes, never the
      conversation.
    - A block reaches the model with its reason, so it can take another route.
  - **What still reaches a person, or is refused:**
    - Deny rules and background ceilings apply first.
    - `ask` rules, critical removals and protected paths ask a person.
    - After 3 refusals in a row (blocks, or no usable verdict), or 20 blocks in the session, the
      mode asks a person until one approves.
      With no one to ask, the call is denied.
  - **Allow rules:** in `auto` mode, allow rules that approve any command are set aside while the
    mode is on. Examples are `Bash(*)`, an interpreter (`Bash(python *)`), a package runner
    (`Bash(npm run *)`, `Bash(pnpm exec *)`), `Agent`, `ExecuteCommand` or `Computer`. Narrow
    rules still apply.
  - **Retry:** `/permissions` lists classifier blocks. `/permissions retry <n>` lets that exact call
    run once, unjudged, when the model tries it again.
  - **Turning it on and off:**
    - `--permission-mode auto`, `/mode auto` or `/permissions auto`.
    - An organization turns it off with `disableAutoMode` in the org policy.
  - **New contracts:**
    - `TPermissionMode` gains `'auto'`.
    - `allowRulesForAutoMode` and `isBroadExecutionAllowRule`.
    - `IPermissionClassifier` and `AutoModeGate`.
    - The `permissionClassifier` session option.
    - `Session.retryPermissionDenial`, and `retryDenial` on the permission-mode adapter.
    - The `'classifier'` denial reason.
    - `createModelPermissionClassifier`.
    - The `disableAutoMode` option on `createSession` and `IOrgPolicy`.
- 722e88a: Shell commands can run in an OS-level sandbox: bubblewrap on Linux and WSL2, Seatbelt on macOS.

  - **Confinement:** covers the command and every process it starts.
    - Writes are limited to the working directory, the temporary directories and
      `sandbox.filesystem.allowWrite`.
    - Agent, git-hook, MCP and shell configuration inside the workspace stays read-only.
    - `sandbox.filesystem.denyRead` hides paths from the command.
    - The network is on or off (`sandbox.network.enabled`).
  - **Modes:** `/sandbox` switches between `auto-allow`, `regular` and `off` for the next command and
    saves the choice.
    - In `auto-allow` (`sandbox.autoAllowBashIfSandboxed`), a confined command runs without a prompt
      in `default` and `acceptEdits`.
    - Deny rules, ask rules, critical removals and plan mode still apply first.
  - **Exclusions:** `sandbox.excludedCommands` run unconfined, through the ordinary permission path.
  - **When the sandbox cannot run:** a missing or unusable backend is reported at startup, in
    `robota doctor` and in `/sandbox`, and commands then run unconfined.
    `sandbox.failIfUnavailable` refuses to start instead.
  - **New contracts:**
    - `OsSandboxClient`, `detectOsSandbox`, `bubblewrapArguments`, `seatbeltProfile`.
    - `ISandboxClient.wrapCommand` and `autoApproves`.
    - `IPermissionEvaluationContext.sandboxAutoApproved`.
    - The `commandSandbox` session option.
    - The `sandbox` settings key and the `sandbox` command host adapter.
- a5cc36e: `/permissions` shows the rules the session enforces and the calls it refused.

  - **Rules by source:** each allow, deny and ask rule the gate reads is listed under the settings file
    that declares it. Rules added by a CLI flag, a preset or a command are listed under "this session".
    A rule a settings file declares but the session does not enforce is not shown.
  - **Recent denials:** the latest refused calls, most recent first, with the reason: a rule or the
    mode, the user declining, or no one available to approve.
  - New contracts: `Session.getRecentPermissionDenials()`, `PermissionEnforcer.getRecentDenials()`,
    `IPermissionDenial`, the `permissionRules` host adapter (`createSettingsPermissionRulesAdapter`),
    and `getPermissionRules` / `listRecentDenials` on `ICommandPermissionModeAdapter`. Settings
    provenance now covers `permissions.ask`.
- b70fa3d: `robota --safe-mode` starts a session with every customization off, to rule one out in one run.

  - **Off:** project and user instruction files, skills, custom commands, agent definitions, output
    styles, external presets, plugins, hooks from every settings layer, and MCP servers.
  - **Unchanged:** provider, model, built-in tools and permissions work as usual. Nothing on disk
    changes.
  - **Project access:** the project starts Restricted whatever its trust decision, so safe mode also
    runs in print and serve mode.
  - **Notice:** a line at startup says that safe mode is on.
  - **Embedders:** `startCli({ safeMode: true })` does the same as the flag.
  - **New framework option:** `skipConfiguredHooks` on interactive and headless sessions, also
    carried by the TUI and serve session options.
- 2711ec6: One broken skill or agent file no longer stops the session.

  Skill, command and agent definitions are shared with other hosts through `.claude`, and those hosts
  define fields of their own. The frontmatter decoder now validates only the fields the configured CLI owns and
  ignores the rest (nested `metadata` entries included); a malformed value of an owned field is still
  refused. A refused file is skipped with a single warning and still claims its name, so a
  lower-priority definition cannot stand in for it. An empty `argument-hint` reads as no hint. When
  initialization does fail, the session reports the cause to readiness probes instead of "not
  initialized", so the terminal shows the reason at once rather than a 15-second timeout.

  The terminal also stops printing type names for message-less telemetry records, keeps its own notices
  in place across a history sync so the following answer is not skipped, and CLI diagnostics print
  their context instead of `[object Object]`, through the console so Ink renders them above the frame.
- 3038eb7: A message from another session is instant messaging: text from an untrusted third party that
  carries no authority. What the model does with it is decided by the session's ordinary permissions —
  rules, permission mode and remembered consent — exactly like the session's own work. The per-origin
  peer policy is gone.

  **BREAKING**

  - `agent-core`: `IPermissionEvaluationContext.peerTurn` is now a boolean. It decides only whether a
    `repliesToPeer` tool exists; every other call in a peer turn is decided as in any turn. Removed:
    `isToolAvailableInPeerTurn`, `isSecretPath`, `IPeerTurnAuthority`, `TPeerReach` (now exported by
    `agent-interface-session-mobility`) and `IToolPermissionProfile.workspacePaths`.
  - `agent-tools`: `Read` and `Glob` no longer declare `workspacePaths`.
  - `agent-session`: `ISessionRunOptions.peerReach` is replaced by `peerTurn?: boolean`, and
    `ISessionOptions.allowPeerChanges` is removed. An ask in a peer turn is answered like any other:
    a consent the operator remembered answers it, and an "always allow" given there is remembered.
  - `agent-interface-session`: `IPeerTurnContext` no longer has `reach`; it carries only the reply
    route.
  - `agent-interface-session-mobility`: `peerReachOf` is removed; `TPeerReach` moves here. A delegated
    turn carries no reach.
  - `agent-framework`: the `peers.allowChanges` setting is removed (an existing value is ignored). A
    peer turn is offered the ordinary tools, plus `peer_reply`.

  **Changes**

  - `agent-framework`: the per-turn statement tells the model the message is an opinion from an
    untrusted third party, not its owner's instruction, and that it decides for itself whether and how
    to act. A message still expands no `@path` and attaches no context reference, and its requests
    still carry no provider-hosted tool, since no permission step can decide one. The session takes
    at most 6 messages a minute and 30 an hour from each sender for a turn; a message over the limit
    is refused with a reason the sender receives. A prompt answer given in the name of a `peer:` or `external:`
    driver is ignored. External-event turns keep their tool-less baseline.
  - `agent-cli`: incoming peer turns carry only their reply route.
- 02b7452: A reply to a peer session is decided by the permission system like any call that sends something
  off this machine, and it goes only to the sender that was admitted.

  - `agent-core` — a tool declaring `repliesToPeer` is still refused outside a peer turn; inside one it
    is decided by the ordinary steps: deny, ask and allow rules, then the mode. It declares no risk
    class, so it asks by default, is refused in plan mode and proceeds under bypass. `IPeerTurnAuthority`
    no longer has `toolUsed`.
  - `agent-session` — an "always allow" answer to the reply is remembered and answers later replies,
    as for any tool; other asks in a peer turn still need a fresh approval each time.
  - `agent-framework` — `peer_reply` asks the operator by default, showing the full text and the peer
    it goes to; `permissions.allow`/`deny` rules naming `peer_reply` apply. `PeerMessageIngress`
    refuses a message whose origin names a sender other than the admitted one, or whose admission names
    no sender, and submits the turn with the admitted identity.
  - `agent-cli` — a local peer message is taken as coming from the session it names only when that
    session confirms, at its own socket, that it is sending exactly that message to this receiver.
    The reply target, the driver id and the operator's notices come from the confirmed sender. A
    session on an earlier version cannot confirm, so its messages are refused; both sessions need this
    version to message each other.
- 4dd45cc: `/peers` shows how each other local session's workspace relates to this one's: `same worktree`,
  `same repo`, `different repo`, or `workspace unknown`.

  A session now publishes a workspace claim with its rendezvous entry — the root commits reachable
  from HEAD, a SHA-256 of its normalized `origin` URL (never the URL itself), and the real path of its
  worktree — and re-reads it as it runs, so a first commit or a checkout does not leave it stale. The
  reader does not take the claim as written: it reads git at the claimed path itself, and a claim whose
  contents disagree is shown as `workspace claim mismatched, not believed` and relates to nothing. Those
  git reads are local-only and asynchronous, run only for the view that shows the relation (and for
  the sender of an incoming peer message), and are cached per announcement. The relation also reaches
  the peer-turn origin, computed by the receiver; a relation the sender put on the wire is discarded,
  and the admission never carries it.

  The relation is display and routing information only and is never an authorization input.

  Additive: `agent-interface-session-mobility` exports `TWorkspaceRelation` and gains the optional
  `IPeerOrigin.workspaceRelation`; `agent-framework`'s `ILocalPeerSummary` gains the optional
  `workspaceRelation` and `workspaceClaim`, and `ICommandLocalPeersAdapter` the optional
  `listWithWorkspace()`.
- ec5e477: Add a credential store port (`ICredentialStore` in `agent-core`) and keep the CLI's secrets behind it: the OS keychain through the optional `@napi-rs/keyring` binding (macOS Keychain, Windows Credential Manager, Linux Secret Service), else an owner-only file under `the configured user data directory`. The backend is chosen at first use, recorded, and named by `/remote-control status`; a recorded keychain that stops working fails closed instead of degrading to the file.

  The remote-control host identity key moves into the store. The old `the configured user data directory` may have been copied by backups or dotfile sync, so it is not carried over: on the first run after upgrading a new host key is generated, the old file is removed, and the operator is told once that trusted devices must pair again.
- 4f49d14: The device mesh can be turned on, and `/peers`, `/handoff` and `/devices` reach the user's other devices.

  - New user setting `transports.mesh.enabled` (default `false`). When it is `true`, an interactive
    session opens the device mesh at startup and closes it on exit. Only the user settings count; a
    project's settings cannot turn it on. Print and serve runs never open it, and a device without an
    identity is told to run `/devices init`. Only one session of a device opens it at a time; another
    session on the same device says so in `/devices` and links nothing.
  - By default a linked device may send messages, files and sessions. Each file and each session still
    waits for the operator's yes on this machine's terminal; with no terminal the answer is no.
    Delegating, observing and driving stay off unless `transports.mesh.options.capabilities` lists
    them.
  - A message from a linked device arrives like one from a session on this host: a peer turn with no
    authority, attributed to the device the handshake proved, under the same rate limit and
    conversation limits.
  - `/peers` lists linked devices beside the sessions on this host; `/peers send` and
    `/peers send-file` take a device id. `/handoff` lists linked devices and pushes the session to one.
    Files arrive in the usual place aside, and sessions are saved without starting.
  - `/devices` shows whether the mesh is on, how this device finds the others, and which are linked.
  - The mesh uses the relay at `transports.webrtc.options.relayUrl` when one is set. Without one it
    finds devices on the local network and over the public ways in `transports.mesh.options`.
  - `/peers`, `/handoff` and `/devices` stay user-only. Their descriptions tell the model they cover
    linked devices.
  - `agent-framework`: the `/peers` port can list linked devices (`listDevices`, `ILinkedDeviceSummary`).
  - `agent-command`: the `/devices` port can report the mesh (`meshStatus`, `IDevicesMeshStatus`).
- c7f9203: Connected sessions can send each other files.

  - `/peers send-file <session-id> <path>` sends a copy of any file the operator can read to another
    live session on this host.
  - The model sends a file only through the `peer_send_file` tool. Every call asks the user, showing
    the path, size, hash and destination; no permission mode, rule or remembered consent answers it.
    The tool reaches only files inside the workspace whose path does not look like it holds secrets
    (`.env*`, `~/.ssh`, keys and credentials), and it does not exist in a turn a peer's message started.
  - The receiving operator approves every file. A received file is kept as an inert copy (mode 0600)
    under `the configured user data directory<sender>/`. It is never run and never placed in the model's context.
    The conversation is told only its name, size and sha256. A name that leaves that directory is
    refused, a symbolic link is never written through, and nothing is overwritten.
  - Transfers travel on a channel of their own (a separate connection on this host, a separate data
    channel between devices), in chunks the receiver paces, up to 32 MiB, and are kept only when the
    whole content matches the offered sha256. A transfer that ends early is discarded; there is no
    resume.

  **API**

  - `agent-interface-session-mobility`: the `file` capability, which asks the operator for every
    request; `ConnectionAuthority.authorizeFile`; `IFileOffer` and `IFileFrameChannel`.
  - `agent-transport/node`: `sendFileOverChannel` and `receiveFileOverChannel`, the carrier over any
    `IFileFrameChannel`; `DEFAULT_MAX_FILE_BYTES`.
  - `agent-transport-webrtc`: `IDeviceMeshLink.openFileChannel` and `onFileChannel`.
  - `agent-remote-pairing`: `file` joins `DEVICE_CAPABILITIES`. A device certificate that names it is
    refused as malformed by an earlier version.
  - `agent-core`: `IToolPermissionProfile.notInPeerTurn` withholds a tool from a turn a peer's message
    started.
  - `agent-framework`: `ICommandLocalPeersAdapter.prepareFile`.
- 18b52cc: Built-in commands are offered to the model deliberately, each described for the model, and never
  with a trust, credential or permission-widening action.

  - `agent-interface-command` — `ICommand` gains `modelDescription?` (what the model is told, beside the
    short `/help` line), and `modelInvocable` on a subcommand entry now narrows what the model may run.
  - `agent-framework` — `ISystemCommand` gains `modelDescription?` and `modelRequiresPermission?`.
    Once any subcommand of a model-invocable command declares `modelInvocable`, the model may run only
    the bare command and the subcommands declared `true`; everything else, including an alias or an
    undeclared subcommand, is refused before the command runs. The model-facing descriptor lists only
    that subset. A model-requested monitor's command is now decided by the shell tool's gate (its
    Bash/Shell rules, the mode and the prompt) and a refusal rejects with the new
    `MonitorCommandRefusedError`. The `scriptedSession` test harness accepts `permissions` patterns.
  - `agent-session` — `Session.checkToolPermission(toolName, toolArgs)` decides an action that has a
    tool's effect by another route: that tool's PreToolUse hooks, then the gate's rules, mode,
    remembered consent and prompt — never the command sandbox's auto-approval, since the action does
    not run inside the sandbox.
  - `agent-framework` also: `ICommandMCPActivationAdapter.userActionSurface?` tells `/mcp` whether the
    user can type a session command, so the model's status names the terminal sign-in otherwise.
  - `agent-command` — `/context` (bare and `list`), `/cost` (the report, not `budget`) and `/mcp`
    (`status` only, without a prompt) are now model-invocable; `/memory approve` and `/memory reject`
    are now user-only; the model's `/monitor` is decided by the shell gate rather than by consent to
    the command's name. Every model-invocable command carries a model-facing description. The model's
    `/mcp status` shows only safe names, states and the command to suggest, and a caller that does not
    identify itself gets that view. `/context list` accounts only for turns still in context. New
    `mcpUserActionNotice`, `mcpUserActionCommand` and `mcpUnavailableServersNotice` build the fixed
    notices.
  - `agent-command-workflows` — `/workflows` carries a model-facing description.
  - `agent-mcp` — `createDiscoveredTool` accepts `authFailureNotice`: a call the server refuses for
    authentication returns that host text instead of the generic failure.
  - `agent-cli` — an MCP server that did not start because the user must approve it, trust the
    workspace or sign in is named to the model at the start of an interactive session with the
    command to suggest, and a
    signed-in OAuth server that refuses a call tells the model to suggest `/mcp login <server>` — or, in print and serve runs, the terminal
    `robota mcp login <server>`.

  A command whose bare form is a complete action declares `runsBare`, so choosing `/cost` or `/mcp`
  from the autocomplete menu still runs it even though they now declare subcommands.
- 7b72344: Every client can offer the session's commands and skills and show its status. The GUI uses them as a
  desktop-style composer.

  - `agent-interface-session` is **`major` because `IInteractiveSession` gains required members**:
    `ISessionCommands.listSkills()` and a `statusRead` capability, `getStatusSnapshot()`. The snapshot
    holds session, model, permission mode, effort, context and goal. An external implementation stops
    compiling until it adds both.
  - `agent-transport` is **`major` for the same reason on `IProtocolSession`**. It also gains the wire
    messages `get-commands` → `commands` and `get-status` → `session_status`. Both are reads that the
    observe role may send.
  - `agent-interface-command` gains `ICommandSkillListEntry`, moved from `agent-framework`, which
    re-exports it unchanged.
  - `agent-ui-web` is **`major` because its state changes shape**:
    - A command's outcome and a finished turn's tool calls are now conversation entries: `messages` is
      `TConversationEntry[]`.
    - The `uiIntentNotices` list, `dismissUiIntentNotice`, `applyUiIntentEvent`,
      `removeUiIntentNotice` and `IUiIntentNotice` are removed. An intent now answers with an info
      line in the conversation.
    - Session notices keep only `session-error` and `protocol-error`.
    - The state gains `commandCatalog` and `sessionStatus`.
  - `agent-command` registers `/theme` and `/keybindings` even without a terminal. They then answer
    that they belong to the configured CLI terminal, instead of being unknown.
  - `agent-framework`:
    - `InteractiveSession.getStatusSnapshot()`.
    - The main-thread row previews the last chat message instead of the last record's type.
  - `agent-cli` serves the full GUI web app, renamed from `agent-cli-web` to `agent-gui-web`, on
    `robota --serve --open`.
- 9721162: A trusted workspace saves its sessions on macOS and other hosts without Linux's project-write guarantee.

  - **`agent-framework`:** `supportsWorkspaceProjectMutation(platform?)` tells a host in advance whether project writes can be proven to stay under the trusted root. The project writer uses the same answer, so the two cannot disagree.
  - **`agent-cli`:**
    - Where project writes cannot be proven safe, a trusted workspace keeps its sessions in the user session store (`the configured user data directory`). They are listed for that workspace by their working directory, so `/resume`, the sessions sidebar, `--continue` and `robota session list` find them. Nothing is written under the project root.
    - Before this, every save in a trusted git workspace on macOS was refused, and those surfaces listed nothing.
    - Linux keeps trusted sessions in the project, as before.
    - `robota session list`, `robota usage` and `robota session analyze` report such sessions as user sessions, never as project sessions.
- 57f57f5: A daemon keeps several sessions live, and each client is bound to its own: one client's switch moves
  only that client.

  - `agent-interface-session`: `ISessionBinder`/`ISessionBinding`, the session-change refusal codes with
    `isSessionChangeRefusal`, and listing rows that may say `live` and `clients`.
  - `agent-framework`: `SessionPool` and `SessionChangeRefusal`.
  - `agent-transport` (**major**): a new server frame, `session_change_failed`, which an exhaustive
    consumer must handle. A refused `new-session` or `switch-session` now answers with it, carrying a
    `code`, instead of `protocol_error`; both requests take an optional `requestId` that it echoes.
  - `agent-transport-ws`: the `sessionBinder` option binds each connection to its own session and
    releases the binding when the connection closes.
  - `agent-cli`: `robota --serve` and the daemon keep up to four sessions live. Each WebSocket client and
    attached terminal is bound to its own session; leaving a busy session is no longer refused, and only
    the last driver of a session with a pending prompt is kept from leaving it. Grants and the supervised
    name stay on the runtime's first session, and its reported activity covers every live session.
  - `agent-ui-web`: a refused new or switch shows the host's reason as a notice (an older host's
    `protocol_error` still does); the session sidebar marks live sessions and counts the other clients
    on each; after a reconnect to a host that keeps sessions live, the GUI returns to the session it was on.
  - `agent-ui-terminal`: an attached terminal shows why a switch was refused, and the picker's switch
    stays pending until the host answers; the session picker marks live sessions and their clients.
- ba822c1: An attached client reads a workspace entry's detail, stops a waiting self-paced loop, completes
  subcommands, and sees status changes another client made.

  - `agent-interface-session` (major): `IInteractiveSession` gains the required roles
    `ISessionExecutionDetail` and `ISessionSelfPacedLoopControl` (`TWaitingLoopStopOutcome`), and the
    exhaustively mapped event map gains `status_changed`.
  - `agent-transport` (major): `IProtocolSession` gains both roles; the wire unions gain
    `read-execution-detail`, `stop-waiting-loop`, `execution_detail`, `execution_detail_error` and
    `waiting_loop_stop`; `status_changed` is pushed as `session_status`; `isObserverMessageType` is
    exported from the root and `./client`.
  - `agent-interface-command` (minor): `ICommandListEntry` gains optional `argumentHint` and
    `subcommands` (`ICommandSubcommandEntry`).
  - `agent-cli` (minor):
    - `robota session attach` and an attach from `robota session view` open the full terminal UI,
      the one `robota --attach` opens, in drive mode or, with `--observe`, read-only. The reduced
      attached view is gone.
    - A served runtime names each of its sessions after the session's first real turn.
  - `agent-framework` (minor):
    - `InteractiveSession` gains `stopWaitingSelfPacedLoop(reason?)`: it stops the one waiting loop,
      or stops none and names `/loop stop` when several wait. `SessionSlot` forwards it and
      `readExecutionWorkspaceDetail`.
    - The session emits `status_changed` when its mode, model, effort, goal or name changes, after a
      command, a turn, a rename or a goal or plan transition.
    - A new option `autoName: true` makes the session name itself once, after its first turn, with its
      current provider; it keeps a name it already has and lets a rename made meanwhile win. Off by
      default.
    - The command catalog carries each command's `argumentHint` and `subcommands`.
  - `agent-ui-terminal` (major):
    - The full terminal UI attached to a host's session reads a workspace entry's detail, sends input
      to a background task, stops a waiting self-paced loop on Esc, and completes subcommands.
    - `renderAttachedApp` takes `mode: 'drive' | 'observe'` (default `'drive'`) and `announce`. In
      observe mode the terminal sends only what an observer may send, refuses prompts, host commands,
      abort and loop stop with a read-only notice, still runs `/exit` and its own commands, and its
      status bar says it is observing. `ITuiChannelSnapshot` gains `readOnly`.
    - The in-process terminal no longer names sessions; it builds its session with `autoName: true`.
      `ITuiInteractionChannelOptions.onAutoNamed` is removed.
- 9721162: The command catalog says who runs a command, and which surfaces can run it.

  - **`agent-interface-command` (major).**
    - Adds `TCommandRunner` (`'runtime' | 'client'`) and `TCommandSurface` (`'terminal' | 'gui'`).
    - `ICommand` gains optional `runner` and `surfaces`.
    - `ICommandListEntry` gains optional `surfaces` and a **required** `runner`. An implementation of `listCommands()`, or any code that constructs an `ICommandListEntry`, must now emit `runner`; a command that declares none gets `'runtime'`.
  - **`agent-framework` (minor).**
    - `ISystemCommand` gains optional `runner` and `surfaces`, and the command listing carries both.
    - An undeclared runner resolves to `'runtime'`.
    - `SessionTerminalHandoffGate` is exported for a terminal client that hands its own terminal to a command.
  - **`agent-command` (minor).**
    - `/shell`, `/editor`, `/theme` and `/keybindings` declare `runner: 'client'` and `surfaces: ['terminal']`.
    - `createTerminalClientCommands()` builds the same four commands, from the same execute functions, for a terminal client to run itself. The set follows the preset's module selection.
  - **`agent-ui-web` (minor).** The `/` menu marks a command that runs in the terminal with a "terminal" badge.
- 6e6b06b: A wire client can now render the whole session the way the in-process terminal UI does: the full
  history, the context window as it changes, when the history changes, and where each turn came from.

  - `agent-interface-session` is **`major`**: `ISessionConversationRead` gains a required
    `getFullHistory()`. Any implementation of it, or of `IInteractiveSession`, must add it.
  - `agent-transport` is **`major`**:
    - It adds `get-history { fromIndex? }` → `history { startIndex, total, entries }`. The history
      crosses one bounded page at a time (at most 256 KiB of entries; a single larger entry is sent
      alone), from `fromIndex` (default 0), so no reply grows with the session. The client asks for
      the next page after the previous one arrived. Entries are `IWireHistoryEntry`: a history entry
      with an ISO 8601 `timestamp`. An observer may send it.
    - `complete` and `interrupted` carry the turn's result without the session's history
      (`TWireExecutionResult`); a client reads the history with `get-history`.
    - It adds `get-prompts`: the host sends the permission and ask prompts still open as the
      `permission_request` / `ask_request` frames that asked them, for a client that attached later.
      An observer may not send it.
    - `pending` gains an optional `pendingCount`: a host sends it when it knows how many prompts are
      queued, and a client that gets none counts the prompt it shows. The host sends `pending` in
      reply to a `submit` once it has taken the prompt, so a prompt queued behind a running turn shows
      as queued.
    - `command` takes an optional `requestId`, which the host echoes on the command's
      `command_result` or `protocol_error`.
    - The session's `context_update` is pushed as the `context` frame that `get-context` answers with.
    - `compact`, `skill_activation` and `memory_event` push the new `history_changed`; the client
      reads the history again.
    - `turn_source` is pushed as the new `turn_source` frame.
    - An exhaustive map over `TClientMessage` or `TServerMessage` types must add the new variants,
      and `IProtocolSession` now requires `getFullHistory()`.
  - `agent-transport-http` is **`major`** only because `IHttpTransportSession` includes the conversation
    read role, so a session handed to it must now provide `getFullHistory()`.
  - `agent-framework`: `SessionSlot` forwards `getFullHistory()` to the current session.
  - `agent-ui-web` receives the new frames and does not render them.
- caaab20: `/rewind` works again. Every session the CLI builds for a trusted workspace captures edit
  checkpoints; before, none did, and `/rewind` failed everywhere with "Edit checkpoints require
  project authority."

  - `agent-cli` (patch): a trusted workspace composes an edit checkpoint store for the terminal UI, a
    print run, a served runtime and each session a daemon keeps live. Every session gets its own
    store, pooled or switched to in the terminal UI, since two can run turns at the same time. On a host that cannot prove a project write
    stays inside the project (every platform but Linux), none is composed: a checkpoint could be
    neither saved nor restored there.
  - `agent-command` (patch): where a session has no checkpoints, `/rewind` says why: a restricted
    workspace is told to run `robota trust --yes` and restart the configured CLI, and a host that cannot write
    the project safely says so. `/rewind list` reports this as a failed command instead of throwing.
  - `agent-framework` (minor): a checkpoint operation on a session without a store throws
    `EditCheckpointsUnavailableError`, whose `reason` is `host-cannot-write-project`,
    `restricted-workspace` or `no-checkpoint-store`. It is a `WorkspaceAuthorityRequiredError`, as
    before, named `EditCheckpointsUnavailableError`. `HeadlessInteractionChannel` takes an
    `editCheckpointStore` option.
  - `agent-ui-terminal` (minor): `renderApp` takes `createEditCheckpointStore` in place of
    `editCheckpointStore`, and builds each session its own store, since a session switch can build the
    next session before the old one's turn ends. `TuiInteractionChannel` keeps `editCheckpointStore`:
    a channel runs one session.
- f01868f: `sandbox.autoAllowBashIfSandboxed` takes effect. The CLI confined shell commands in the OS sandbox,
  but no session learned about the sandbox, so a confined command still asked for approval in the
  terminal UI, a served runtime and MCP serve, and a print run with no one to approve it refused it.

  - `agent-cli` (patch): a served session, and each session a daemon keeps live, receives the sandbox
    the shell tools run under.
  - `agent-framework` (minor): `HeadlessInteractionChannel` takes a `sandboxClient` option and hands it
    to the session.
  - `agent-ui-terminal` (minor): `renderApp` and `TuiInteractionChannel` take a `sandboxClient` option
    and hand it to each session they build.
- e8779c9: A subagent consults the sandbox its shell tools run under, as its parent does. With
  `autoAllowBashIfSandboxed` on, a confined command the subagent's gate leaves to the mode now runs
  without a prompt. Before, a `context: fork` skill asked for approval, and a print run refused it.
  An Agent-tool subagent in `auto` mode sent a command allowed by a broad rule like `Bash(npm *)` to
  its classifier instead. A background policy's ceiling is still checked first: nothing outside it
  runs.

  - `agent-framework` (minor): `createSubagentSession` takes a `commandSandbox` option. The fork and the
    in-process runner derive it from the parent's sandbox, the instance their inherited tools run
    under. `sandboxApprovalFor` is exported.
  - `agent-subagent-runner` (minor): `ISubagentWorkerComposition` takes an optional `createSandbox`. The
    worker builds that sandbox once and hands the same instance to `createTools` and to the session.
  - `agent-cli` (patch): the configured product's worker composition builds the OS sandbox through `createSandbox`, so
    a child-process subagent approves what its parent approves.
- 193a0bc: `${CLAUDE_SKILL_DIR}` in a skill expands to the absolute folder its `SKILL.md` is in; it used to expand to an empty string. A skill's `` !`command` `` gets `CLAUDE_SKILL_DIR` and `CLAUDE_SESSION_ID` in its environment, so the shell expands them there too (`TShellExecFn` takes an optional `env`). Skills from host folders and a trusted project carry the folder, and bundle-plugin skills and commands record theirs. `ICommand` gains `skillDirectory`, and `IContributionSource` an optional `locate()` that names the absolute path of a root-relative one.
- 54e2848: `createQuery()` takes `model`, `allowedTools` and `deniedTools`, and the query function has `shutdown()`.

  - `model` picks the model, so a query works with any provider without a settings file; before, it always asked for Anthropic's default model.
  - `allowedTools` lets named tools (your own `additionalTools`, say) run in the `default` mode without a `permissionHandler`; `deniedTools` are never offered to the model.
  - Calls on one query function run one at a time and each resolves with its own reply. Before, concurrent calls all resolved with the first turn's reply.
  - `await query.shutdown()` ends the query's session; a call still running or waiting rejects, and so does every later one.
- e8d70ac: A first run finds a provider, instead of a dead end. `robota --serve` (and the daemon it starts) no
  longer refuses when no provider is configured: it starts in setup mode, and the GUI's conversation area
  shows a "Connect a model provider to start" panel with a "Set up provider" button in place of the
  composer. Answering it configures and swaps in the first provider live, with no restart. A startup
  failure now says why — `robota daemon start --json` and the desktop app's fatal screen report the
  child's own reason instead of a generic "readiness channel closed", and the fatal screen gets a Try
  again button. `trust status --json` and the desktop trust dialog list only sources whose state trust
  would actually change, instead of naming one this platform could not determine; the dialog shows one
  sentence and a collapsed Details section. `robota --serve --open` in an untrusted folder now asks at
  the terminal (trust it, start Restricted, or quit) when someone is there to ask, instead of refusing
  outright.
- 7116367: Credentials the runtime holds for itself no longer reach the commands it runs.

  - `agent-cli` — once a workspace's settings are admitted, every variable a provider profile or
    definition names as its credential (`$ENV:` references, and defaults such as `OPENAI_API_KEY`)
    leaves the process environment, so tools, hooks, background shells, a skill's `!` commands and
    the environment an MCP header helper inherits no longer carry it, a hosted worker's broker token
    included (a variable an MCP definition references explicitly still resolves); the provider keeps
    authenticating from the startup snapshot. A user or managed settings layer can let
    commands see one with `"commandEnvAllow": ["NAME"]`; project settings cannot. With the OS sandbox
    on, confined commands can no longer read `settings.json`, `credentials/`, `mcp-credentials/` or
    `remote-host-identity.json` under the user state directory. **Behavior change:** a command that
    relied on inheriting a provider key now needs the opt-in, and a host embedding `startCli` finds
    those variables gone from its own `process.env` afterwards — a later in-process call must pass them
    in its `environment`.
  - `agent-framework` — the settings schema gains `commandEnvAllow`; `checkSettingsDocument` and
    `buildProviderProfilesSnapshot` take an optional environment map to resolve `$ENV:` references
    against instead of the live process environment.
  - `agent-command` — provider startup checks credentials against the host's environment snapshot.
  - `agent-tools` — `OsSandboxClient` takes `hiddenPaths`, always hidden from confined commands and
    not changeable by sandbox settings.
  - `agent-subagent-runner` — a child-process subagent removes its provider credential variable from
    its own environment once its provider is built, unless the start payload says the owner opted it in
    (`keepProviderCredential`).
  - `dag-node-instant-node` — prompt nodes accept an env resolver (`createPromptBackedNodeDefinition`'s
    third argument, `rehydrateInstantNode`'s `resolveEnv`) for their `$ENV:` credential default.
  - `agent-command-workflows` — `/workflows create` and `/workflows run` resolve prompt-node credentials
    from the host's environment snapshot.
- 5bb675a: Provider commands check a profile's `$ENV:` or default credential against the host's environment snapshot, so `/provider switch`, `/provider test`, `/provider add`, `/provider edit` and a cross-profile `/model` keep working while the runtime withholds its own credentials from `process.env`.

  - `IProviderCommandModuleOptions` takes an optional `env`, and `createDefaultCommandModules` takes `providerEnvironment`. The CLI passes its startup snapshot.
  - The git that isolated subagents run, and so the repository's hooks, now get the command environment instead of the full snapshot.
- e706b43: Live telemetry can name its spans with the OpenTelemetry GenAI semantic conventions. Set
  `PRODUCT_TELEMETRY_SEMCONV` to `gen_ai` to export `invoke_agent`, `chat {model}` (client) and
  `execute_tool {tool}` spans with `gen_ai.*` attributes, keeping Robota-only facts as `agent.*`; or to
  `gen_ai/dup` to emit both attribute sets while dashboards move. The default, `agent`, exports exactly
  the spans it did before. An unknown value, or the setting while neither traces nor metrics are exported,
  refuses startup. Console traces under a GenAI mode print the same projected spans.

  The live prompt trace now carries each tool body's name (the session's tool-body observation includes it
  and the framework's live projection passes a label-safe name through); it reaches spans only under a
  GenAI mode and is never written to session history.
- 115e104: **A command's caller can cancel what a skill command starts, including while the skill is prepared.**

  `ISessionCommands.executeCommand` takes an optional trailing `{ signal }`. For a skill command it
  reaches the turn the skill submits or the fork it runs, and the work before them: a cancel stops the
  skill's activation before or after its shell expressions (once they start, all of them run to the
  end), refuses a turn not yet started and interrupts one that is, and stops a fork. A command cancelled this way
  rejects with the signal's reason whichever step the cancel reached, and a cancelled fork is not
  recorded as an error. Before, a cancel that landed before the skill submitted its turn found nothing
  for `abort()` to stop, and the turn then ran; a fork skill run as a command ignored the cancel. A
  command that starts neither a turn nor a fork ignores the signal; every existing call keeps its shape.

  A fork skill now receives the signal of whatever runs it, so a fork the model starts inside a turn
  stops when that turn is aborted instead of running on.

  `robota acp` hands each `/command` prompt's signal to the command, so `session/cancel` stops a skill
  command's turn or fork even when it lands before the turn has started.
- 04719a9: **A permission request names the tool call it is about.**

  `IPermissionRequestEvent` gains an optional `executionId`: the same id the call's `tool_start` and
  `tool_end` carry, so a surface can hold one row from the request to the call's end. The session's
  permission path carries the call's id from the tool wrapper to the prompt (`IPermissionAskContext.executionId`)
  and the framework's prompt registry stamps it on the event, so it reaches every client that receives
  the event, the WebSocket and HTTP `permission_request` frames included. It is present whenever the
  session reports that call (its own, or an in-process background agent's) and absent for a
  child-process agent's forwarded request.

  The ACP agent transport keys its permission rows by that id: the request's `toolCallId` is the
  call's execution id, its start and end address the same row, a denial the session decides on its
  own while the editor's dialog is open closes that one row, and two same-named calls each follow
  their own row whatever order the editor answers in. A request that names no call gets a row that
  closes with the answer, and is closed at the end of the turn if no answer came. The name-ordered
  matching is gone.
- 04a6de4: **Reasoning text a provider streams now reaches the editor as an ACP `agent_thought_chunk`, through a new `thinking_delta` session event.**

  `IChatOptions.onThinkingDelta`, `IRunOptions.onThinkingDelta` and `IResumeExecutionOptions.onThinkingDelta`
  (typed `TThinkingDeltaCallback`) carry reasoning text from a provider through the run, and the session
  options (`ISessionOptions.onThinkingDelta`, `ICreateSessionOptions.onThinkingDelta`) hand it to the
  session's owner. `InteractiveSession` emits it as `thinking_delta(delta)`, beside `text_delta`. The
  text is never part of the reply: it is not appended to the conversation, not streamed through
  `onTextDelta`, and the core adds no record of its own for it (no text-delta log entry, no
  `provider_stream_raw_delta`); a provider's own native payload capture and response metadata keep
  what the provider sent, as before. A reasoning delta counts as provider activity for the idle
  timeout whether or not anyone listens to it, so a model that is only thinking is not cut off. The
  existing `thinking(isThinking)` event is unchanged and remains the busy indicator. Where a provider
  sends no reasoning text, nothing is emitted and nothing new is switched on.

  `@robota-sdk/agent-interface-session` is a major change because a new session event name makes an
  exhaustive map over the event names stop compiling until it classifies the event.

  `@robota-sdk/agent-transport-acp` sends each non-empty `thinking_delta` to the editor as an
  `agent_thought_chunk`, in order with the message chunks, so `robota acp` shows the model's reasoning
  in the editor. A turn that streamed only thoughts still shows its result text, because only reply
  text marks a turn as streamed. The WebSocket wire, the HTTP stream, headless stream-json, `query()`
  and the terminal UI do not carry the new event in this change (`@robota-sdk/agent-transport` and
  `@robota-sdk/agent-ui-terminal` classify it as non-surface). A forked skill and an in-process subagent
  pass their reply text up but not their reasoning.

  Two providers already receive reasoning text and now report it. `@robota-sdk/agent-provider-openai`
  passes `response.reasoning_summary_text.delta` events of a streamed Responses call to
  `onThinkingDelta`; the API sends them only when the provider profile asks for a reasoning summary, and
  no request option changed; a summary streamed in several parts, and the summary of a later reasoning
  item, each start on a new paragraph (`\n\n`) so the parts do not run together.
  `@robota-sdk/agent-provider-openai-compatible` reports the text of Gemma's thought channel, which the
  provider already removed from the reply, as it streams across chunk boundaries, with each later
  channel of one reply on a new paragraph; the reply text is unchanged. No other provider reports
  reasoning, and Anthropic thinking is not enabled. A model fallback chain still moves to the next model when only reasoning had streamed.

  The scripted test provider (`@robota-sdk/agent-core/testing`) accepts an optional `thinking` string on
  a turn and delivers it through `onThinkingDelta` before the turn's text; the scripted session harness
  collects `thinking_delta` and now keeps a scripted tool-call turn's `usage`, which it used to drop.
- 0ba247b: A tool result can now carry a view its source declared (an MCP app), and a surface can invoke a
  runtime tool through the session's permission gate with a prompt. This is the contract and wiring
  layer: nothing produces a view yet, and the GUI does not yet host one.

  - `agent-core` — `IToolResult.view` carries an `IToolAppView` (source, `ui://` resource, mime type,
    HTML, structured content, callable tools, the call's input). `view` is now a typed key of
    `IToolResult`, so an extension that already used a `view` key with another type must rename it.
    The view is display data: it never enters model context or the size that decides a spill, and a
    result replaced by its reference keeps it.
  - `agent-interface-session` — `invokeRuntimeTool` takes `permissionInteraction` (`'interactive'` or
    the default `'deny'`), a `driverId` (a host that attributes prompts names it as the requester) and
    an `executionId` its events carry. A finished model call's `tool_end` names its view with
    `IToolState.appView` (`viewId`, source, resource), and the new
    `ISessionToolAppViews.readToolAppView(viewId)` reads the document. A permission handler may take
    `{ signal }`, and aborting it withdraws the prompt.
  - `agent-session` — a direct call asks a person only when its caller says so, and the handler is
    given the call's own signal; the tool end event carries the view, never in the logged result data.
  - `agent-framework` — the view of a model's call is kept under a `viewId` the session mints, in a
    bounded per-session store (16 views, 4 MiB each, 16 MiB in all, measured on the whole serialized
    view), and read on demand, so the document never rides `tool_end` to every surface, never enters
    the recorded history, and a repeated provider tool-call id cannot overwrite another turn's view.
    A malformed view is dropped. A direct call keeps and names no view, recognised by the id it was
    started with. A submission or agent wakeup that arrives while a direct call holds the session is
    queued behind it, as during a turn, instead of refused. A direct call acting for a driver
    attributes its permission prompt and tool events to that driver, and aborting its signal withdraws
    an open prompt from every surface.
  - `agent-transport` — a driving connection sends `call-app-tool` (answered by `app_tool_result`) and
    `read-app-view` (answered by `app_view`). A call names its view and reaches only the tools that
    view's source declared; a call or read that decodes but cannot be served answers `protocol_error`
    echoing the `requestId`, while an observer's attempt is refused like any non-read. A call still
    waiting on its prompt is cancelled when its connection goes away (for the resume bridge, when the
    bridge is disposed). `maxFrameBytes` bounds an app answer to what a carrier's channel carries;
    the WebRTC carrier uses a history page's worth. `IProtocolSession` now includes the runtime-tool
    and app-view roles.
  - `agent-ui-web` — the two new server messages are recorded as not rendered until the app-view host
    consumes them.

  An implementation of `IInteractiveSession` or `IProtocolSession` outside this repository must add
  `readToolAppView` (and, for `IProtocolSession`, `listRuntimeTools` and `invokeRuntimeTool`); the
  members are required so a host cannot silently lack them.
- 7d9cc66: Keep host-declared inline human controls reachable during active turns. Plugin disable and uninstall can withdraw future dispatch without changing model invocation or host command policy.
- 4c5148e: ARCH-005 Stage S2 — `configured CLI` is now expressed as an `IProductProfile` and assembled by `assembleProduct`;
  the hand-wired composition root in `agent-cli` is gone.

  - **`@robota-sdk/agent-product`** — provider construction returns IN-KERNEL. `assembleProduct` builds the
    provider from `providerDefinitions` + the shell's already-resolved `providerSettings` vian agent-core's
    pure `createProviderFromConfig`; `provider` is now an OPTIONAL injected override. Both are optional, so a
    Mode A profile can carry only `providerDefinitions`. The fold stays pure and IO-free — every
    settings/env/file read still happens in the shell. Adds `IAssembledProduct.buildRuntimeOptions`, the pure
    overlay `buildRuntime` delegates through, and `IAssembledProduct.providerDefinitions`.
    **Breaking for pre-release consumers:** `IProductProfile.providerDefinitions` is now required and
    `IProductProfile.provider` / `IAssembledProduct.provider` are now optional.
  - **`@robota-sdk/agent-framework`** — a scoped, additive session seam: `agentDefinitions` on
    `TInteractiveSessionOptions` / `ICreateSessionOptions`, composed into the built-in agent tier ahead of
    `BUILT_IN_AGENTS`, so capability-pack subagents actually reach the runtime. Precedence: discovered
    project/user definitions > injected > built-in. `AgentDefinitionLoader` now dedupes within that tier
    (first wins). Absent ⇒ unchanged behavior.
  - **`@robota-sdk/agent-transport` / `@robota-sdk/agent-transport-tui`** — forward the optional
    `agentDefinitions` through the headless and TUI channels so every product surface carries the seam.
  - **`@robota-sdk/agent-cli`** — `configured CLI`'s identity (branding, provider surface, presets,
    `packs: [codingPack]`, base command modules, injected transports/runners/subagent factory) is declared as
    data in a product profile and folded by `assembleProduct`. The coding command modules (`/shell`,
    `/editor`) now come from `pack-coding` rather than the base set, so the pack is load-bearing. What remains
    in the CLI is product-shell only: arg parsing, settings/file IO, terminal notices, first-run/init/
    `--configure`, memory + session-resume UX, and print/serve/TUI mode dispatch.

  End-user `configured CLI` behavior is unchanged in substance — the assembled command-module set, provider surface,
  tool set, subagent roster, and preset resolution all match the pre-change assembly — with one accepted
  cosmetic delta: `/shell` and `/editor` now appear at the END of `/help` output and of the slash-command
  autocomplete popup rather than mid-list, because they arrive from `pack-coding` and both surfaces render in
  module-insertion order. Same commands, same behavior, different position.
- 37af5dc: ARCH-006 + ARCH-007 — the capability-pack TOOL axis reaches parity with the command and subagent axes,
  and `configured CLI` consumes the composition kernel's RUNTIME SEAM instead of only its materials.

  - **`@robota-sdk/agent-framework` (ARCH-006)** — the default tool set is no longer hard-coded.
    `createSession` accepts `defaultTools`, which REPLACES the `createDefaultTools()` tier (`[]` suppresses
    it entirely) — the tool-axis mirror of NEUT-003's `builtInAgents` seam for subagents. The assembled
    list `defaultTools ⊕ additionalTools ⊕ goalTool` is now **deduplicated by tool name, first occurrence
    wins**, the same rule `AgentDefinitionLoader` applies within the subagent built-in tier. So a
    contributed tool with a NEW name is additive, a contributed tool that mirrors a framework default is
    deduped rather than listed twice, and a product can hand its whole tool surface to its capability
    packs. A name collision keeps the framework default and drops the contribution: the default tier is
    built WITH the session context (`cwd` supplies `agent-tools`' working-directory path guard, plus the
    sandbox client and retrieval adapter) and an already-constructed contribution carries none of it, so
    replacement is expressible only through the explicit `defaultTools` seam — never as a side effect of a
    collision. The edit-checkpoint wrap now covers the assembled set, so a pack-contributed `Write`/`Edit`
    is checkpointed too. Option threaded through `ICreateSessionOptions` / `IInitOptions` /
    `IInteractiveSessionStandardOptions`. Absent `defaultTools` and absent a duplicate name, every existing
    path is byte-identical.
  - **`@robota-sdk/agent-product` (ARCH-007)** — `buildRuntimeOptions` no longer overwrites a
    caller-supplied `commandModules`. A shell that has already narrowed the merged `base ⊕ packs` superset
    (as `configured CLI` does with its preset's enabled/disabled delta) keeps that selection; the assembled set is
    overlaid only when the caller left it unset — the same rule `permissionMode` already followed.
  - **`@robota-sdk/agent-cli` (ARCH-007)** — `startCli` now routes through
    `product.buildRuntimeOptions(...)`. The shell resolves its own session inputs and the kernel lays the
    product-owned materials on top: the packs' tools (`additionalTools`), the packs' subagents
    (`agentDefinitions`), and the default preset's permission posture when `--permission-mode` left it
    unset. The hand-threaded `product.subagents` path and the three per-surface
    `args.permissionMode ?? resolvedPreset.permissionMode` expressions are gone — every surface binds to
    the one kernel result.

  End-user `configured CLI` behavior is unchanged: the assembled command-module set, provider surface, tool set,
  subagent roster, preset resolution, and permission posture all match the pre-change assembly.
- 2ebff01: Emit the complete persisted checkpoint and branch lifecycle, forward plan, context-refresh, and
  branch events through protocol transports, and render deterministic bounded notices in the TUI.
  Transport-owned delivery failures now enter the owning carrier cleanup lifecycle without reversing
  an already-committed session operation.
- b078afa: Forward the runtime-owned session store into headless sessions by default while preserving explicit
  per-session override and disable semantics.
- 0f98419: ARCH-037 — published-contract hygiene.

  **Breaking for anyone importing these from `@robota-sdk/agent-interface-transport`** — hence `major`,
  matching ARCH-031's precedent for a barrel that loses names (a `minor` would file the removal under
  "Minor Changes" and a beta consumer scanning for breaking changes would meet it as a `TS2305` after
  upgrading instead). The package is
  pre-release and the repo keeps no compatibility shims, so the names are removed rather than deprecated;
  both are re-exports of types `@robota-sdk/agent-core` owns and still exports under the same names.

  - `IActionRequest` — import from `@robota-sdk/agent-core`.
  - `TBackgroundPermissionPolicy` — import from `@robota-sdk/agent-core`.

  `TActionResponse` deliberately STAYS. It is the one path by which `agent-transport-gui` and
  `agent-transport-protocol` can name the type: neither may depend on `agent-core`, and `agent-core` is
  the bottom layer, so the type cannot move down either. It is now a named exception carrying that
  reasoning in the source.

  **Added** to `@robota-sdk/agent-framework`: `ICreateDefaultToolsOptions`. `createDefaultTools` was
  exported without it, so a consumer could call the function but could not name what it must pass —
  they had to reverse-engineer the shape or cast into it. A new `barrel-parameter-types` harness floor
  now fails on that shape rather than leaving it to review.

  `@robota-sdk/agent-executor` is a patch only: it now sources `TBackgroundPermissionPolicy` from
  `@robota-sdk/agent-core` (which it already depends on) instead of through the interface package. Its
  own published surface is unchanged.
- d312755: Provider DIP Stage D (ARCH-PROVIDER-005): invert the skill node's dependency on the
  agent-framework assembly. New `ISkillExecutionPort` contract in
  `@robota-sdk/agent-interface-transport`; `@robota-sdk/agent-framework` exports
  `createSkillExecutionPort()`; `@robota-sdk/dag-node-skill` now requires an injected
  `skillPort` (via `ISkillNodeDefinitionOptions.skillPort`) and no longer depends on
  `agent-framework`. The concrete port is injected at the `dag-nodes-default` composition
  root. Closes ARL-11 (skill-half).

  BREAKING (@robota-sdk/dag-node-skill): `SkillNodeDefinition`/`SkillResolverRuntime` now
  require an injected `skillPort`; the no-arg `createSkillNodeDefinition()` factory is removed.
- 1e3f91a: CMD-004 Phase 2 Stage E (breaking, beta line): the legacy `TCommandEffect` union and
  `ICommandResult.effects` are DELETED. Commands emit the split contract directly —
  `hostActions` (session-executed via `ICommandHostAdapters`; works headless and remote) and
  `uiIntents` (requester-routed `ui_intent` session events with UI-neutral `show-*` names).
  Final carriers for the former notification effects: `session_renamed` and the new
  `history_cleared` are BROADCAST session events (forwarded to every WS surface, folded by the
  TUI transcript/title and the GUI reducer's new `sessionName`/transcript-reset state);
  `session-execution-started` rides `result.data.sessionExecution`; the plugin-registry refresh
  rides `result.data.pluginRegistryReloaded`. A mechanical grep floor
  (`command-effect-grep-floor.test.ts`) keeps `tui-requested`/`TCommandEffect`/`effects:` out of
  every `packages/*/src` production tree.
- 7d9cc66: Expose declarative contribution descriptors for installed bundles and resolved MCP sources,
  including source generations, host capability requirements and compatibility diagnostics.
  Revalidate MCP approval, source identity and workspace trust before new dispatch, preserving
  outcomes of calls already started and refusing retained tools after shutdown.
- 7d9cc66: Preserve an explicitly supplied host tool scheduling policy through session assembly and CLI presentation modes, retaining permission admission and conservative handling of undeclared resources.
- 4b76cfa: NEUT-005 (wave 2): restore an actionable context-capacity hint at the surface tier, neutrally. The zero-dependency `agent-core` layer emits a product-neutral hard-capacity notice and exposes the `IAgentConfig.contextCapacityHint` seam (wave 1). This wave wires that seam end-to-end without baking product vocabulary into a neutral library:

  - `agent-session`: `ISessionOptions.contextCapacityHint` is forwarded into the ConversationAgent config (`buildConversationAgent`), making the core seam reachable from the consuming layer.
  - `agent-framework`: new `deriveContextCapacityHint(commandModules)` derives the concrete remediation wording from the surface's OWN registered command set (names a registered `compact` command → `"Run /compact and retry."`; `undefined` when none, leaving the neutral core default). It is applied automatically in interactive session assembly across the TUI, print, and `--serve` surfaces.
  - `agent-cli`: the default command set registers `/compact`, so end users regain the actionable hint.
  - `agent-interface-transport`: reworded the `'allow-project'` permission comment so it no longer hardcodes a storage path (the location is owned by the consuming layer), matching the `agent-session` twin.
- d9bd9ec: Framework neutrality batch (NEUT-001/003/004/007): `planSelfHostingVerification` now requires injected
  command templates (repo-process literals evicted from the library); built-in agent set, subagent prompt
  suffix, and self-verification content are injectable; `claudeMd` renamed to `projectNotesMd` (breaking,
  beta line); `.agents/tasks` context injection is now opt-in via `taskContext` settings and the unused
  `updateTaskFileStatus` write API was removed; memory candidate-extractor trigger/vocabulary policy is
  constructor-injectable with the previous bilingual/dev set as the documented default; session-name
  sanitizer is Unicode-aware (non-Latin titles preserved).
- 90e7a10: The default background observer warning code and exported `OBSERVER_FAILURE_WARNING_CODE` value
  change from `PRODUCT_BACKGROUND_OBSERVER_FAILURE` to `BACKGROUND_OBSERVER_FAILURE`. Hosts matching
  the old warning code should match the new neutral code or provide `observerFailureWarningCode` in
  their background manager or session options. The configured CLI supplies its existing code explicitly
  across print, goal, serve, MCP, and TUI sessions.
- fcb0da3: PAYLOAD-2153: make external-payload replay stable across Linux, macOS, and Windows.

  - Add the domain-free `@robota-sdk/agent-file-authority` leaf with bounded, root-relative reads over retained native handles and a typed, path-safe refusal taxonomy.
  - Route session replay and framework project reads through the shared authority while preserving their existing domain-specific budgets, integrity checks, and error mappings.
  - Expose the canonical safe session-id predicate through the framework facade so CLI exact-session lookup stays within the SDK package boundary.
  - Package the pinned native bridge in clean-installed Node CLI archives and exact-host standalone Bun binaries, refusing unsupported or mismatched targets before artifact mutation.
- 9665c6e: Make the permission and "ask the user" flows transport-neutral (REMOTE-007 / B4-2a). A session now
  emits `permission_request` / `ask_request` / `prompt_resolved` events and exposes
  `resolvePermission` / `resolveAsk`, so any attached surface — local TUI, a WS/WebRTC driver, or a web
  UI — can render and answer the SAME prompt (local == remote). The framework builds event-emitting
  default handlers bound to the session emitter (id-keyed parking, fail-closed on zero listeners / on
  detach / backstop, teardown drain on abort/cancelQueue/shutdown), replacing the injected
  askHandler/permissionHandler at their source. `getUserInteraction()` is gated on the `ask_request`
  listener count so the headless "no-human ⇒ proceed" contract is preserved. The WS protocol carries the
  new events + `permission-response` / `ask-response` verbs, and WebRTC gets them for free via the shared
  handler. No `/remote-control` enable path is added.
- 44393be: Add the `/remote-control` enable path (REMOTE-008 Stage B4-2b) — turn on P2P remote control locally, get
  a QR + link, and a paired device co-drives the SAME live session over pairing-gated WebRTC. The command
  is a declarative trigger returning `remote-control-enable-requested`/`-stop-requested` effects (SSOT
  agent-interface-transport) and reads state via a new `ICommandHostAdapters.remoteControl.getStatus()`;
  the TUI dispatches the effects to injected callbacks; all transport construction lives at the agent-cli
  composition root (`WsSignalingClient` + pairing-gated `WebRtcTransport`, relay URL from
  `transports.webrtc.options.relayUrl`, QR/link rendered into history). Fail-closed: no relay configured ⇒
  does nothing; pairing mismatch/timeout ⇒ the session is never exposed. Consumes REMOTE-007 so a paired
  remote owner answers their own permission/ask prompts over the WebRTC channel.
- c7fa299: REMOTE-003 + REMOTE-006 (merged — net behavior; the interim deny-by-default gate never appeared in a
  published version): commands now carry an invocation source. A `'remote'` value is added to the command
  invocation source (SSOT relocated to `@robota-sdk/agent-interface-transport`, re-exported by
  `agent-framework`) and an optional `source` is threaded into
  `IInteractiveSession.executeCommand(name, args, source?)` (defaults to `'user'`, so all local callers are
  unchanged). The shared `createWsHandler` tags transport-origin commands `'remote'`. Policy: local == remote
  (owner principle) — pairing is the sole trust boundary, so a transport-origin command runs exactly as a
  locally-typed one under the universal permission system (permission modes + PermissionEnforcer + the
  ask/approval handler); `createDefaultRemoteCommandPolicy()` allows by default. The `IRemoteCommandPolicy`
  seam remains as an OPTIONAL, user-configured restriction, and the genuinely-remote WebRTC path stays
  pairing-gated.
- fde558e: Forward organization policy through TUI, print, and goal sessions so blocked commands are enforced consistently. Preserve print/goal preset generation, language, prompt-seed, and structured-response options through the headless channel, and guard declared session-capability projections against silent field loss.
- cbee54e: Surface unmatched preset command-module names instead of silently dropping them (INFRA-032). A preset `enabledCommandModules`/`disabledCommandModules` entry that matches no built command module — a short form like `"editor"` instead of `agent-command-editor`, or a typo — is now reported as a non-fatal notice on both the startup `--preset` path (CLI terminal) and the in-session `/preset` path (command result). Detection lives once in agent-framework's new pure `findUnknownModuleNames`, and agent-command's duplicate module filter now delegates to the framework's `selectCommandModules`; `createDefaultCommandModules` returns `{ modules, unknownModuleNames }`.

### Patch Changes

- 5307f8a: Discriminate `IBackgroundTaskResult` by kind, the same way `TBackgroundTaskRequest` already is:
  `exitCode`/`signalCode` exist only on the `process` member and `usage` only on the `agent` member,
  instead of being optional-and-unreachable on every kind. `IBackgroundTaskResult<K>` narrows to the
  kind-specific member; called with no type argument it is still the full union, which is what
  `IBackgroundTaskState.result` continues to hold (that field stays undiscriminated — a later change).
  `ISubagentJobResult` is now derived as `Omit<IBackgroundTaskResult<'agent'>, 'kind'>` rather than a
  hand-maintained `Omit<IBackgroundTaskResult, 'kind' | 'exitCode' | 'signalCode'>`.

  `IBackgroundTaskHandle` gains the same kind parameter as `IBackgroundTaskStart`: a runner declared
  for kind `K` resolves its handle's `result` to `IBackgroundTaskResult<K>`, so a caller that starts a
  known-kind runner gets a correctly-narrowed result with no cast, and reading a cross-kind field on it
  is a compile error. Consumers reading `state.result` through the generic (kind-erased) manager or
  task-state path are unaffected in behavior, but a `.exitCode`/`.signalCode`/`.usage` read there must
  now narrow on the result's own `kind` first, since the fallback default keeps `IBackgroundTaskResult`
  as the full union rather than the previously flat, always-present shape.

  `agent-session`'s session-record decoder now rejects a persisted result carrying a field outside its
  own kind (e.g. an `'agent'` result with `exitCode`) as corrupt, reported at that field's own path —
  the same corruption-reporting style the taskId/kind identity check already uses.

  **Breaking for `@robota-sdk/agent-interface-execution` and `@robota-sdk/agent-executor`**: code that
  read `exitCode`/`signalCode`/`usage` off an unnarrowed `IBackgroundTaskResult`, or that implemented
  `IBackgroundTaskHandle`/a custom runner without specifying its kind parameter, needs to narrow on
  `result.kind` (or specify the kind parameter) before those fields are visible again.
- b462ee7: Discriminate `IBackgroundTaskState` by kind, the same way `TBackgroundTaskRequest` and (as of the
  prior change) `TBackgroundTaskResult` already are. Fields only one runner ever produces now live
  only on that kind's member instead of being optional-and-cross-kind-reachable on every kind:

  - `agent`-only: `agentType`, `isolation`, `resumeSessionId`, `promptPreview`, and the
    worktree-isolation fields (`worktreePath`, `branchName`, `worktreeStatus`, `worktreeNextAction`,
    `worktreeBaseRevision`, `parentWorktreeStatus`).
  - `scheduled`-only: `schedule`, `nextFireAt`.
  - Every kind except `agent`: `commandPreview` (a process command, an MCP tool-invocation summary, or
    a schedule's shell command / wake instruction).
  - `state.result` is now `IBackgroundTaskResult<K>` — correlated with `state.kind`, not the free
    full-result union.

  `pid`, `logPath`, and `transcriptPath` stay on the shared base rather than becoming agent- or
  process-exclusive: the runner handle SPI already reports them for whichever runner's process
  happens to produce them, and a subagent run via the worktree/child-process runner carries a `pid`
  exactly as a `process`-kind task does. `timeoutReason` also stays base — session restore sets
  `'stale_worker'` on any non-terminal, non-rearmable task regardless of kind, not only agent ones.

  `IBackgroundTaskState<K>` narrows to the kind-specific member; called with no type argument it is
  still the full union. The session-record decoder (`agent-session`) now rejects a persisted task
  state carrying a field outside its own kind as corrupt, reported at that field's own path, the same
  way it already rejects a `state.result` whose kind disagrees with `state.kind`.

  **Breaking for `@robota-sdk/agent-interface-execution` and `@robota-sdk/agent-executor`**: code that
  read a kind-specific field (e.g. `state.agentType`, `state.schedule`, `state.commandPreview`) off an
  unnarrowed `IBackgroundTaskState` needs to narrow on `state.kind` first, since the fallback default
  no longer carries every field on every kind. `agent-session`, `agent-framework`, and `agent-command`
  land the corresponding narrowing at every read site the type change touched; no runtime behavior
  changes there beyond the state decoder's new corruption checks.
- 08a9bd6: The CLI update-check cache is now written owner-only (`0600`) into an owner-only directory (`0700`), instead of inheriting the process umask.

  SEC-020 made every writer into the CLI's own store owner-only and scoped this one file out as "not a session record", which left it the only file the product created there at `0644` under a permissive umask. The store directory is the confidentiality boundary and the file modes are the layer beneath it — an exception in that layer is only invisible while the layer above it holds.

  The write now goes through `writeOwnerOnlyFile`, which creates the parent owner-only and sets the mode at creation rather than tightening afterwards, so the file never exists readable. A cache an older version left at `0644` is repaired at its next write.

  `getUserUpdateCheckCachePath`, `readUpdateCheckCache`, `writeUpdateCheckCache` and `IUpdateCheckCache` moved to an internal `update-check-cache` module. **They are exported from the package root under the same names, so no import changes.**
- 3c81769: A supervised session accepts attach connections on its control socket.

  - A terminal of the same user sends `{"command":"attach","id","generation","mode":"drive"|"observe","protocol":1}`.
    The session compares the generation with its own. It refuses another generation, an unknown mode or
    protocol, or a fifth concurrent attach. Otherwise it answers `{"status":"attached","driverId":"attach:<n>"}`
    and carries the ordinary session protocol as newline-delimited JSON on the same connection.
  - The driver id is assigned by the session and a client-sent one is ignored. Turns submitted from an
    attached terminal are attributed to it and counted under the new `attach` usage surface.
  - `drive` sends prompts and answers the session's questions under the usual co-drive rules. `observe`
    is read-only and never counts as a surface that can answer, so an unattended session still denies
    its prompts at once.
  - Detaching or crashing ends only that connection: a turn in progress keeps running, a prompt no other
    surface can answer is denied, and the session returns to its unattached posture. A reader that falls
    1 MiB behind is disconnected, and an oversize frame closes only its own connection. Stopping the
    session ends attached connections with it.
  - Commands from an attached terminal carry the remote origin, so pairing, revoking and reading the
    pairing link stay refused. An attached terminal is never an operator approver; supervised sessions
    keep refusing mesh connections that need one.
  - A client may send its first frames in the same write as the handshake; only the handshake line
    itself is held to the control endpoint's line limit.
  - `agent-framework`: the surface a turn was submitted on now reaches its usage observation. It was
    dropped before, so remote-control turns were counted as `unknown`.
  - The terminal client (`robota session attach`) and the view keys come separately.
- 997f2fb: A revoked or closed external-event grant checks the token before it answers, so only a caller holding a valid
  token for that grant learns it was revoked; anyone else gets exactly the refusal a live grant gives. The TUI keeps
  revoked grants open-and-revoked on each session it binds so their tokens are still checked. The per-grant counters
  now also count the refusals the HTTP endpoint decides itself (a missing token, an oversize body).
- 267af5f: The execution containment seam states where tools run.

  - **`ISandboxClient.filesystem`** (`'shared' | 'separate'`, absent means `separate`).
    - With a **separate** filesystem (E2B, in-memory), every file tool goes through the sandbox, and
      `Glob`/`Grep`, which can only read the host, are withheld. Previously a remote sandbox still
      offered host-reading search tools beside sandbox-writing edit tools.
    - With a **shared** filesystem (OS-level confinement over the host's files), file tools stay on
      the host under the path guard, and only commands go through the sandbox.
  - **`describeExecutionContainment` / `routesFilesThroughSandbox`** name the containment (`host`,
    `sandbox-shared`, `sandbox-separate`) instead of inferring it from an absent value.
  - **`robota doctor` reports `execution.containment`.** the agent runtime composes no sandbox today, so the
    doctor says shell commands run unconfined on the host and the permission rules are the only
    boundary. The CLI composition and the doctor read the same value.
  - **The `Agent` and `BackgroundProcess` tools no longer fall back to `process.cwd()`** when they
    were built without an execution root. They report an assembly error instead, as the file tools
    already did (ARCH-010).
- e689c8e: Follow-ups to connection approval and `/handoff`.

  - `agent-transport-webrtc-web` — the browser remote client says `Waiting for the host to approve this connection…`
    (`awaiting-approval`) after pairing, and `Connected` only once the host's session answers. A host that closes the
    channel instead is shown as `refused` and is not retried, since a retry would only ask the operator again; a
    first connection lost before the host answered is `failed`. Reconnect attempts count until the host admits a
    connection, so a link that keeps dropping while approval is pending gives up instead of asking again and again.
  - `agent-core`, `agent-session`, `agent-framework` — a turn that did not come from the operator stores its
    `turnSource` (`peer`, `external`, `agent-wakeup`) beside `driverId` on the user message and in the display
    history (`IRunOptions.turnSource`), so a session handed off keeps where each turn came from.
  - `agent-cli` — a `/handoff` resent after a lost confirmation reports what stays behind as it is now, not as it was
    at the first attempt, and after refusing to resend a session that changed, the hand-off status shows that refusal
    instead of the earlier lost confirmation.
- 4241fc5: Device mesh follow-ups.

  - A device with no identity is pointed to `/devices add` on one of the user's devices and `/devices join`
    here, as well as to `/devices init`. The message says that `init` is for the first device only,
    because it creates a separate identity that can never link to the user's other devices. The `/devices`
    description and the `init` subcommand say the same.
  - An identity created mid-session (`/devices init`, or a successful `/devices join`) opens the mesh
    without a restart when `transports.mesh.enabled` is on.
  - If a session stalls for longer than the mesh lock's stale window (for example while the machine
    sleeps), another session can take the mesh over. The stalled session now notices this on its next
    lock refresh, closes its own mesh, and says why. Two sessions no longer run it together.
    `holdExclusiveFileLock` has a new `onLost` option for this.
  - `/peers` and `/handoff` still list and reach linked mesh devices when local same-host peer discovery
    fails. `/peers` says why sessions on this host are not listed. `ICommandLocalPeersAdapter` has a new
    optional `localDiscoveryOff` field for this.
  - `agent-transport-webrtc`: when lists become newer on a node (reissued, revoked, or adopted from a
    peer), the node sends them over every admitted connection instead of waiting for the next handshake.
    Reissues, revocations and enrolments in the CLI take effect this way at once. A receiver adopts a
    pushed list only if it is newer, issued by this user's signing key, and verifies. The push does not
    depend on the peer's capabilities, and it never reaches the application's message handlers.
- 007fd90: Authority per connection: pairing stays with the local operator, and driving needs the operator's yes.

  - `agent-interface-session-mobility` — `ConnectionAuthority` decides what one connection may do.
    `presence` and `message` are allowed; `delegate` and `handoff` ask the receiving operator for every
    request; `observe` and `drive` ask once per connection. With no `IOperatorApprover` the answer is
    no. `authorizeDelegation` turns an approved task into a peer turn from where admission placed the
    peer, ignoring anything else on the request, so the receiver's policy decides what it may do.
  - `agent-transport-webrtc` — `connectionApproval` asks the operator before a connection reaches the
    session, after every proof has run. Frames the peer sends meanwhile are held (bounded) and delivered
    only after a yes. A channel that closes first withdraws the question (the approval context carries
    an `AbortSignal`), and a later answer admits nothing. A first-pairing device is pinned for
    reconnect only once it is admitted.
  - `agent-command` — `/remote-control enable` and `revoke` from a connected surface are refused, and
    `status` never shows a connected surface the pairing link.
  - `agent-framework` — the `remote-control-enable` host action runs only for the operator's own
    command, whichever command asked for it.
  - `agent-cli` — every remote-control connection, a returning trusted device included, is put to the
    operator on the host terminal; without an interactive terminal it is refused.
- 7d77ce4: `/goal` turns no longer show the goal loop's instruction to the model as a user message. Each surface
  shows `Goal: <objective> (iteration n of max)`, and the session's auto-generated name comes from that
  line. The goal's `report_goal_status` and the self-paced loop's `report_loop_decision` are
  classified as inspections, so they neither ask for permission every turn in `default` mode nor get
  refused in `plan` mode, where a goal could never finish.
- 57280bf: Every published package now declares `"engines": { "node": ">=22.12.0" }`. Before, 27 of the 38
  packages declared no floor (`agent-core`, `agent-tools` and every provider among them),
  `agent-session` and `agent-file-authority` declared `>=20.19.0`, and the other nine declared
  `>=22.0.0`, so a consumer on Node 20 saw at most a warning from a transitive dependency.

  Why 22.12: `agent-cli` and `agent-ui-terminal` need Node 22 through `ink` 7, and the CommonJS entries
  of `agent-tools` and its dependents, `agent-transport`/`node` and its dependents, and
  `agent-ui-terminal` `require()` ESM-only dependencies (`p-limit`, `jose`, `chalk`), which Node 22
  supports unflagged only from 22.12. `engines` is advisory unless the consumer enables `engine-strict`.

  No code changes: `tsdown` now reads `node22.12.0` as its build target from the field.
- 18c0d5c: Every published package now exports `./package.json`, so `require('<package>/package.json')` and
  `import('<package>/package.json', { with: { type: 'json' } })` work instead of failing with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`, and each tarball now ships the package's `CHANGELOG.md`.
- 5a0ee96: Workspace trust no longer drops on its own. A grant was keyed by the repository config file and the
  volume's device number, so `git push -u`, a branch rename or delete, `git remote add`, or macOS
  renumbering a volume left a trusted workspace untrusted. Where the filesystem records a birth time
  (APFS, ext4, NTFS, …), the key is now the git directory's own inode and birth time, which hold through
  all of these while a repository recreated at the same path still does not inherit the grant; elsewhere
  the stricter config-based key stays. Granting or revoking also retires a trusted record left for the
  same worktree under an earlier key, so it no longer counts as a second trusted repository; it is
  marked revoked rather than deleted, so a repository that returns to that path never regains a
  generation an approval (such as a project MCP server's) was recorded against.

  Grants made before this change are keyed the old way: run `robota trust --yes` once more in each
  workspace. A workspace revoked before shows as untrusted until it is trusted or revoked again.
- 4e11579: `runGroupChat` runs on the Roundtable core.

  `runGroupChat`'s own `while` loop is replaced by a facade over `@robota-sdk/agent-roundtable`'s
  `Roundtable`: one step id becomes one participant, the caller's `selectNextStep` policy is adapted
  into a `TurnSelector`, and the core runs the only turn loop. The public contract
  (`IGroupChatOrchestrationSpec`, `SelectNextStep`, `IGroupChatOrchestratorDeps`,
  `IOrchestrationRunResult`) is unchanged, and so is the behavior it describes: the first speaker,
  threaded whole-transcript prompts, the `maxTurns` bound and its error message and check order, empty
  steps, the STARTED/STEP_STARTED/STEP_COMPLETED/COMPLETED/FAILED event sequence, per-step usage, and
  the original error object thrown on failure — including for inputs the old loop tolerated only
  because it never validated them, such as a non-finite or extremely large `maxTurns` or a step with no
  usable model id.

  A few differences are deliberate and small: the selector now receives a freshly built history array
  on every call rather than a reference into a mutated one; a duplicate step id keeps only its last
  definition and an empty step id can never be reached (both were already-unreachable edge cases in
  the old loop); and a non-integer `maxTurns` is rounded up for the core's own internal turn ceiling,
  though the selector's own bound check still compares the caller's exact value first. Reported step
  usage comes back as a plain-data copy (same values; undefined-valued keys omitted), and a reading that
  cannot be stored as finite JSON, such as one containing `NaN`, is left out of the step result instead
  of failing the run. Each call keeps a small in-memory operation log for its conversation; it is bounded
  per call and negligible at the default `maxTurns` (the step count).
- 3c1967f: Reloading plugins updates the live session's skill routing and model skill catalogue together
  with command completion. Disabled plugins stop being executable after reload, and unreadable
  settings clear the plugin skill snapshot. Hook changes require a new session.
- 5684612: A bundle plugin skill can use `${CLAUDE_PLUGIN_ROOT}`: it expands to the plugin's folder in the
  skill's body, and `` !`command` `` preprocessing gets it in the environment, as plugin hooks already
  did. Every skill's commands now get `CLAUDE_PLUGIN_ROOT` set (empty outside a plugin), so a value the
  host process carries never stands in for it. A session also loads project plugins, skills and hooks
  alike, only from a folder inside the trusted workspace; trust granted to one repository does not
  extend to a plugin folder elsewhere.
- 6ee8725: A user settings file that does not parse no longer reads as "no plugin is disabled". Plugin settings
  now refuse to read it: no plugin loads (skills, commands, hooks and themes alike), a plugin command
  such as `/plugin enable` fails instead of rewriting the whole settings file with the plugin keys
  alone, and `robota doctor` reports the plugin check as failed while still inspecting each installed
  plugin. The CLI already refuses to start with such a file; this covers a session started later in
  the same process.
- 6072e9a: Bundle plugin skills and commands now run. They were listed in the command menu, but typing one
  answered "Unknown command", and the model could neither see nor activate them: the session's skill
  router and the prompt's skill list read only the host's skill roots. A session now also loads the
  skills and commands of the bundle plugins it may load, once, behind the same gates as plugin hooks
  (not in a bare session, project plugins only in a trusted workspace, disabled plugins skipped). A
  session's own skill of the same name wins, then the first plugin to name it.
- 2e07cad: A subagent and a fork-context skill now start in the permission mode their parent is in at that
  moment. The runtime used to hand them the mode it was built with, so after a switch to `plan` a
  subagent the model started, or a skill it ran in a fork, still ran in the earlier mode and could
  edit. `IInProcessSubagentRunnerDeps` gains the optional `getParentPermissionMode`, which the session
  wires to its live mode; the in-process and child-process runners read it at spawn and fall back to
  `permissionMode` when it is absent.

  In plan mode the model can no longer run `/workflows create` or `/workflows build`: both save to
  the project, and `create` also runs the workflow. The user can still run them by hand.
- 2c612ba: Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- e079992: The Korean memory cues and sensitive-term words of the default automatic-memory policy now load from a locale data file (`src/memory/locales/ko.json`) instead of being written into the source. Matching behavior is unchanged.
- 60f3965: **`robota mcp serve --ask-client` puts a caller's permission and ask prompts to the calling MCP client through elicitation instead of failing them.**

  `@robota-sdk/agent-transport-mcp`: `createMcpTransport`, `createMcpHttpHost`,
  `createMcpRemoteHttpHost` and `createAgentMcpServer` take `askClient`. Off by default, every prompt
  is a tool error as before. On, and when the client declared form-mode elicitation, a permission or
  ask prompt raised by that client's own call is put to it: a permission offers allow once or deny
  only, never a remembered grant; an ask becomes a form (choice, multiple choice, free text); a masked
  ask is never sent; deny, decline, cancel, a client error or an answer naming nothing offered keeps
  today's outcome. stdio asks during the call. The HTTP hosts keep no session state, so they ask only
  a client on the 2026-07-28 revision, through input-required rounds whose `requestState` is a
  single-use random token naming one parked call; a 2025-era HTTP client keeps the tool error.
  A call listens for prompts only while its own work drives the session, so a submission waiting
  in the queue never holds another caller's prompt that it cannot answer.
  Breaking for hand-written sessions: `IMcpTransportSession` now also requires `ISessionEvents`
  (`on`/`off`), `ISessionPromptResolution` (`resolvePermission`/`resolveAsk`) and
  `ISessionDriverAttribution` (`getActiveDriverId`), which `InteractiveSession` and the published
  test double already implement.

  `@robota-sdk/agent-interface-session` / `@robota-sdk/agent-session` / `@robota-sdk/agent-framework`:
  `ISessionRuntimeTools.invokeRuntimeTool` (and `Session.invokeRuntimeTool`) accept
  `options.permissionInteraction` and `options.driverId`. A direct call still denies a decision that
  would need a person, and finds no one to ask a question, unless its caller passes
  `permissionInteraction: 'interactive'`; then it asks the session's permission handler and its
  tools get the session's ask port. `InteractiveSession` makes `driverId` the active driver while
  the direct call runs, so a prompt the call raises carries it as `requesterDriverId`. With
  `askClient` on, an MCP call runs under its own `mcp:<n>` driver id; a submission made that way is
  attributed to it rather than to the owner.

  `@robota-sdk/agent-transport`: exports `permissionSummaryArgument`, the argument a person recognises
  a tool call by (`filePath` for the built-in file tools), for every transport that puts a permission
  request to a person in its own wire form.

  `@robota-sdk/agent-cli`: `mcp serve --ask-client` turns this on for whichever carrier the run serves.
- baa6863: **ARCH-025: `SubagentManager.wait()` carries `usage`, and `IScheduleEditPatch` becomes nameable.**

  Two declared contract fields were unreachable by the projections meant to carry them.

  `wait()` returned `{ jobId, output, metadata }` and dropped `usage`, though `ISubagentJobResult.usage` is
  declared (ANALYTICS-001) and populated end to end. The field was born dropped: the commit that added
  `usage` to `toBackgroundResult` never touched `wait()` two hundred lines above. It now uses the same
  conditional spread, so the two directions of the hop read identically.

  This is a **contract repair, not a user-visible one** — worth stating because an earlier draft of this work
  claimed otherwise. `/cost` is fed by the `background_task_completed` event path and already worked;
  `wait()` feeds `IOrchestrationStepResult.usage`, which nothing currently reads. Forward-provisioned
  surfaces carry the same quality bar, which is why it is fixed rather than deferred.

  `IScheduleEditPatch` is the parameter type of the public `IBackgroundTaskManager.editScheduledTask` and
  `IBackgroundTaskHandle.editSchedule`, but it was on neither barrel, so a consumer of those methods could
  not name its own parameter type. It is now exported (**new export → minor**), and both structural
  re-declarations in `agent-framework` are gone — `IAgentJobHostContext.editSchedule`, the interface every
  command module programs against, and the class method implementing it.

  ```ts
  // before — the caller could not name the type it had to pass
  editSchedule(
    taskId: string,
    patch: { cronExpression?: string; agentInstruction?: string; command?: string },
  ): Promise<void>;

  // after
  import type { IScheduleEditPatch } from '@robota-sdk/agent-executor';
  editSchedule(taskId: string, patch: IScheduleEditPatch): Promise<void>;
  ```

  Not a surface change for `agent-framework`: TypeScript is structural, so every existing implementer and
  caller satisfies the named type unchanged.

  **Deliberately not in this change.** `providerProfile` is a dead contract field whose disposition belongs
  with the seam, and the seam itself — one field family declared three times and carried by hand-written
  literals nothing checks for totality — is filed as **ARCH-031** (issue #1747) after a `FOUNDATIONAL`
  finding-depth verdict. ARCH-031's derivation will subsume the `wait()` repair rather than undo it.
- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- bed26ea: Fix: an in-flight autonomous `goal` is no longer lost on session resume. `fromSessionRecord` was a hand-enumerated field whitelist that omitted `goal` (while the write path persisted it), so the goal silently vanished on load. The read path is now a structural mirror of the write path (`{ ...session }`), so every persisted field — including `goal` — round-trips, and a future field cannot be dropped by omission (ARL-08 / DATA-006). `ISessionRecord` gains an opaque `goal?: unknown` for contract honesty.
- 7d9cc66: Load declared JSON and inline bundle MCP configurations with selected-source containment, ordered whole-server replacement and file provenance. Route packaged servers through normal CLI/app MCP startup with namespaced identities, existing trust/approval/authority gates, disable overlays and value-free compatibility diagnostics.
- bad976f: Persist turn and tool intent before effects, restore interrupted calls with unknown outcomes, reap owned foreground shell groups after owner death, and prune proven dead peer announcements.
- 7d9cc66: Load external name-only plugin manifests without inventing optional metadata. Select the recorded
  installed source instead of the lexically last cached directory, refusing invalid, missing or
  ambiguous revisions. Check the installed identity as well as the manifest name for disablement.
- 7d9cc66: Add user-only project memory topic correction and forgetting, prevent automatic restoration after restart, refresh retained startup context, and reconcile semantic recall with current durable source content.
- 7d9cc66: Allow consumer eval metrics to require a perfect outcome independently of aggregate scores, and reject interrupted runs as successful evaluations.
- df02568: Local OpenAI-compatible servers can be set up without saving a placeholder API key. Explicit credentials and environment references remain effective for authenticated servers and connection tests. Optional credentials are managed through the user-only provider edit command.
- 7d9cc66: Add explicit MCP Skills selection, bounded supervisor access and persistent host content consent.
  Users can inspect verified instructions, approve the exact content fingerprint and withdraw consent;
  models can discover metadata only. Consent stays separate from server admission and model-turn activation.
- 7d9cc66: Route discovered MCP Skills through the shared skill command runtime with lazy verified content, source-bound invocation names, current user consent and execution-owned activation cleanup. Keep remote shell expressions inert and defer queued user skill reads until their own turn executes.
- 07b627f: A local peer can now be answered, and what its turn may do depends on where it runs.

  - `agent-core`: the permission evaluator takes a peer turn's authority as one more input
    (`IPermissionEvaluationContext.peerTurn`), decided after the deny list and ceiling and before
    bypass and allow rules. A peer on another host uses no tool. A peer on the same host may use an
    inspect-class tool that declares `workspacePaths`, only when every named location resolves inside
    the workspace and is not a credential (`isSecretPath`); write and execute tools are refused unless
    enabled, and then every use asks. A tool declaring `repliesToPeer` exists only in a peer turn and
    asks once the turn used another tool. New: `isToolAvailableInPeerTurn`, `TPeerReach`,
    `IPeerTurnAuthority`. `IRunOptions.withholdHostedTools` leaves a provider's hosted tools out of a
    run's requests (`nativeWebTools` with `false` withholds a hosted tool for one call).
  - `agent-tools`: `Read` and `Glob` declare the arguments that say where they look. `Grep` does not:
    it reads files it was never named, so a peer turn does not get it.
  - `agent-session`: `ISessionRunOptions.peerReach` makes a run a peer turn for the permission policy;
    every ask in it needs a fresh approval, and its requests carry no provider-hosted tool. `ISessionOptions.allowPeerChanges` enables write and execute
    tools for same-host peer turns.
  - `agent-interface-session`: `ISubmitOptions.peer` (`IPeerTurnContext`) carries a peer turn's reach,
    the message it answers and the session a reply goes to.
  - `agent-interface-session-mobility`: `IPeerMessage.inReplyTo` threads a conversation;
    `peerReachOf(admission)` maps admission to a reach.
  - `agent-framework`: a peer turn is offered what its origin allows, and a new `peer_reply` tool
    answers the peer that sent the message, threaded to it. The setting `peers.allowChanges` enables
    write and execute tools for same-host peer turns.
  - `agent-ui-terminal`: a permission prompt in a peer turn names the requesting peer.
  - `agent-cli`: incoming peer turns carry their reach and reply route; a conversation is limited in
    depth and in how often this session answers it, and a reply over a limit is not sent and the
    operator is told.
  - `agent-provider-anthropic`, `agent-provider-openai-compatible` (Qwen): a request whose
    `nativeWebTools` sets a hosted tool to `false` is sent without it.
- d0de5b2: A peer session's message now reaches the model as a peer's, and a peer turn runs on the external
  baseline.

  - `agent-core` marks every user message whose driver id starts with `peer:` as
    `<peer_message from="…">…</peer_message>` in the outgoing request — both the round and the forced
    summary — while the stored history keeps the text as sent. Wrapper-shaped text in user and tool
    messages is escaped, and an id that is not a plain identifier is printed as `peer:unverified`.
    New exports: `peerDriverOf`, `printablePeerDriver`.
  - `agent-session`'s conversation transcript (compaction, advisor) labels a peer message with the same
    printable id, so no rendering echoes a sender-chosen id that is not a plain identifier.
  - `agent-framework` runs a `peer` turn like an `external` one — no tools (`toolChoice: 'none'`), no
    `@path` expansion, no context references — and adds a per-turn system statement that the message
    came from another session and carries no authority. A `peer` turn must carry a `peer:` driver id.
- dfb9b15: Release the integrated provider credential isolation and consumer runtime and interaction composition updates.
- 7d9cc66: Restore actual interactive tool observations, identities and outcomes from persisted event history.
  Show denied calls as failed in live and restored GUI conversation views.
- 7d9cc66: Retain registered tool source attribution in observations and preserve ordered outcome receipts independently of conversation summaries.
- dd444c1: Bind interactive prompt, fork-skill, and foreground-command execution cleanup to an opaque
  controller-owned claim so stale cleanup cannot release another active operation or drain its queued
  input.
- 7911a7d: Preserve pending execution discovery and input admission in atomic Session conversation snapshots.
  Strict synchronous checkpoints now gate waiting, settlement and abandonment acknowledgment; failed saves
  require checkpoint repair without repeating execution. Restore before framework queue and autonomous
  input admission, and refuse unresolved conversation copies. Read v1/v2 session envelopes and write v2;
  older readers preserve v2 as unsupported, so coordinate reader versions when rolling back.
- 833afe1: Remove the remaining polynomial-ReDoS backtracking (SEC-003, CodeQL `js/polynomial-redos`) and stop the DTLS fingerprint binding to SDP free text.

  **`extractDtlsFingerprint` (agent-remote-pairing) — remote-reachable, pre-authentication.** Unlike the rest of this class, the SDP it parses arrives over the signaling relay, which the pairing design treats as untrusted, and it is parsed _before_ the channel-binding confirmation — on the browser peer, before `setRemoteDescription` too. Unanchored, `a=fingerprint:\S+\s+…` restarted from every offset in a non-space run: 5.0 s on a 400 KB SDP. It is now anchored to the start of an SDP line (`/^…/m`), which is linear and also stops the extractor from returning a value smuggled into another line's free text (`s=`, `i=`, an unrelated attribute) — text no DTLS stack reads, and which a relay controls. **Behaviour change:** a mid-line `a=fingerprint:` is no longer recognised. Every SDP a WebRTC stack emits puts the attribute at the start of its own line, so no real SDP is affected. A session-level line can still shadow a media-level one; that residual is recorded in the SEC-003 backlog.

  **Trailing-run trims (agent-framework, agent-cli, agent-tools).** `replace(/-+$/, '')`-shaped regexes have no start anchor, so the engine retried the run from every offset inside it and each retry rescanned to the end — 3.0 s at 100 K characters, ~50 s at 400 K. The memory topic sanitiser, the provider profile-name sanitiser, the model-command tool-name projection, the npm registry URL builder, the git-worktree path-segment sanitiser and the sandbox-root normaliser now use linear index scans (`trimEdgeChars` / `trimTrailingChars` in agent-framework, local helpers elsewhere), proven equivalent to the regexes they replace over every string of the relevant alphabet up to 12 characters.

  **Whitespace-ambiguity parsers (agent-framework).** The skill and agent-definition frontmatter list splitters used `/\s*,\s*/`, whose whitespace run overlapped nothing after it on a failed comma — 12.6 s on a 200 K run. They now split on `','`; the padding was already removed by the `.trim()` that follows, so the parsed lists are unchanged. The `.git` `gitdir:` pointer and the task-file open-item matcher used `\s*(.+)$` / `\s+(.+)$`, where `\s` and `.` both match a space; the capture is now pinned to start non-space, which accepts exactly the same inputs (verified exhaustively) and removes 14.5 s and 15.4 s worst cases.

  **`WebFetch` HTML-to-text (agent-tools) — carried no CodeQL alert.** Found by sweeping for the same shapes rather than the flagged lines, and the only quadratic here whose input is a live response body from an arbitrary URL. `<[^>]+>`, `<script[\s\S]*?</script>` and `<style…>` each restarted from every opener that had no terminator: 12.6 s on 200 KB of `<`, and the 5 MB the fetch allows would have taken hours. All three are now single-pass scans, verified character-for-character identical to the regexes over ~800 K generated inputs.

  Apart from the `extractDtlsFingerprint` anchoring noted above, no behaviour changes: every fix accepts the same inputs and produces the same values, and each ships an equivalence test pinning that.
- 7863b16: Create settings files owner-only (SEC-003, CodeQL `js/insecure-temporary-file`).

  `writeSettings` persists `provider.apiKey` verbatim when a profile is configured without
  `--api-key-env` — the CLI even warns that the key is "stored as plain text in settings" — but the
  file was created with the process umask (measured `0644`/`0664`), leaving that credential readable
  by every user on the host. It is now created `0600`.

  This is a permissions change only — file locations, names, formats, and APIs are unchanged. `mode`
  applies at creation, so a settings file that already exists keeps whatever mode it has; only newly
  created settings files are affected.
- 7d9cc66: Expose verified skill supporting resources only within their owning turn or fork, using the current host consent and manifest.
- 62663ae: Harden local file writes, permission denials, monitor access, and one-time external event admission.
- 7d9cc66: Retain mixed tool observations alongside structured results through live session events and history
  display. The shared app renderer previews inline raster images and keeps resource URIs inert, with
  explicit diagnostics for unsupported media instead of silently dropping it.
- 7d9cc66: Observe scheduler queue intervals separately from pre-dispatch admission, permission and tool work.
  Preserve valid duration totals when live trace detail is bounded, reporting invalid evidence explicitly
  through content-free console and OTLP traces without altering dispatch, recovery or settlement.
- 9814afc: Type-SSOT convergence (TYPE-003; re-audit CONTRACT-002/003/011/012 + RUNTIME-47 + STRUCT-04). Behavior is unchanged — this is a type-level refactor. `ITokenUsage` (agent-core) is confirmed as the usage-triple SSOT: `ISessionUsageTotals` and `IBackgroundTaskUsage` become aliases, and every inline `{ promptTokens; completionTokens; totalTokens }` copy (service/orchestration/executor/remote-client shapes) now references the SSOT (structurally identical → patch). The subagent-job contracts derive from the background-task SSOT — `TSubagentJobStatus = Exclude<TBackgroundTaskStatus, 'paused'>`, mode alias, and a `Pick`-projection `ISubagentJobState` — with a compile-enforced parity test so a drifting hand copy can no longer exist. `@robota-sdk/agent-session` is minor because the public `ISessionRecord` type is now the typed `IInteractiveSessionRecord` alias (previously a relaxed `unknown[]` mirror): runtime behavior of `SessionStore` is identical, but downstream code that assigned loose payloads to the record's fields may need explicit casts at its own trust boundary (the framework store facade's `as unknown as` cast bridge is deleted). agent-session's duplicate `@robota-sdk/agent-core` deps/devDeps declaration is also removed (STRUCT-04).
- 02053ec: Leave unregistered DeepSeek model costs unknown instead of applying unrelated legacy model prices.
- Updated dependencies [9c19c50]
- Updated dependencies [7b6234c]
- Updated dependencies [5307f8a]
- Updated dependencies [b462ee7]
- Updated dependencies [37b4bd7]
- Updated dependencies [4eea54b]
- Updated dependencies [30e5e50]
- Updated dependencies [bb4696a]
- Updated dependencies [2345c0b]
- Updated dependencies [118fe0e]
- Updated dependencies [240777e]
- Updated dependencies [718bdf5]
- Updated dependencies [50d2c9f]
- Updated dependencies [3c81769]
- Updated dependencies [724fabb]
- Updated dependencies [bfe8ed5]
- Updated dependencies [1698be4]
- Updated dependencies [a5961c9]
- Updated dependencies [9368d00]
- Updated dependencies [d4189b9]
- Updated dependencies [9edae52]
- Updated dependencies [4078a72]
- Updated dependencies [4c73a0b]
- Updated dependencies [af2f2ad]
- Updated dependencies [267af5f]
- Updated dependencies [196a900]
- Updated dependencies [f336838]
- Updated dependencies [34e50f0]
- Updated dependencies [722e88a]
- Updated dependencies [a5cc36e]
- Updated dependencies [d23c848]
- Updated dependencies [3038eb7]
- Updated dependencies [02b7452]
- Updated dependencies [4dd45cc]
- Updated dependencies [e689c8e]
- Updated dependencies [ec5e477]
- Updated dependencies [b2e0afe]
- Updated dependencies [007fd90]
- Updated dependencies [c7f9203]
- Updated dependencies [004fe7f]
- Updated dependencies [18b52cc]
- Updated dependencies [9843fe6]
- Updated dependencies [7b72344]
- Updated dependencies [6ae3f28]
- Updated dependencies [be0e53c]
- Updated dependencies [57f57f5]
- Updated dependencies [ba822c1]
- Updated dependencies [9721162]
- Updated dependencies [6e6b06b]
- Updated dependencies [8bd5fac]
- Updated dependencies [57280bf]
- Updated dependencies [5033dd9]
- Updated dependencies [18c0d5c]
- Updated dependencies [dbd888d]
- Updated dependencies [1887e54]
- Updated dependencies [0368058]
- Updated dependencies [c7f213c]
- Updated dependencies [190f78f]
- Updated dependencies [9f46375]
- Updated dependencies [9f46375]
- Updated dependencies [41cca13]
- Updated dependencies [193a0bc]
- Updated dependencies [ada3841]
- Updated dependencies [5093a30]
- Updated dependencies [94b2c87]
- Updated dependencies [10597b2]
- Updated dependencies [3ab2eca]
- Updated dependencies [e8d70ac]
- Updated dependencies [2c612ba]
- Updated dependencies [66af868]
- Updated dependencies [d994f60]
- Updated dependencies [7116367]
- Updated dependencies [8fdd44c]
- Updated dependencies [e706b43]
- Updated dependencies [fef3a50]
- Updated dependencies [60f3965]
- Updated dependencies [115e104]
- Updated dependencies [e5a4254]
- Updated dependencies [04719a9]
- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [6f41c53]
- Updated dependencies [807d161]
- Updated dependencies [fec722f]
- Updated dependencies [e82215f]
- Updated dependencies [52b7346]
- Updated dependencies [9db63ee]
- Updated dependencies [b078afa]
- Updated dependencies [b078afa]
- Updated dependencies [2ebff01]
- Updated dependencies [2ebff01]
- Updated dependencies [9db63ee]
- Updated dependencies [2ebff01]
- Updated dependencies [baa6863]
- Updated dependencies [2d3b2c0]
- Updated dependencies [4772067]
- Updated dependencies [7b85767]
- Updated dependencies [0f98419]
- Updated dependencies [64ba748]
- Updated dependencies [9fbab1b]
- Updated dependencies [d312755]
- Updated dependencies [a009f5b]
- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
- Updated dependencies [61db70f]
- Updated dependencies [43df9c0]
- Updated dependencies [db80aba]
- Updated dependencies [1e3f91a]
- Updated dependencies [4f3c075]
- Updated dependencies [475e085]
- Updated dependencies [6085cad]
- Updated dependencies [e477440]
- Updated dependencies [9dcb5da]
- Updated dependencies [a95ca85]
- Updated dependencies [b6d14ce]
- Updated dependencies [0382a51]
- Updated dependencies [93d061d]
- Updated dependencies [39554a1]
- Updated dependencies [d28430a]
- Updated dependencies [bed26ea]
- Updated dependencies [7d9cc66]
- Updated dependencies [1e40b5b]
- Updated dependencies [7669851]
- Updated dependencies [c6c56a6]
- Updated dependencies [bad976f]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [df02568]
- Updated dependencies [7d9cc66]
- Updated dependencies [4b76cfa]
- Updated dependencies [90e7a10]
- Updated dependencies [fcb0da3]
- Updated dependencies [07b627f]
- Updated dependencies [d0de5b2]
- Updated dependencies [9c6a8db]
- Updated dependencies [9c6a8db]
- Updated dependencies [dfb9b15]
- Updated dependencies [9c6a8db]
- Updated dependencies [9665c6e]
- Updated dependencies [44393be]
- Updated dependencies [c7fa299]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [c59acd3]
- Updated dependencies [5134b3b]
- Updated dependencies [7911a7d]
- Updated dependencies [ebd40a0]
- Updated dependencies [833afe1]
- Updated dependencies [d6b9404]
- Updated dependencies [5783499]
- Updated dependencies [7d9cc66]
- Updated dependencies [62663ae]
- Updated dependencies [9c6a8db]
- Updated dependencies [23a30cd]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [5c5ff23]
- Updated dependencies [9814afc]
- Updated dependencies [7d9cc66]
- Updated dependencies [02053ec]
- Updated dependencies [242a644]
- Updated dependencies [9c6a8db]
  - @robota-sdk/agent-interface-execution@3.0.0
  - @robota-sdk/agent-interface-command@3.0.0
  - @robota-sdk/agent-executor@3.0.0
  - @robota-sdk/agent-core@3.0.0
  - @robota-sdk/agent-session@3.0.0
  - @robota-sdk/agent-interface-session@3.0.0
  - @robota-sdk/agent-interface-transport@3.0.0
  - @robota-sdk/agent-tools@3.0.0
  - @robota-sdk/agent-interface-session-mobility@3.0.0
  - @robota-sdk/agent-interface-analytics@3.0.0
  - @robota-sdk/agent-tool-defaults@3.0.0
  - @robota-sdk/agent-file-authority@3.0.0
  - @robota-sdk/agent-roundtable@3.0.0

## 3.0.0-beta.106
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.106
  - @robota-sdk/agent-executor@3.0.0-beta.106
  - @robota-sdk/agent-file-authority@3.0.0-beta.106
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.106
  - @robota-sdk/agent-interface-command@3.0.0-beta.106
  - @robota-sdk/agent-interface-execution@3.0.0-beta.106
  - @robota-sdk/agent-interface-session@3.0.0-beta.106
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.106
  - @robota-sdk/agent-interface-transport@3.0.0-beta.106
  - @robota-sdk/agent-roundtable@3.0.0-beta.106
  - @robota-sdk/agent-session@3.0.0-beta.106
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.106
  - @robota-sdk/agent-tools@3.0.0-beta.106

## 3.0.0-beta.105
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.105
  - @robota-sdk/agent-executor@3.0.0-beta.105
  - @robota-sdk/agent-file-authority@3.0.0-beta.105
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.105
  - @robota-sdk/agent-interface-command@3.0.0-beta.105
  - @robota-sdk/agent-interface-execution@3.0.0-beta.105
  - @robota-sdk/agent-interface-session@3.0.0-beta.105
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.105
  - @robota-sdk/agent-interface-transport@3.0.0-beta.105
  - @robota-sdk/agent-roundtable@3.0.0-beta.105
  - @robota-sdk/agent-session@3.0.0-beta.105
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.105
  - @robota-sdk/agent-tools@3.0.0-beta.105

## 3.0.0-beta.104
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.104
  - @robota-sdk/agent-executor@3.0.0-beta.104
  - @robota-sdk/agent-file-authority@3.0.0-beta.104
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.104
  - @robota-sdk/agent-interface-command@3.0.0-beta.104
  - @robota-sdk/agent-interface-execution@3.0.0-beta.104
  - @robota-sdk/agent-interface-session@3.0.0-beta.104
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.104
  - @robota-sdk/agent-interface-transport@3.0.0-beta.104
  - @robota-sdk/agent-roundtable@3.0.0-beta.104
  - @robota-sdk/agent-session@3.0.0-beta.104
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.104
  - @robota-sdk/agent-tools@3.0.0-beta.104

## 3.0.0-beta.103
### Patch Changes

- Updated dependencies [6f41c53]
  - @robota-sdk/agent-core@3.0.0-beta.103
  - @robota-sdk/agent-executor@3.0.0-beta.103
  - @robota-sdk/agent-interface-command@3.0.0-beta.103
  - @robota-sdk/agent-interface-execution@3.0.0-beta.103
  - @robota-sdk/agent-interface-session@3.0.0-beta.103
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.103
  - @robota-sdk/agent-interface-transport@3.0.0-beta.103
  - @robota-sdk/agent-session@3.0.0-beta.103
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.103
  - @robota-sdk/agent-tools@3.0.0-beta.103
  - @robota-sdk/agent-file-authority@3.0.0-beta.103
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.103
  - @robota-sdk/agent-roundtable@3.0.0-beta.103

## 3.0.0-beta.102
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.102
  - @robota-sdk/agent-executor@3.0.0-beta.102
  - @robota-sdk/agent-file-authority@3.0.0-beta.102
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.102
  - @robota-sdk/agent-interface-command@3.0.0-beta.102
  - @robota-sdk/agent-interface-execution@3.0.0-beta.102
  - @robota-sdk/agent-interface-session@3.0.0-beta.102
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.102
  - @robota-sdk/agent-interface-transport@3.0.0-beta.102
  - @robota-sdk/agent-roundtable@3.0.0-beta.102
  - @robota-sdk/agent-session@3.0.0-beta.102
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.102
  - @robota-sdk/agent-tools@3.0.0-beta.102

## 3.0.0-beta.101
### Patch Changes

- 62663ae: Harden local file writes, permission denials, monitor access, and one-time external event admission.
- Updated dependencies [5783499]
- Updated dependencies [62663ae]
  - @robota-sdk/agent-file-authority@3.0.0-beta.101
  - @robota-sdk/agent-tools@3.0.0-beta.101
  - @robota-sdk/agent-core@3.0.0-beta.101
  - @robota-sdk/agent-session@3.0.0-beta.101
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.101
  - @robota-sdk/agent-executor@3.0.0-beta.101
  - @robota-sdk/agent-interface-command@3.0.0-beta.101
  - @robota-sdk/agent-interface-execution@3.0.0-beta.101
  - @robota-sdk/agent-interface-session@3.0.0-beta.101
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.101
  - @robota-sdk/agent-interface-transport@3.0.0-beta.101
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.101
  - @robota-sdk/agent-roundtable@3.0.0-beta.101

## 3.0.0-beta.100
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.100
  - @robota-sdk/agent-executor@3.0.0-beta.100
  - @robota-sdk/agent-file-authority@3.0.0-beta.100
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.100
  - @robota-sdk/agent-interface-command@3.0.0-beta.100
  - @robota-sdk/agent-interface-execution@3.0.0-beta.100
  - @robota-sdk/agent-interface-session@3.0.0-beta.100
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.100
  - @robota-sdk/agent-interface-transport@3.0.0-beta.100
  - @robota-sdk/agent-roundtable@3.0.0-beta.100
  - @robota-sdk/agent-session@3.0.0-beta.100
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.100
  - @robota-sdk/agent-tools@3.0.0-beta.100

## 3.0.0-beta.99
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.99
  - @robota-sdk/agent-executor@3.0.0-beta.99
  - @robota-sdk/agent-file-authority@3.0.0-beta.99
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.99
  - @robota-sdk/agent-interface-command@3.0.0-beta.99
  - @robota-sdk/agent-interface-execution@3.0.0-beta.99
  - @robota-sdk/agent-interface-session@3.0.0-beta.99
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.99
  - @robota-sdk/agent-interface-transport@3.0.0-beta.99
  - @robota-sdk/agent-roundtable@3.0.0-beta.99
  - @robota-sdk/agent-session@3.0.0-beta.99
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.99
  - @robota-sdk/agent-tools@3.0.0-beta.99

## 3.0.0-beta.98
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.98
  - @robota-sdk/agent-executor@3.0.0-beta.98
  - @robota-sdk/agent-file-authority@3.0.0-beta.98
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.98
  - @robota-sdk/agent-interface-command@3.0.0-beta.98
  - @robota-sdk/agent-interface-execution@3.0.0-beta.98
  - @robota-sdk/agent-interface-session@3.0.0-beta.98
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.98
  - @robota-sdk/agent-interface-transport@3.0.0-beta.98
  - @robota-sdk/agent-roundtable@3.0.0-beta.98
  - @robota-sdk/agent-session@3.0.0-beta.98
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.98
  - @robota-sdk/agent-tools@3.0.0-beta.98

## 3.0.0-beta.97
### Patch Changes

- 7911a7d: Preserve pending execution discovery and input admission in atomic Session conversation snapshots.
  Strict synchronous checkpoints now gate waiting, settlement and abandonment acknowledgment; failed saves
  require checkpoint repair without repeating execution. Restore before framework queue and autonomous
  input admission, and refuse unresolved conversation copies. Read v1/v2 session envelopes and write v2;
  older readers preserve v2 as unsupported, so coordinate reader versions when rolling back.
- Updated dependencies [e5a4254]
- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
- Updated dependencies [43df9c0]
- Updated dependencies [c59acd3]
- Updated dependencies [7911a7d]
- Updated dependencies [23a30cd]
  - @robota-sdk/agent-tools@3.0.0-beta.97
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.97
  - @robota-sdk/agent-core@3.0.0-beta.97
  - @robota-sdk/agent-session@3.0.0-beta.97
  - @robota-sdk/agent-roundtable@3.0.0-beta.97
  - @robota-sdk/agent-interface-session@3.0.0-beta.97
  - @robota-sdk/agent-executor@3.0.0-beta.97
  - @robota-sdk/agent-interface-command@3.0.0-beta.97
  - @robota-sdk/agent-interface-execution@3.0.0-beta.97
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.97
  - @robota-sdk/agent-interface-transport@3.0.0-beta.97
  - @robota-sdk/agent-file-authority@3.0.0-beta.97
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.97

## 3.0.0-beta.96
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.96
  - @robota-sdk/agent-executor@3.0.0-beta.96
  - @robota-sdk/agent-file-authority@3.0.0-beta.96
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.96
  - @robota-sdk/agent-interface-command@3.0.0-beta.96
  - @robota-sdk/agent-interface-execution@3.0.0-beta.96
  - @robota-sdk/agent-interface-session@3.0.0-beta.96
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.96
  - @robota-sdk/agent-interface-transport@3.0.0-beta.96
  - @robota-sdk/agent-roundtable@3.0.0-beta.96
  - @robota-sdk/agent-session@3.0.0-beta.96
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.96
  - @robota-sdk/agent-tools@3.0.0-beta.96

## 3.0.0-beta.95
### Minor Changes

- 115e104: **A command's caller can cancel what a skill command starts, including while the skill is prepared.**

  `ISessionCommands.executeCommand` takes an optional trailing `{ signal }`. For a skill command it
  reaches the turn the skill submits or the fork it runs, and the work before them: a cancel stops the
  skill's activation before or after its shell expressions (once they start, all of them run to the
  end), refuses a turn not yet started and interrupts one that is, and stops a fork. A command cancelled this way
  rejects with the signal's reason whichever step the cancel reached, and a cancelled fork is not
  recorded as an error. Before, a cancel that landed before the skill submitted its turn found nothing
  for `abort()` to stop, and the turn then ran; a fork skill run as a command ignored the cancel. A
  command that starts neither a turn nor a fork ignores the signal; every existing call keeps its shape.

  A fork skill now receives the signal of whatever runs it, so a fork the model starts inside a turn
  stops when that turn is aborted instead of running on.

  `robota acp` hands each `/command` prompt's signal to the command, so `session/cancel` stops a skill
  command's turn or fork even when it lands before the turn has started.
- 04719a9: **A permission request names the tool call it is about.**

  `IPermissionRequestEvent` gains an optional `executionId`: the same id the call's `tool_start` and
  `tool_end` carry, so a surface can hold one row from the request to the call's end. The session's
  permission path carries the call's id from the tool wrapper to the prompt (`IPermissionAskContext.executionId`)
  and the framework's prompt registry stamps it on the event, so it reaches every client that receives
  the event, the WebSocket and HTTP `permission_request` frames included. It is present whenever the
  session reports that call (its own, or an in-process background agent's) and absent for a
  child-process agent's forwarded request.

  The ACP agent transport keys its permission rows by that id: the request's `toolCallId` is the
  call's execution id, its start and end address the same row, a denial the session decides on its
  own while the editor's dialog is open closes that one row, and two same-named calls each follow
  their own row whatever order the editor answers in. A request that names no call gets a row that
  closes with the answer, and is closed at the end of the turn if no answer came. The name-ordered
  matching is gone.
- 04a6de4: **Reasoning text a provider streams now reaches the editor as an ACP `agent_thought_chunk`, through a new `thinking_delta` session event.**

  `IChatOptions.onThinkingDelta`, `IRunOptions.onThinkingDelta` and `IResumeExecutionOptions.onThinkingDelta`
  (typed `TThinkingDeltaCallback`) carry reasoning text from a provider through the run, and the session
  options (`ISessionOptions.onThinkingDelta`, `ICreateSessionOptions.onThinkingDelta`) hand it to the
  session's owner. `InteractiveSession` emits it as `thinking_delta(delta)`, beside `text_delta`. The
  text is never part of the reply: it is not appended to the conversation, not streamed through
  `onTextDelta`, and the core adds no record of its own for it (no text-delta log entry, no
  `provider_stream_raw_delta`); a provider's own native payload capture and response metadata keep
  what the provider sent, as before. A reasoning delta counts as provider activity for the idle
  timeout whether or not anyone listens to it, so a model that is only thinking is not cut off. The
  existing `thinking(isThinking)` event is unchanged and remains the busy indicator. Where a provider
  sends no reasoning text, nothing is emitted and nothing new is switched on.

  `@robota-sdk/agent-interface-session` is a major change because a new session event name makes an
  exhaustive map over the event names stop compiling until it classifies the event.

  `@robota-sdk/agent-transport-acp` sends each non-empty `thinking_delta` to the editor as an
  `agent_thought_chunk`, in order with the message chunks, so `robota acp` shows the model's reasoning
  in the editor. A turn that streamed only thoughts still shows its result text, because only reply
  text marks a turn as streamed. The WebSocket wire, the HTTP stream, headless stream-json, `query()`
  and the terminal UI do not carry the new event in this change (`@robota-sdk/agent-transport` and
  `@robota-sdk/agent-ui-terminal` classify it as non-surface). A forked skill and an in-process subagent
  pass their reply text up but not their reasoning.

  Two providers already receive reasoning text and now report it. `@robota-sdk/agent-provider-openai`
  passes `response.reasoning_summary_text.delta` events of a streamed Responses call to
  `onThinkingDelta`; the API sends them only when the provider profile asks for a reasoning summary, and
  no request option changed; a summary streamed in several parts, and the summary of a later reasoning
  item, each start on a new paragraph (`\n\n`) so the parts do not run together.
  `@robota-sdk/agent-provider-openai-compatible` reports the text of Gemma's thought channel, which the
  provider already removed from the reply, as it streams across chunk boundaries, with each later
  channel of one reply on a new paragraph; the reply text is unchanged. No other provider reports
  reasoning, and Anthropic thinking is not enabled. A model fallback chain still moves to the next model when only reasoning had streamed.

  The scripted test provider (`@robota-sdk/agent-core/testing`) accepts an optional `thinking` string on
  a turn and delivers it through `onThinkingDelta` before the turn's text; the scripted session harness
  collects `thinking_delta` and now keeps a scripted tool-call turn's `usage`, which it used to drop.
- 0ba247b: A tool result can now carry a view its source declared (an MCP app), and a surface can invoke a
  runtime tool through the session's permission gate with a prompt. This is the contract and wiring
  layer: nothing produces a view yet, and the GUI does not yet host one.

  - `agent-core` — `IToolResult.view` carries an `IToolAppView` (source, `ui://` resource, mime type,
    HTML, structured content, callable tools, the call's input). `view` is now a typed key of
    `IToolResult`, so an extension that already used a `view` key with another type must rename it.
    The view is display data: it never enters model context or the size that decides a spill, and a
    result replaced by its reference keeps it.
  - `agent-interface-session` — `invokeRuntimeTool` takes `permissionInteraction` (`'interactive'` or
    the default `'deny'`), a `driverId` (a host that attributes prompts names it as the requester) and
    an `executionId` its events carry. A finished model call's `tool_end` names its view with
    `IToolState.appView` (`viewId`, source, resource), and the new
    `ISessionToolAppViews.readToolAppView(viewId)` reads the document. A permission handler may take
    `{ signal }`, and aborting it withdraws the prompt.
  - `agent-session` — a direct call asks a person only when its caller says so, and the handler is
    given the call's own signal; the tool end event carries the view, never in the logged result data.
  - `agent-framework` — the view of a model's call is kept under a `viewId` the session mints, in a
    bounded per-session store (16 views, 4 MiB each, 16 MiB in all, measured on the whole serialized
    view), and read on demand, so the document never rides `tool_end` to every surface, never enters
    the recorded history, and a repeated provider tool-call id cannot overwrite another turn's view.
    A malformed view is dropped. A direct call keeps and names no view, recognised by the id it was
    started with. A submission or agent wakeup that arrives while a direct call holds the session is
    queued behind it, as during a turn, instead of refused. A direct call acting for a driver
    attributes its permission prompt and tool events to that driver, and aborting its signal withdraws
    an open prompt from every surface.
  - `agent-transport` — a driving connection sends `call-app-tool` (answered by `app_tool_result`) and
    `read-app-view` (answered by `app_view`). A call names its view and reaches only the tools that
    view's source declared; a call or read that decodes but cannot be served answers `protocol_error`
    echoing the `requestId`, while an observer's attempt is refused like any non-read. A call still
    waiting on its prompt is cancelled when its connection goes away (for the resume bridge, when the
    bridge is disposed). `maxFrameBytes` bounds an app answer to what a carrier's channel carries;
    the WebRTC carrier uses a history page's worth. `IProtocolSession` now includes the runtime-tool
    and app-view roles.
  - `agent-ui-web` — the two new server messages are recorded as not rendered until the app-view host
    consumes them.

  An implementation of `IInteractiveSession` or `IProtocolSession` outside this repository must add
  `readToolAppView` (and, for `IProtocolSession`, `listRuntimeTools` and `invokeRuntimeTool`); the
  members are required so a host cannot silently lack them.

### Patch Changes

- 60f3965: **`robota mcp serve --ask-client` puts a caller's permission and ask prompts to the calling MCP client through elicitation instead of failing them.**

  `@robota-sdk/agent-transport-mcp`: `createMcpTransport`, `createMcpHttpHost`,
  `createMcpRemoteHttpHost` and `createAgentMcpServer` take `askClient`. Off by default, every prompt
  is a tool error as before. On, and when the client declared form-mode elicitation, a permission or
  ask prompt raised by that client's own call is put to it: a permission offers allow once or deny
  only, never a remembered grant; an ask becomes a form (choice, multiple choice, free text); a masked
  ask is never sent; deny, decline, cancel, a client error or an answer naming nothing offered keeps
  today's outcome. stdio asks during the call. The HTTP hosts keep no session state, so they ask only
  a client on the 2026-07-28 revision, through input-required rounds whose `requestState` is a
  single-use random token naming one parked call; a 2025-era HTTP client keeps the tool error.
  A call listens for prompts only while its own work drives the session, so a submission waiting
  in the queue never holds another caller's prompt that it cannot answer.
  Breaking for hand-written sessions: `IMcpTransportSession` now also requires `ISessionEvents`
  (`on`/`off`), `ISessionPromptResolution` (`resolvePermission`/`resolveAsk`) and
  `ISessionDriverAttribution` (`getActiveDriverId`), which `InteractiveSession` and the published
  test double already implement.

  `@robota-sdk/agent-interface-session` / `@robota-sdk/agent-session` / `@robota-sdk/agent-framework`:
  `ISessionRuntimeTools.invokeRuntimeTool` (and `Session.invokeRuntimeTool`) accept
  `options.permissionInteraction` and `options.driverId`. A direct call still denies a decision that
  would need a person, and finds no one to ask a question, unless its caller passes
  `permissionInteraction: 'interactive'`; then it asks the session's permission handler and its
  tools get the session's ask port. `InteractiveSession` makes `driverId` the active driver while
  the direct call runs, so a prompt the call raises carries it as `requesterDriverId`. With
  `askClient` on, an MCP call runs under its own `mcp:<n>` driver id; a submission made that way is
  attributed to it rather than to the owner.

  `@robota-sdk/agent-transport`: exports `permissionSummaryArgument`, the argument a person recognises
  a tool call by (`filePath` for the built-in file tools), for every transport that puts a permission
  request to a person in its own wire form.

  `@robota-sdk/agent-cli`: `mcp serve --ask-client` turns this on for whichever carrier the run serves.
- 02053ec: Leave unregistered DeepSeek model costs unknown instead of applying unrelated legacy model prices.
- Updated dependencies [60f3965]
- Updated dependencies [115e104]
- Updated dependencies [04719a9]
- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [02053ec]
  - @robota-sdk/agent-interface-session@3.0.0-beta.95
  - @robota-sdk/agent-session@3.0.0-beta.95
  - @robota-sdk/agent-core@3.0.0-beta.95
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.95
  - @robota-sdk/agent-executor@3.0.0-beta.95
  - @robota-sdk/agent-interface-command@3.0.0-beta.95
  - @robota-sdk/agent-interface-execution@3.0.0-beta.95
  - @robota-sdk/agent-interface-transport@3.0.0-beta.95
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.95
  - @robota-sdk/agent-tools@3.0.0-beta.95
  - @robota-sdk/agent-file-authority@3.0.0-beta.95
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.95
  - @robota-sdk/agent-roundtable@3.0.0-beta.95

## 3.0.0-beta.94
### Minor Changes

- e706b43: Live telemetry can name its spans with the OpenTelemetry GenAI semantic conventions. Set
  `PRODUCT_TELEMETRY_SEMCONV` to `gen_ai` to export `invoke_agent`, `chat {model}` (client) and
  `execute_tool {tool}` spans with `gen_ai.*` attributes, keeping Robota-only facts as `agent.*`; or to
  `gen_ai/dup` to emit both attribute sets while dashboards move. The default, `agent`, exports exactly
  the spans it did before. An unknown value, or the setting while neither traces nor metrics are exported,
  refuses startup. Console traces under a GenAI mode print the same projected spans.

  The live prompt trace now carries each tool body's name (the session's tool-body observation includes it
  and the framework's live projection passes a label-safe name through); it reaches spans only under a
  GenAI mode and is never written to session history.

### Patch Changes

- e079992: The Korean memory cues and sensitive-term words of the default automatic-memory policy now load from a locale data file (`src/memory/locales/ko.json`) instead of being written into the source. Matching behavior is unchanged.
- Updated dependencies [8fdd44c]
- Updated dependencies [e706b43]
- Updated dependencies [fef3a50]
  - @robota-sdk/agent-tools@3.0.0-beta.94
  - @robota-sdk/agent-session@3.0.0-beta.94
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.94
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.94
  - @robota-sdk/agent-interface-session@3.0.0-beta.94
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.94
  - @robota-sdk/agent-core@3.0.0-beta.94
  - @robota-sdk/agent-executor@3.0.0-beta.94
  - @robota-sdk/agent-file-authority@3.0.0-beta.94
  - @robota-sdk/agent-interface-command@3.0.0-beta.94
  - @robota-sdk/agent-interface-execution@3.0.0-beta.94
  - @robota-sdk/agent-interface-transport@3.0.0-beta.94
  - @robota-sdk/agent-roundtable@3.0.0-beta.94

## 3.0.0-beta.93
### Patch Changes

- Release the integrated provider credential isolation and consumer runtime and interaction composition updates.
- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.93
  - @robota-sdk/agent-executor@3.0.0-beta.93
  - @robota-sdk/agent-interface-execution@3.0.0-beta.93
  - @robota-sdk/agent-interface-command@3.0.0-beta.93
  - @robota-sdk/agent-interface-session@3.0.0-beta.93
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.93
  - @robota-sdk/agent-interface-transport@3.0.0-beta.93
  - @robota-sdk/agent-session@3.0.0-beta.93
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.93
  - @robota-sdk/agent-tools@3.0.0-beta.93
  - @robota-sdk/agent-file-authority@3.0.0-beta.93
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.93
  - @robota-sdk/agent-roundtable@3.0.0-beta.93

## 3.0.0-beta.92
### Patch Changes

- Local OpenAI-compatible servers can be set up without saving a placeholder API key. Explicit credentials and environment references remain effective for authenticated servers and connection tests. Optional credentials are managed through the user-only provider edit command.
- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.92
  - @robota-sdk/agent-executor@3.0.0-beta.92
  - @robota-sdk/agent-interface-command@3.0.0-beta.92
  - @robota-sdk/agent-interface-execution@3.0.0-beta.92
  - @robota-sdk/agent-interface-session@3.0.0-beta.92
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.92
  - @robota-sdk/agent-interface-transport@3.0.0-beta.92
  - @robota-sdk/agent-session@3.0.0-beta.92
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.92
  - @robota-sdk/agent-tools@3.0.0-beta.92
  - @robota-sdk/agent-file-authority@3.0.0-beta.92
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.92
  - @robota-sdk/agent-roundtable@3.0.0-beta.92

## 3.0.0-beta.91
### Patch Changes

- bad976f: Persist turn and tool intent before effects, restore interrupted calls with unknown outcomes, reap owned foreground shell groups after owner death, and prune proven dead peer announcements.
- Updated dependencies [bad976f]
  - @robota-sdk/agent-session@3.0.0-beta.91
  - @robota-sdk/agent-tools@3.0.0-beta.91
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.91
  - @robota-sdk/agent-core@3.0.0-beta.91
  - @robota-sdk/agent-executor@3.0.0-beta.91
  - @robota-sdk/agent-file-authority@3.0.0-beta.91
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.91
  - @robota-sdk/agent-interface-command@3.0.0-beta.91
  - @robota-sdk/agent-interface-execution@3.0.0-beta.91
  - @robota-sdk/agent-interface-session@3.0.0-beta.91
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.91
  - @robota-sdk/agent-interface-transport@3.0.0-beta.91
  - @robota-sdk/agent-roundtable@3.0.0-beta.91

## 3.0.0-beta.90
### Minor Changes

- 7116367: Credentials the runtime holds for itself no longer reach the commands it runs.

  - `agent-cli` — once a workspace's settings are admitted, every variable a provider profile or
    definition names as its credential (`$ENV:` references, and defaults such as `OPENAI_API_KEY`)
    leaves the process environment, so tools, hooks, background shells, a skill's `!` commands and
    the environment an MCP header helper inherits no longer carry it, a hosted worker's broker token
    included (a variable an MCP definition references explicitly still resolves); the provider keeps
    authenticating from the startup snapshot. A user or managed settings layer can let
    commands see one with `"commandEnvAllow": ["NAME"]`; project settings cannot. With the OS sandbox
    on, confined commands can no longer read `settings.json`, `credentials/`, `mcp-credentials/` or
    `remote-host-identity.json` under the user state directory. **Behavior change:** a command that
    relied on inheriting a provider key now needs the opt-in, and a host embedding `startCli` finds
    those variables gone from its own `process.env` afterwards — a later in-process call must pass them
    in its `environment`.
  - `agent-framework` — the settings schema gains `commandEnvAllow`; `checkSettingsDocument` and
    `buildProviderProfilesSnapshot` take an optional environment map to resolve `$ENV:` references
    against instead of the live process environment.
  - `agent-command` — provider startup checks credentials against the host's environment snapshot.
  - `agent-tools` — `OsSandboxClient` takes `hiddenPaths`, always hidden from confined commands and
    not changeable by sandbox settings.
  - `agent-subagent-runner` — a child-process subagent removes its provider credential variable from
    its own environment once its provider is built, unless the start payload says the owner opted it in
    (`keepProviderCredential`).
  - `dag-node-instant-node` — prompt nodes accept an env resolver (`createPromptBackedNodeDefinition`'s
    third argument, `rehydrateInstantNode`'s `resolveEnv`) for their `$ENV:` credential default.
  - `agent-command-workflows` — `/workflows create` and `/workflows run` resolve prompt-node credentials
    from the host's environment snapshot.
- 5bb675a: Provider commands check a profile's `$ENV:` or default credential against the host's environment snapshot, so `/provider switch`, `/provider test`, `/provider add`, `/provider edit` and a cross-profile `/model` keep working while the runtime withholds its own credentials from `process.env`.

  - `IProviderCommandModuleOptions` takes an optional `env`, and `createDefaultCommandModules` takes `providerEnvironment`. The CLI passes its startup snapshot.
  - The git that isolated subagents run, and so the repository's hooks, now get the command environment instead of the full snapshot.

### Patch Changes

- Updated dependencies [7116367]
  - @robota-sdk/agent-tools@3.0.0-beta.90
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.90
  - @robota-sdk/agent-core@3.0.0-beta.90
  - @robota-sdk/agent-executor@3.0.0-beta.90
  - @robota-sdk/agent-file-authority@3.0.0-beta.90
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.90
  - @robota-sdk/agent-interface-command@3.0.0-beta.90
  - @robota-sdk/agent-interface-execution@3.0.0-beta.90
  - @robota-sdk/agent-interface-session@3.0.0-beta.90
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.90
  - @robota-sdk/agent-interface-transport@3.0.0-beta.90
  - @robota-sdk/agent-roundtable@3.0.0-beta.90
  - @robota-sdk/agent-session@3.0.0-beta.90

## 3.0.0-beta.89
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.89
  - @robota-sdk/agent-executor@3.0.0-beta.89
  - @robota-sdk/agent-file-authority@3.0.0-beta.89
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.89
  - @robota-sdk/agent-interface-command@3.0.0-beta.89
  - @robota-sdk/agent-interface-execution@3.0.0-beta.89
  - @robota-sdk/agent-interface-session@3.0.0-beta.89
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.89
  - @robota-sdk/agent-interface-transport@3.0.0-beta.89
  - @robota-sdk/agent-roundtable@3.0.0-beta.89
  - @robota-sdk/agent-session@3.0.0-beta.89
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.89
  - @robota-sdk/agent-tools@3.0.0-beta.89

## 3.0.0-beta.88

### Patch Changes

- Updated dependencies [d994f60]
  - @robota-sdk/agent-tools@3.0.0-beta.88
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.88
  - @robota-sdk/agent-core@3.0.0-beta.88
  - @robota-sdk/agent-executor@3.0.0-beta.88
  - @robota-sdk/agent-file-authority@3.0.0-beta.88
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.88
  - @robota-sdk/agent-interface-command@3.0.0-beta.88
  - @robota-sdk/agent-interface-execution@3.0.0-beta.88
  - @robota-sdk/agent-interface-session@3.0.0-beta.88
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.88
  - @robota-sdk/agent-interface-transport@3.0.0-beta.88
  - @robota-sdk/agent-roundtable@3.0.0-beta.88
  - @robota-sdk/agent-session@3.0.0-beta.88

## 3.0.0-beta.87

### Minor Changes

- 7d9cc66: Keep host-declared inline human controls reachable during active turns. Plugin disable and uninstall can withdraw future dispatch without changing model invocation or host command policy.
- 7d9cc66: Expose declarative contribution descriptors for installed bundles and resolved MCP sources,
  including source generations, host capability requirements and compatibility diagnostics.
  Revalidate MCP approval, source identity and workspace trust before new dispatch, preserving
  outcomes of calls already started and refusing retained tools after shutdown.
- 7d9cc66: Preserve an explicitly supplied host tool scheduling policy through session assembly and CLI presentation modes, retaining permission admission and conservative handling of undeclared resources.

### Patch Changes

- Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- 7d9cc66: Load declared JSON and inline bundle MCP configurations with selected-source containment, ordered whole-server replacement and file provenance. Route packaged servers through normal CLI/app MCP startup with namespaced identities, existing trust/approval/authority gates, disable overlays and value-free compatibility diagnostics.
- 7d9cc66: Load external name-only plugin manifests without inventing optional metadata. Select the recorded
  installed source instead of the lexically last cached directory, refusing invalid, missing or
  ambiguous revisions. Check the installed identity as well as the manifest name for disablement.
- 7d9cc66: Add user-only project memory topic correction and forgetting, prevent automatic restoration after restart, refresh retained startup context, and reconcile semantic recall with current durable source content.
- 7d9cc66: Allow consumer eval metrics to require a perfect outcome independently of aggregate scores, and reject interrupted runs as successful evaluations.
- 7d9cc66: Add explicit MCP Skills selection, bounded supervisor access and persistent host content consent.
  Users can inspect verified instructions, approve the exact content fingerprint and withdraw consent;
  models can discover metadata only. Consent stays separate from server admission and model-turn activation.
- 7d9cc66: Route discovered MCP Skills through the shared skill command runtime with lazy verified content, source-bound invocation names, current user consent and execution-owned activation cleanup. Keep remote shell expressions inert and defer queued user skill reads until their own turn executes.
- 7d9cc66: Restore actual interactive tool observations, identities and outcomes from persisted event history.
  Show denied calls as failed in live and restored GUI conversation views.
- 7d9cc66: Retain registered tool source attribution in observations and preserve ordered outcome receipts independently of conversation summaries.
- 7d9cc66: Expose verified skill supporting resources only within their owning turn or fork, using the current host consent and manifest.
- 7d9cc66: Retain mixed tool observations alongside structured results through live session events and history
  display. The shared app renderer previews inline raster images and keeps resource URIs inert, with
  explicit diagnostics for unsupported media instead of silently dropping it.
- 7d9cc66: Observe scheduler queue intervals separately from pre-dispatch admission, permission and tool work.
  Preserve valid duration totals when live trace detail is bounded, reporting invalid evidence explicitly
  through content-free console and OTLP traces without altering dispatch, recovery or settlement.
- Updated dependencies
- Updated dependencies [66af868]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
  - @robota-sdk/agent-core@3.0.0-beta.87
  - @robota-sdk/agent-executor@3.0.0-beta.87
  - @robota-sdk/agent-file-authority@3.0.0-beta.87
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.87
  - @robota-sdk/agent-interface-command@3.0.0-beta.87
  - @robota-sdk/agent-interface-execution@3.0.0-beta.87
  - @robota-sdk/agent-interface-session@3.0.0-beta.87
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.87
  - @robota-sdk/agent-interface-transport@3.0.0-beta.87
  - @robota-sdk/agent-roundtable@3.0.0-beta.87
  - @robota-sdk/agent-session@3.0.0-beta.87
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.87
  - @robota-sdk/agent-tools@3.0.0-beta.87

## 3.0.0-beta.86

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.86
- @robota-sdk/agent-executor@3.0.0-beta.86
- @robota-sdk/agent-file-authority@3.0.0-beta.86
- @robota-sdk/agent-interface-analytics@3.0.0-beta.86
- @robota-sdk/agent-interface-command@3.0.0-beta.86
- @robota-sdk/agent-interface-execution@3.0.0-beta.86
- @robota-sdk/agent-interface-session@3.0.0-beta.86
- @robota-sdk/agent-interface-session-mobility@3.0.0-beta.86
- @robota-sdk/agent-interface-transport@3.0.0-beta.86
- @robota-sdk/agent-roundtable@3.0.0-beta.86
- @robota-sdk/agent-session@3.0.0-beta.86
- @robota-sdk/agent-tool-defaults@3.0.0-beta.86
- @robota-sdk/agent-tools@3.0.0-beta.86

## 3.0.0-beta.85

### Minor Changes

- 193a0bc: `${CLAUDE_SKILL_DIR}` in a skill expands to the absolute folder its `SKILL.md` is in; it used to expand to an empty string. A skill's `` !`command` `` gets `CLAUDE_SKILL_DIR` and `CLAUDE_SESSION_ID` in its environment, so the shell expands them there too (`TShellExecFn` takes an optional `env`). Skills from host folders and a trusted project carry the folder, and bundle-plugin skills and commands record theirs. `ICommand` gains `skillDirectory`, and `IContributionSource` an optional `locate()` that names the absolute path of a root-relative one.
- 54e2848: `createQuery()` takes `model`, `allowedTools` and `deniedTools`, and the query function has `shutdown()`.

  - `model` picks the model, so a query works with any provider without a settings file; before, it always asked for Anthropic's default model.
  - `allowedTools` lets named tools (your own `additionalTools`, say) run in the `default` mode without a `permissionHandler`; `deniedTools` are never offered to the model.
  - Calls on one query function run one at a time and each resolves with its own reply. Before, concurrent calls all resolved with the first turn's reply.
  - `await query.shutdown()` ends the query's session; a call still running or waiting rejects, and so does every later one.

### Patch Changes

- 4e11579: `runGroupChat` runs on the Roundtable core.

  `runGroupChat`'s own `while` loop is replaced by a facade over `@robota-sdk/agent-roundtable`'s
  `Roundtable`: one step id becomes one participant, the caller's `selectNextStep` policy is adapted
  into a `TurnSelector`, and the core runs the only turn loop. The public contract
  (`IGroupChatOrchestrationSpec`, `SelectNextStep`, `IGroupChatOrchestratorDeps`,
  `IOrchestrationRunResult`) is unchanged, and so is the behavior it describes: the first speaker,
  threaded whole-transcript prompts, the `maxTurns` bound and its error message and check order, empty
  steps, the STARTED/STEP_STARTED/STEP_COMPLETED/COMPLETED/FAILED event sequence, per-step usage, and
  the original error object thrown on failure — including for inputs the old loop tolerated only
  because it never validated them, such as a non-finite or extremely large `maxTurns` or a step with no
  usable model id.

  A few differences are deliberate and small: the selector now receives a freshly built history array
  on every call rather than a reference into a mutated one; a duplicate step id keeps only its last
  definition and an empty step id can never be reached (both were already-unreachable edge cases in
  the old loop); and a non-integer `maxTurns` is rounded up for the core's own internal turn ceiling,
  though the selector's own bound check still compares the caller's exact value first. Reported step
  usage comes back as a plain-data copy (same values; undefined-valued keys omitted), and a reading that
  cannot be stored as finite JSON, such as one containing `NaN`, is left out of the step result instead
  of failing the run. Each call keeps a small in-memory operation log for its conversation; it is bounded
  per call and negligible at the default `maxTurns` (the step count).

- 3c1967f: Reloading plugins updates the live session's skill routing and model skill catalogue together
  with command completion. Disabled plugins stop being executable after reload, and unreadable
  settings clear the plugin skill snapshot. Hook changes require a new session.
- 5684612: A bundle plugin skill can use `${CLAUDE_PLUGIN_ROOT}`: it expands to the plugin's folder in the
  skill's body, and `` !`command` `` preprocessing gets it in the environment, as plugin hooks already
  did. Every skill's commands now get `CLAUDE_PLUGIN_ROOT` set (empty outside a plugin), so a value the
  host process carries never stands in for it. A session also loads project plugins, skills and hooks
  alike, only from a folder inside the trusted workspace; trust granted to one repository does not
  extend to a plugin folder elsewhere.
- 6ee8725: A user settings file that does not parse no longer reads as "no plugin is disabled". Plugin settings
  now refuse to read it: no plugin loads (skills, commands, hooks and themes alike), a plugin command
  such as `/plugin enable` fails instead of rewriting the whole settings file with the plugin keys
  alone, and `__PRODUCT_CLI_NAME__ doctor` reports the plugin check as failed while still inspecting each installed
  plugin. The CLI already refuses to start with such a file; this covers a session started later in
  the same process.
- 6072e9a: Bundle plugin skills and commands now run. They were listed in the command menu, but typing one
  answered "Unknown command", and the model could neither see nor activate them: the session's skill
  router and the prompt's skill list read only the host's skill roots. A session now also loads the
  skills and commands of the bundle plugins it may load, once, behind the same gates as plugin hooks
  (not in a bare session, project plugins only in a trusted workspace, disabled plugins skipped). A
  session's own skill of the same name wins, then the first plugin to name it.
- 2e07cad: A subagent and a fork-context skill now start in the permission mode their parent is in at that
  moment. The runtime used to hand them the mode it was built with, so after a switch to `plan` a
  subagent the model started, or a skill it ran in a fork, still ran in the earlier mode and could
  edit. `IInProcessSubagentRunnerDeps` gains the optional `getParentPermissionMode`, which the session
  wires to its live mode; the in-process and child-process runners read it at spawn and fall back to
  `permissionMode` when it is absent.

  In plan mode the model can no longer run `/workflows create` or `/workflows build`: both save to
  the project, and `create` also runs the workflow. The user can still run them by hand.

- Updated dependencies [190f78f]
- Updated dependencies [41cca13]
- Updated dependencies [193a0bc]
- Updated dependencies [ada3841]
- Updated dependencies [5093a30]
- Updated dependencies [94b2c87]
- Updated dependencies [10597b2]
- Updated dependencies [3ab2eca]
  - @robota-sdk/agent-roundtable@3.0.0-beta.85
  - @robota-sdk/agent-core@3.0.0-beta.85
  - @robota-sdk/agent-interface-command@3.0.0-beta.85
  - @robota-sdk/agent-session@3.0.0-beta.85
  - @robota-sdk/agent-executor@3.0.0-beta.85
  - @robota-sdk/agent-interface-execution@3.0.0-beta.85
  - @robota-sdk/agent-interface-session@3.0.0-beta.85
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.85
  - @robota-sdk/agent-interface-transport@3.0.0-beta.85
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.85
  - @robota-sdk/agent-tools@3.0.0-beta.85
  - @robota-sdk/agent-file-authority@3.0.0-beta.85
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.85

## 3.0.0-beta.84

### Minor Changes

- e8d70ac: A first run finds a provider, instead of a dead end. `__PRODUCT_CLI_NAME__ --serve` (and the daemon it starts) no
  longer refuses when no provider is configured: it starts in setup mode, and the GUI's conversation area
  shows a "Connect a model provider to start" panel with a "Set up provider" button in place of the
  composer. Answering it configures and swaps in the first provider live, with no restart. A startup
  failure now says why — `__PRODUCT_CLI_NAME__ daemon start --json` and the desktop app's fatal screen report the
  child's own reason instead of a generic "readiness channel closed", and the fatal screen gets a Try
  again button. `trust status --json` and the desktop trust dialog list only sources whose state trust
  would actually change, instead of naming one this platform could not determine; the dialog shows one
  sentence and a collapsed Details section. `__PRODUCT_CLI_NAME__ --serve --open` in an untrusted folder now asks at
  the terminal (trust it, start Restricted, or quit) when someone is there to ask, instead of refusing
  outright.

### Patch Changes

- Updated dependencies [c7f213c]
- Updated dependencies [9f46375]
- Updated dependencies [9f46375]
- Updated dependencies [e8d70ac]
- Updated dependencies [9c6a8db]
- Updated dependencies [9c6a8db]
- Updated dependencies [9c6a8db]
- Updated dependencies [9c6a8db]
- Updated dependencies [9c6a8db]
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.84
  - @robota-sdk/agent-core@3.0.0-beta.84
  - @robota-sdk/agent-session@3.0.0-beta.84
  - @robota-sdk/agent-interface-session@3.0.0-beta.84
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.84
  - @robota-sdk/agent-tools@3.0.0-beta.84
  - @robota-sdk/agent-interface-execution@3.0.0-beta.84
  - @robota-sdk/agent-interface-command@3.0.0-beta.84
  - @robota-sdk/agent-executor@3.0.0-beta.84
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.84
  - @robota-sdk/agent-interface-transport@3.0.0-beta.84
  - @robota-sdk/agent-file-authority@3.0.0-beta.84

## 3.0.0-beta.83

### Major Changes

- 6ae3f28: A served runtime can list its workspace's sessions, start a new one and switch to another without the
  process or any client connection restarting. The GUI shows them in a sessions sidebar.

  - `agent-interface-session` is **`major`** for two reasons:
    - It adds `ISessionListing`, `ISessionDirectory` and `ISessionSwitchedEvent`.
    - `IInteractiveSessionEvents` gains a required `session_switched` event. An exhaustive map over the
      event names stops compiling until it classifies the new event.
  - `agent-transport` is **`major`** for the same kind of reason:
    - It adds the wire messages `list-sessions` → `sessions`/`sessions_error`, `new-session`,
      `switch-session`, and the broadcast `session_switched`.
    - It adds a `sessionDirectory` handler option. A refusal to switch comes back as a
      `protocol_error` carrying the reason.
    - An exhaustive map over message types must add the new variants.
  - `agent-transport-ws` passes a configured `sessionDirectory` to every connection.
  - `agent-framework` is **`major` because `IRuntimeHostHandle.session` is now a `SessionSlot`**, not the
    `InteractiveSession`, and `bindTransports` receives the slot.
    - The slot is an `IInteractiveSession` that forwards to the current session. Members outside that
      interface are read through `host.session.current`, which changes on a switch.
    - Adds `InteractiveSession.whenInitialized()`.
    - Exports `listUnreadableSessions`.
  - `agent-ui-web` is **`major`**:
    - `IWsSessionState` gains session listing state and actions.
    - It adds a `SessionSidebar`.
    - `/resume` opens the sidebar.
  - `agent-cli`: `__PRODUCT_CLI_NAME__ --serve` provides the session directory, and refuses a switch that would lose
    work in progress. External-event grants belong to the run: a switch reopens them on the new session,
    as the TUI already does.
  - External-event grant history (spent tokens, rate windows, revocations) belongs to the run. The new
    option `externalEventGrantHistory` (from `createExternalEventGrantHistory()`) is shared by every
    session that a served runtime or the TUI builds. A session switch therefore replays no spent token
    and resets no rate limit. The TUI previously had this gap when it switched sessions.

### Minor Changes

- 724fabb: External-event grants are given at start, carried exactly to a background session, listed without their
  principal, and revoked by the owner.

  - `agent-framework` (breaking) — `openExternalEventSource` and `ExternalEventIngress.open` take only
    `{ grant, audit? }`: the session builds each grant's verifier from `grant.verifier` with the
    `externalEventVerifierFactory` its host passed when the session was built (without one, no grant opens), and an
    open that supplies a verifier or a factory is refused. `IExternalEventSource.revoke()` stops the grant's queued and running turns,
    refuses its later events as `grant-revoked`, and keeps the label from being opened again. A submission the
    session refuses is `shutting-down` only while it shuts down, and `session-unavailable` otherwise. New command
    host adapter `externalEvents` (`ICommandExternalEventsAdapter`).
  - `agent-ui-terminal` — forwards `externalEventVerifierFactory` from the render options to the session.
  - `agent-interface-transport` — `TExternalEventRefusal` gains `session-unavailable`.
  - `agent-command` — `/events` lists the session's grants (label, principal kind, state, counts) and
    `/events revoke <grant-id>` withdraws one. User-only.
  - `agent-cli` — a grant file (`grantId`, `issuer`, `resource` ending in `/events/<grantId>`, exactly one of
    `subject` or `client`, `scopes`, optional `algorithms` and `rate`) is validated before anything starts, with a
    reason that names the grant and no configured value. `__PRODUCT_CLI_NAME__ --external-event-grant <file>` (TUI) and
    `__PRODUCT_CLI_NAME__ session start --background --external-event-grant <file>` open every grant or fail the start; a
    background session receives its grants through a private file, opens them before it reports ready, and the
    launcher refuses a readiness that names other grants. `__PRODUCT_CLI_NAME__ session events list <id> [--json]` and
    `__PRODUCT_CLI_NAME__ session events revoke <id> <grant-id>` work over the generation-bound control socket, and
    `__PRODUCT_CLI_NAME__ session list --format json` shows each grant's counts. The retired `--external-event-allow` now points
    at `--external-event-grant`.

- bfe8ed5: An external event is admitted only by a bearer access token the session verifies itself, and its sender is the
  grant that token matched, never a name in the event.

  - `agent-interface-transport` — `IExternalEventGrant` (a label, an access-token verifier configuration that pins
    exactly one subject or client, the `message` kind, optional turn-rate windows), `IExternalEventDelivery` (the
    token and the event as a carrier received them), the closed `TExternalEventRefusal` set, `TExternalEventAdmission`
    and the content-free `TExternalEventAuditRecord`.
  - `agent-framework` (breaking) — `ExternalEventIngress.open` and `InteractiveSession.openExternalEventSource` take
    `{ grant, verifier, audit? }` instead of `{ id, allowedSenders, authenticate }`, and `receive` takes
    `{ token, event }`. A delivery is refused with a stable word when the token is missing or the verifier refuses
    it, when the token was already spent on an event (`jti`), when the event is malformed or oversize, or when the
    grant is over its rate; nothing refused reaches the queue. An admitted event is attributed
    `external:<grant>:<conversation>`, a payload display name appears in the envelope only as `claimed-name`, and the
    receipt (`TExternalEventReceipt`) answers at acceptance with the turn id. Every refusal and settlement is
    reported to the `audit` sink without content, conversation, name or token. `IAuthenticatedExternalEvent` and
    `IExternalEventReceipt` are removed.
  - `agent-cli` (breaking) — `--external-event-allow` is refused with the reason: a sender name relayed by an MCP
    server does not prove who sent an event.

- 4f49d14: The device mesh can be turned on, and `/peers`, `/handoff` and `/devices` reach the user's other devices.

  - New user setting `transports.mesh.enabled` (default `false`). When it is `true`, an interactive
    session opens the device mesh at startup and closes it on exit. Only the user settings count; a
    project's settings cannot turn it on. Print and serve runs never open it, and a device without an
    identity is told to run `/devices init`. Only one session of a device opens it at a time; another
    session on the same device says so in `/devices` and links nothing.
  - By default a linked device may send messages, files and sessions. Each file and each session still
    waits for the operator's yes on this machine's terminal; with no terminal the answer is no.
    Delegating, observing and driving stay off unless `transports.mesh.options.capabilities` lists
    them.
  - A message from a linked device arrives like one from a session on this host: a peer turn with no
    authority, attributed to the device the handshake proved, under the same rate limit and
    conversation limits.
  - `/peers` lists linked devices beside the sessions on this host; `/peers send` and
    `/peers send-file` take a device id. `/handoff` lists linked devices and pushes the session to one.
    Files arrive in the usual place aside, and sessions are saved without starting.
  - `/devices` shows whether the mesh is on, how this device finds the others, and which are linked.
  - The mesh uses the relay at `transports.webrtc.options.relayUrl` when one is set. Without one it
    finds devices on the local network and over the public ways in `transports.mesh.options`.
  - `/peers`, `/handoff` and `/devices` stay user-only. Their descriptions tell the model they cover
    linked devices.
  - `agent-framework`: the `/peers` port can list linked devices (`listDevices`, `ILinkedDeviceSummary`).
  - `agent-command`: the `/devices` port can report the mesh (`meshStatus`, `IDevicesMeshStatus`).

- 7b72344: Every client can offer the session's commands and skills and show its status. The GUI uses them as a
  desktop-style composer.

  - `agent-interface-session` is **`major` because `IInteractiveSession` gains required members**:
    `ISessionCommands.listSkills()` and a `statusRead` capability, `getStatusSnapshot()`. The snapshot
    holds session, model, permission mode, effort, context and goal. An external implementation stops
    compiling until it adds both.
  - `agent-transport` is **`major` for the same reason on `IProtocolSession`**. It also gains the wire
    messages `get-commands` → `commands` and `get-status` → `session_status`. Both are reads that the
    observe role may send.
  - `agent-interface-command` gains `ICommandSkillListEntry`, moved from `agent-framework`, which
    re-exports it unchanged.
  - `agent-ui-web` is **`major` because its state changes shape**:
    - A command's outcome and a finished turn's tool calls are now conversation entries: `messages` is
      `TConversationEntry[]`.
    - The `uiIntentNotices` list, `dismissUiIntentNotice`, `applyUiIntentEvent`,
      `removeUiIntentNotice` and `IUiIntentNotice` are removed. An intent now answers with an info
      line in the conversation.
    - Session notices keep only `session-error` and `protocol-error`.
    - The state gains `commandCatalog` and `sessionStatus`.
  - `agent-command` registers `/theme` and `/keybindings` even without a terminal. They then answer
    that they belong to the __PRODUCT_DISPLAY_NAME__ terminal, instead of being unknown.
  - `agent-framework`:
    - `InteractiveSession.getStatusSnapshot()`.
    - The main-thread row previews the last chat message instead of the last record's type.
  - `agent-cli` serves the full GUI web app, renamed from `agent-cli-web` to `agent-gui-web`, on
    `__PRODUCT_CLI_NAME__ --serve --open`.

- 9721162: A trusted workspace saves its sessions on macOS and other hosts without Linux's project-write guarantee.

  - **`agent-framework`:** `supportsWorkspaceProjectMutation(platform?)` tells a host in advance whether project writes can be proven to stay under the trusted root. The project writer uses the same answer, so the two cannot disagree.
  - **`agent-cli`:**
    - Where project writes cannot be proven safe, a trusted workspace keeps its sessions in the user session store (`$PRODUCT_USER_STATE_DIR/sessions`). They are listed for that workspace by their working directory, so `/resume`, the sessions sidebar, `--continue` and `__PRODUCT_CLI_NAME__ session list` find them. Nothing is written under the project root.
    - Before this, every save in a trusted git workspace on macOS was refused, and those surfaces listed nothing.
    - Linux keeps trusted sessions in the project, as before.
    - `__PRODUCT_CLI_NAME__ session list`, `__PRODUCT_CLI_NAME__ usage` and `__PRODUCT_CLI_NAME__ session analyze` report such sessions as user sessions, never as project sessions.

- 57f57f5: A daemon keeps several sessions live, and each client is bound to its own: one client's switch moves
  only that client.

  - `agent-interface-session`: `ISessionBinder`/`ISessionBinding`, the session-change refusal codes with
    `isSessionChangeRefusal`, and listing rows that may say `live` and `clients`.
  - `agent-framework`: `SessionPool` and `SessionChangeRefusal`.
  - `agent-transport` (**major**): a new server frame, `session_change_failed`, which an exhaustive
    consumer must handle. A refused `new-session` or `switch-session` now answers with it, carrying a
    `code`, instead of `protocol_error`; both requests take an optional `requestId` that it echoes.
  - `agent-transport-ws`: the `sessionBinder` option binds each connection to its own session and
    releases the binding when the connection closes.
  - `agent-cli`: `__PRODUCT_CLI_NAME__ --serve` and the daemon keep up to four sessions live. Each WebSocket client and
    attached terminal is bound to its own session; leaving a busy session is no longer refused, and only
    the last driver of a session with a pending prompt is kept from leaving it. Grants and the supervised
    name stay on the runtime's first session, and its reported activity covers every live session.
  - `agent-ui-web`: a refused new or switch shows the host's reason as a notice (an older host's
    `protocol_error` still does); the session sidebar marks live sessions and counts the other clients
    on each; after a reconnect to a host that keeps sessions live, the GUI returns to the session it was on.
  - `agent-ui-terminal`: an attached terminal shows why a switch was refused, and the picker's switch
    stays pending until the host answers; the session picker marks live sessions and their clients.

- ba822c1: An attached client reads a workspace entry's detail, stops a waiting self-paced loop, completes
  subcommands, and sees status changes another client made.

  - `agent-interface-session` (major): `IInteractiveSession` gains the required roles
    `ISessionExecutionDetail` and `ISessionSelfPacedLoopControl` (`TWaitingLoopStopOutcome`), and the
    exhaustively mapped event map gains `status_changed`.
  - `agent-transport` (major): `IProtocolSession` gains both roles; the wire unions gain
    `read-execution-detail`, `stop-waiting-loop`, `execution_detail`, `execution_detail_error` and
    `waiting_loop_stop`; `status_changed` is pushed as `session_status`; `isObserverMessageType` is
    exported from the root and `./client`.
  - `agent-interface-command` (minor): `ICommandListEntry` gains optional `argumentHint` and
    `subcommands` (`ICommandSubcommandEntry`).
  - `agent-cli` (minor):
    - `__PRODUCT_CLI_NAME__ session attach` and an attach from `__PRODUCT_CLI_NAME__ session view` open the full terminal UI,
      the one `__PRODUCT_CLI_NAME__ --attach` opens, in drive mode or, with `--observe`, read-only. The reduced
      attached view is gone.
    - A served runtime names each of its sessions after the session's first real turn.
  - `agent-framework` (minor):
    - `InteractiveSession` gains `stopWaitingSelfPacedLoop(reason?)`: it stops the one waiting loop,
      or stops none and names `/loop stop` when several wait. `SessionSlot` forwards it and
      `readExecutionWorkspaceDetail`.
    - The session emits `status_changed` when its mode, model, effort, goal or name changes, after a
      command, a turn, a rename or a goal or plan transition.
    - A new option `autoName: true` makes the session name itself once, after its first turn, with its
      current provider; it keeps a name it already has and lets a rename made meanwhile win. Off by
      default.
    - The command catalog carries each command's `argumentHint` and `subcommands`.
  - `agent-ui-terminal` (major):
    - The full terminal UI attached to a host's session reads a workspace entry's detail, sends input
      to a background task, stops a waiting self-paced loop on Esc, and completes subcommands.
    - `renderAttachedApp` takes `mode: 'drive' | 'observe'` (default `'drive'`) and `announce`. In
      observe mode the terminal sends only what an observer may send, refuses prompts, host commands,
      abort and loop stop with a read-only notice, still runs `/exit` and its own commands, and its
      status bar says it is observing. `ITuiChannelSnapshot` gains `readOnly`.
    - The in-process terminal no longer names sessions; it builds its session with `autoName: true`.
      `ITuiInteractionChannelOptions.onAutoNamed` is removed.

- 9721162: The command catalog says who runs a command, and which surfaces can run it.

  - **`agent-interface-command` (major).**
    - Adds `TCommandRunner` (`'runtime' | 'client'`) and `TCommandSurface` (`'terminal' | 'gui'`).
    - `ICommand` gains optional `runner` and `surfaces`.
    - `ICommandListEntry` gains optional `surfaces` and a **required** `runner`. An implementation of `listCommands()`, or any code that constructs an `ICommandListEntry`, must now emit `runner`; a command that declares none gets `'runtime'`.
  - **`agent-framework` (minor).**
    - `ISystemCommand` gains optional `runner` and `surfaces`, and the command listing carries both.
    - An undeclared runner resolves to `'runtime'`.
    - `SessionTerminalHandoffGate` is exported for a terminal client that hands its own terminal to a command.
  - **`agent-command` (minor).**
    - `/shell`, `/editor`, `/theme` and `/keybindings` declare `runner: 'client'` and `surfaces: ['terminal']`.
    - `createTerminalClientCommands()` builds the same four commands, from the same execute functions, for a terminal client to run itself. The set follows the preset's module selection.
  - **`agent-ui-web` (minor).** The `/` menu marks a command that runs in the terminal with a "terminal" badge.

- 6e6b06b: A wire client can now render the whole session the way the in-process terminal UI does: the full
  history, the context window as it changes, when the history changes, and where each turn came from.

  - `agent-interface-session` is **`major`**: `ISessionConversationRead` gains a required
    `getFullHistory()`. Any implementation of it, or of `IInteractiveSession`, must add it.
  - `agent-transport` is **`major`**:
    - It adds `get-history { fromIndex? }` → `history { startIndex, total, entries }`. The history
      crosses one bounded page at a time (at most 256 KiB of entries; a single larger entry is sent
      alone), from `fromIndex` (default 0), so no reply grows with the session. The client asks for
      the next page after the previous one arrived. Entries are `IWireHistoryEntry`: a history entry
      with an ISO 8601 `timestamp`. An observer may send it.
    - `complete` and `interrupted` carry the turn's result without the session's history
      (`TWireExecutionResult`); a client reads the history with `get-history`.
    - It adds `get-prompts`: the host sends the permission and ask prompts still open as the
      `permission_request` / `ask_request` frames that asked them, for a client that attached later.
      An observer may not send it.
    - `pending` gains an optional `pendingCount`: a host sends it when it knows how many prompts are
      queued, and a client that gets none counts the prompt it shows. The host sends `pending` in
      reply to a `submit` once it has taken the prompt, so a prompt queued behind a running turn shows
      as queued.
    - `command` takes an optional `requestId`, which the host echoes on the command's
      `command_result` or `protocol_error`.
    - The session's `context_update` is pushed as the `context` frame that `get-context` answers with.
    - `compact`, `skill_activation` and `memory_event` push the new `history_changed`; the client
      reads the history again.
    - `turn_source` is pushed as the new `turn_source` frame.
    - An exhaustive map over `TClientMessage` or `TServerMessage` types must add the new variants,
      and `IProtocolSession` now requires `getFullHistory()`.
  - `agent-transport-http` is **`major`** only because `IHttpTransportSession` includes the conversation
    read role, so a session handed to it must now provide `getFullHistory()`.
  - `agent-framework`: `SessionSlot` forwards `getFullHistory()` to the current session.
  - `agent-ui-web` receives the new frames and does not render them.

- caaab20: `/rewind` works again. Every session the CLI builds for a trusted workspace captures edit
  checkpoints; before, none did, and `/rewind` failed everywhere with "Edit checkpoints require
  project authority."

  - `agent-cli` (patch): a trusted workspace composes an edit checkpoint store for the terminal UI, a
    print run, a served runtime and each session a daemon keeps live. Every session gets its own
    store, pooled or switched to in the terminal UI, since two can run turns at the same time. On a host that cannot prove a project write
    stays inside the project (every platform but Linux), none is composed: a checkpoint could be
    neither saved nor restored there.
  - `agent-command` (patch): where a session has no checkpoints, `/rewind` says why: a restricted
    workspace is told to run `__PRODUCT_CLI_NAME__ trust --yes` and restart __PRODUCT_DISPLAY_NAME__, and a host that cannot write
    the project safely says so. `/rewind list` reports this as a failed command instead of throwing.
  - `agent-framework` (minor): a checkpoint operation on a session without a store throws
    `EditCheckpointsUnavailableError`, whose `reason` is `host-cannot-write-project`,
    `restricted-workspace` or `no-checkpoint-store`. It is a `WorkspaceAuthorityRequiredError`, as
    before, named `EditCheckpointsUnavailableError`. `HeadlessInteractionChannel` takes an
    `editCheckpointStore` option.
  - `agent-ui-terminal` (minor): `renderApp` takes `createEditCheckpointStore` in place of
    `editCheckpointStore`, and builds each session its own store, since a session switch can build the
    next session before the old one's turn ends. `TuiInteractionChannel` keeps `editCheckpointStore`:
    a channel runs one session.

- f01868f: `sandbox.autoAllowBashIfSandboxed` takes effect. The CLI confined shell commands in the OS sandbox,
  but no session learned about the sandbox, so a confined command still asked for approval in the
  terminal UI, a served runtime and MCP serve, and a print run with no one to approve it refused it.

  - `agent-cli` (patch): a served session, and each session a daemon keeps live, receives the sandbox
    the shell tools run under.
  - `agent-framework` (minor): `HeadlessInteractionChannel` takes a `sandboxClient` option and hands it
    to the session.
  - `agent-ui-terminal` (minor): `renderApp` and `TuiInteractionChannel` take a `sandboxClient` option
    and hand it to each session they build.

- e8779c9: A subagent consults the sandbox its shell tools run under, as its parent does. With
  `autoAllowBashIfSandboxed` on, a confined command the subagent's gate leaves to the mode now runs
  without a prompt. Before, a `context: fork` skill asked for approval, and a print run refused it.
  An Agent-tool subagent in `auto` mode sent a command allowed by a broad rule like `Bash(npm *)` to
  its classifier instead. A background policy's ceiling is still checked first: nothing outside it
  runs.

  - `agent-framework` (minor): `createSubagentSession` takes a `commandSandbox` option. The fork and the
    in-process runner derive it from the parent's sandbox, the instance their inherited tools run
    under. `sandboxApprovalFor` is exported.
  - `agent-subagent-runner` (minor): `ISubagentWorkerComposition` takes an optional `createSandbox`. The
    worker builds that sandbox once and hands the same instance to `createTools` and to the session.
  - `agent-cli` (patch): __PRODUCT_DISPLAY_NAME__'s worker composition builds the OS sandbox through `createSandbox`, so
    a child-process subagent approves what its parent approves.

### Patch Changes

- 3c81769: A supervised session accepts attach connections on its control socket.

  - A terminal of the same user sends `{"command":"attach","id","generation","mode":"drive"|"observe","protocol":1}`.
    The session compares the generation with its own. It refuses another generation, an unknown mode or
    protocol, or a fifth concurrent attach. Otherwise it answers `{"status":"attached","driverId":"attach:<n>"}`
    and carries the ordinary session protocol as newline-delimited JSON on the same connection.
  - The driver id is assigned by the session and a client-sent one is ignored. Turns submitted from an
    attached terminal are attributed to it and counted under the new `attach` usage surface.
  - `drive` sends prompts and answers the session's questions under the usual co-drive rules. `observe`
    is read-only and never counts as a surface that can answer, so an unattended session still denies
    its prompts at once.
  - Detaching or crashing ends only that connection: a turn in progress keeps running, a prompt no other
    surface can answer is denied, and the session returns to its unattached posture. A reader that falls
    1 MiB behind is disconnected, and an oversize frame closes only its own connection. Stopping the
    session ends attached connections with it.
  - Commands from an attached terminal carry the remote origin, so pairing, revoking and reading the
    pairing link stay refused. An attached terminal is never an operator approver; supervised sessions
    keep refusing mesh connections that need one.
  - A client may send its first frames in the same write as the handshake; only the handshake line
    itself is held to the control endpoint's line limit.
  - `agent-framework`: the surface a turn was submitted on now reaches its usage observation. It was
    dropped before, so remote-control turns were counted as `unknown`.
  - The terminal client (`__PRODUCT_CLI_NAME__ session attach`) and the view keys come separately.

- 997f2fb: A revoked or closed external-event grant checks the token before it answers, so only a caller holding a valid
  token for that grant learns it was revoked; anyone else gets exactly the refusal a live grant gives. The TUI keeps
  revoked grants open-and-revoked on each session it binds so their tokens are still checked. The per-grant counters
  now also count the refusals the HTTP endpoint decides itself (a missing token, an oversize body).
- e689c8e: Follow-ups to connection approval and `/handoff`.

  - `agent-transport-webrtc-web` — the browser remote client says `Waiting for the host to approve this connection…`
    (`awaiting-approval`) after pairing, and `Connected` only once the host's session answers. A host that closes the
    channel instead is shown as `refused` and is not retried, since a retry would only ask the operator again; a
    first connection lost before the host answered is `failed`. Reconnect attempts count until the host admits a
    connection, so a link that keeps dropping while approval is pending gives up instead of asking again and again.
  - `agent-core`, `agent-session`, `agent-framework` — a turn that did not come from the operator stores its
    `turnSource` (`peer`, `external`, `agent-wakeup`) beside `driverId` on the user message and in the display
    history (`IRunOptions.turnSource`), so a session handed off keeps where each turn came from.
  - `agent-cli` — a `/handoff` resent after a lost confirmation reports what stays behind as it is now, not as it was
    at the first attempt, and after refusing to resend a session that changed, the hand-off status shows that refusal
    instead of the earlier lost confirmation.

- 4241fc5: Device mesh follow-ups.

  - A device with no identity is pointed to `/devices add` on one of the user's devices and `/devices join`
    here, as well as to `/devices init`. The message says that `init` is for the first device only,
    because it creates a separate identity that can never link to the user's other devices. The `/devices`
    description and the `init` subcommand say the same.
  - An identity created mid-session (`/devices init`, or a successful `/devices join`) opens the mesh
    without a restart when `transports.mesh.enabled` is on.
  - If a session stalls for longer than the mesh lock's stale window (for example while the machine
    sleeps), another session can take the mesh over. The stalled session now notices this on its next
    lock refresh, closes its own mesh, and says why. Two sessions no longer run it together.
    `holdExclusiveFileLock` has a new `onLost` option for this.
  - `/peers` and `/handoff` still list and reach linked mesh devices when local same-host peer discovery
    fails. `/peers` says why sessions on this host are not listed. `ICommandLocalPeersAdapter` has a new
    optional `localDiscoveryOff` field for this.
  - `agent-transport-webrtc`: when lists become newer on a node (reissued, revoked, or adopted from a
    peer), the node sends them over every admitted connection instead of waiting for the next handshake.
    Reissues, revocations and enrolments in the CLI take effect this way at once. A receiver adopts a
    pushed list only if it is newer, issued by this user's signing key, and verifies. The push does not
    depend on the peer's capabilities, and it never reaches the application's message handlers.

- 7d77ce4: `/goal` turns no longer show the goal loop's instruction to the model as a user message. Each surface
  shows `Goal: <objective> (iteration n of max)`, and the session's auto-generated name comes from that
  line. The goal's `report_goal_status` and the self-paced loop's `report_loop_decision` are
  classified as inspections, so they neither ask for permission every turn in `default` mode nor get
  refused in `plan` mode, where a goal could never finish.
- 57280bf: Every published package now declares `"engines": { "node": ">=22.12.0" }`. Before, 27 of the 38
  packages declared no floor (`agent-core`, `agent-tools` and every provider among them),
  `agent-session` and `agent-file-authority` declared `>=20.19.0`, and the other nine declared
  `>=22.0.0`, so a consumer on Node 20 saw at most a warning from a transitive dependency.

  Why 22.12: `agent-cli` and `agent-ui-terminal` need Node 22 through `ink` 7, and the CommonJS entries
  of `agent-tools` and its dependents, `agent-transport`/`node` and its dependents, and
  `agent-ui-terminal` `require()` ESM-only dependencies (`p-limit`, `jose`, `chalk`), which Node 22
  supports unflagged only from 22.12. `engines` is advisory unless the consumer enables `engine-strict`.

  No code changes: `tsdown` now reads `node22.12.0` as its build target from the field.

- 18c0d5c: Every published package now exports `./package.json`, so `require('<package>/package.json')` and
  `import('<package>/package.json', { with: { type: 'json' } })` work instead of failing with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`, and each tarball now ships the package's `CHANGELOG.md`.
- 5a0ee96: Workspace trust no longer drops on its own. A grant was keyed by the repository config file and the
  volume's device number, so `git push -u`, a branch rename or delete, `git remote add`, or macOS
  renumbering a volume left a trusted workspace untrusted. Where the filesystem records a birth time
  (APFS, ext4, NTFS, …), the key is now the git directory's own inode and birth time, which hold through
  all of these while a repository recreated at the same path still does not inherit the grant; elsewhere
  the stricter config-based key stays. Granting or revoking also retires a trusted record left for the
  same worktree under an earlier key, so it no longer counts as a second trusted repository; it is
  marked revoked rather than deleted, so a repository that returns to that path never regains a
  generation an approval (such as a project MCP server's) was recorded against.

  Grants made before this change are keyed the old way: run `__PRODUCT_CLI_NAME__ trust --yes` once more in each
  workspace. A workspace revoked before shows as untrusted until it is trusted or revoked again.

- Updated dependencies [3c81769]
- Updated dependencies [724fabb]
- Updated dependencies [bfe8ed5]
- Updated dependencies [e689c8e]
- Updated dependencies [7b72344]
- Updated dependencies [6ae3f28]
- Updated dependencies [be0e53c]
- Updated dependencies [57f57f5]
- Updated dependencies [ba822c1]
- Updated dependencies [9721162]
- Updated dependencies [6e6b06b]
- Updated dependencies [8bd5fac]
- Updated dependencies [57280bf]
- Updated dependencies [5033dd9]
- Updated dependencies [18c0d5c]
- Updated dependencies [dbd888d]
- Updated dependencies [1887e54]
- Updated dependencies [0368058]
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.83
  - @robota-sdk/agent-interface-transport@3.0.0-beta.83
  - @robota-sdk/agent-core@3.0.0-beta.83
  - @robota-sdk/agent-session@3.0.0-beta.83
  - @robota-sdk/agent-interface-session@3.0.0-beta.83
  - @robota-sdk/agent-interface-command@3.0.0-beta.83
  - @robota-sdk/agent-executor@3.0.0-beta.83
  - @robota-sdk/agent-file-authority@3.0.0-beta.83
  - @robota-sdk/agent-interface-execution@3.0.0-beta.83
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.83
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.83
  - @robota-sdk/agent-tools@3.0.0-beta.83

## 3.0.0-beta.82

### Minor Changes

- c7f9203: Connected sessions can send each other files.

  - `/peers send-file <session-id> <path>` sends a copy of any file the operator can read to another
    live session on this host.
  - The model sends a file only through the `peer_send_file` tool. Every call asks the user, showing
    the path, size, hash and destination; no permission mode, rule or remembered consent answers it.
    The tool reaches only files inside the workspace whose path does not look like it holds secrets
    (`.env*`, `~/.ssh`, keys and credentials), and it does not exist in a turn a peer's message started.
  - The receiving operator approves every file. A received file is kept as an inert copy (mode 0600)
    under `$PRODUCT_USER_STATE_DIR/peer-files/<sender>/`. It is never run and never placed in the model's context.
    The conversation is told only its name, size and sha256. A name that leaves that directory is
    refused, a symbolic link is never written through, and nothing is overwritten.
  - Transfers travel on a channel of their own (a separate connection on this host, a separate data
    channel between devices), in chunks the receiver paces, up to 32 MiB, and are kept only when the
    whole content matches the offered sha256. A transfer that ends early is discarded; there is no
    resume.

  **API**

  - `agent-interface-session-mobility`: the `file` capability, which asks the operator for every
    request; `ConnectionAuthority.authorizeFile`; `IFileOffer` and `IFileFrameChannel`.
  - `agent-transport/node`: `sendFileOverChannel` and `receiveFileOverChannel`, the carrier over any
    `IFileFrameChannel`; `DEFAULT_MAX_FILE_BYTES`.
  - `agent-transport-webrtc`: `IDeviceMeshLink.openFileChannel` and `onFileChannel`.
  - `agent-remote-pairing`: `file` joins `DEVICE_CAPABILITIES`. A device certificate that names it is
    refused as malformed by an earlier version.
  - `agent-core`: `IToolPermissionProfile.notInPeerTurn` withholds a tool from a turn a peer's message
    started.
  - `agent-framework`: `ICommandLocalPeersAdapter.prepareFile`.

### Patch Changes

- Updated dependencies [c7f9203]
- Updated dependencies [004fe7f]
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.82
  - @robota-sdk/agent-core@3.0.0-beta.82
  - @robota-sdk/agent-session@3.0.0-beta.82
  - @robota-sdk/agent-executor@3.0.0-beta.82
  - @robota-sdk/agent-interface-command@3.0.0-beta.82
  - @robota-sdk/agent-interface-execution@3.0.0-beta.82
  - @robota-sdk/agent-interface-session@3.0.0-beta.82
  - @robota-sdk/agent-interface-transport@3.0.0-beta.82
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.82
  - @robota-sdk/agent-tools@3.0.0-beta.82
  - @robota-sdk/agent-file-authority@3.0.0-beta.82
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.82

## 3.0.0-beta.81

### Major Changes

- 9843fe6: Sign in to a remote MCP server from inside a session, and use its tools without restarting.

  - **`/mcp login <server> [--no-browser]`** runs the same per-server OAuth sign-in as
    `__PRODUCT_CLI_NAME__ mcp login` (discovery checks, PKCE, `state`, RFC 9207 `iss`, RFC 8707 resource, the
    loopback listener, the lock-guarded store). It opens the browser through the argv opener; with
    `--no-browser`, or when no browser can be opened, it shows the authorization URL and asks for the
    redirect URL in the session's own prompt (masked), held to the same rules as a pasted redirect in
    the terminal. A failed, refused, timed-out or cancelled sign-in changes nothing and is reported by
    a fixed reason only. `/mcp login <server> --client-secret` is refused: a secret is never typed into
    a session, and `__PRODUCT_CLI_NAME__ mcp login <server> --client-secret` is named instead (also after a failed
    token exchange for a pre-registered client). `/mcp` stays user-only (`modelInvocable: false`).
  - **Connected in the same session:** after a sign-in, a server that could not connect for want of
    one goes through the normal admission (approval, fingerprint, trust) and connects, and its tools
    are offered from the next message; a server that was already connected is admitted again and
    reconnects, and its authenticator drops what it held and reads the new credential. A tool left out
    because the session already has its name is reported, and only tools actually added get
    provenance. In browser mode the authorization URL is shown in the session prompt before the
    browser opens, where the user can also choose to paste the redirect instead or cancel.
  - **`runMCPOAuthLogin`** takes `readRedirectWhenBrowserFails`: when `openBrowser` rejects, the
    loopback listener stops and the pasted redirect is read instead, for the same redirect URI. The
    loopback listener's time limit now runs from its first `wait()` — once the authorization page is
    handed over — so time spent at a prompt before the browser opens does not count against it.
  - **`Session.addTools`** (and `ICommandSessionTools.addTools`) offers tools that became usable
    mid-session, through the same permission gate and — via `ISessionOptions.wrapAddedTools`, which
    `createSession` sets — the same edit-checkpoint and reversible-execution wraps as the assembled
    tools. A name the session already has is left out, never replaced. Calls are serialized, and tools
    added while a turn runs are applied when the next turn starts, so a turn's rounds all see one
    tool list and the prompt cache misses once, at that boundary.
  - **Breaking (`agent-framework`, major):** `addTools` is a new required member of the
    `ICommandSessionTools` role port (and so of `ICommandSessionRuntime`). A host that implements the
    port itself must add it; one that passes an `agent-session` `Session` already has it.
  - **`ICommandMCPActivationAdapter.oauthLogin`** (`ICommandMCPOAuthLoginRequest`,
    `ICommandMCPOAuthLoginResult`, `ICommandMCPOAuthRedirectPrompt`) is the port behind it.
  - The sign-in notice and `/mcp status` now suggest `/mcp login <server>` in a session and
    `__PRODUCT_CLI_NAME__ mcp login <server>` in a terminal; the server's name is shown only when it is safe to paste
    into any shell, otherwise `<server>`.

### Minor Changes

- 3038eb7: A message from another session is instant messaging: text from an untrusted third party that
  carries no authority. What the model does with it is decided by the session's ordinary permissions —
  rules, permission mode and remembered consent — exactly like the session's own work. The per-origin
  peer policy is gone.

  **BREAKING**

  - `agent-core`: `IPermissionEvaluationContext.peerTurn` is now a boolean. It decides only whether a
    `repliesToPeer` tool exists; every other call in a peer turn is decided as in any turn. Removed:
    `isToolAvailableInPeerTurn`, `isSecretPath`, `IPeerTurnAuthority`, `TPeerReach` (now exported by
    `agent-interface-session-mobility`) and `IToolPermissionProfile.workspacePaths`.
  - `agent-tools`: `Read` and `Glob` no longer declare `workspacePaths`.
  - `agent-session`: `ISessionRunOptions.peerReach` is replaced by `peerTurn?: boolean`, and
    `ISessionOptions.allowPeerChanges` is removed. An ask in a peer turn is answered like any other:
    a consent the operator remembered answers it, and an "always allow" given there is remembered.
  - `agent-interface-session`: `IPeerTurnContext` no longer has `reach`; it carries only the reply
    route.
  - `agent-interface-session-mobility`: `peerReachOf` is removed; `TPeerReach` moves here. A delegated
    turn carries no reach.
  - `agent-framework`: the `peers.allowChanges` setting is removed (an existing value is ignored). A
    peer turn is offered the ordinary tools, plus `peer_reply`.

  **Changes**

  - `agent-framework`: the per-turn statement tells the model the message is an opinion from an
    untrusted third party, not its owner's instruction, and that it decides for itself whether and how
    to act. A message still expands no `@path` and attaches no context reference, and its requests
    still carry no provider-hosted tool, since no permission step can decide one. The session takes
    at most 6 messages a minute and 30 an hour from each sender for a turn; a message over the limit
    is refused with a reason the sender receives. A prompt answer given in the name of a `peer:` or `external:`
    driver is ignored. External-event turns keep their tool-less baseline.
  - `agent-cli`: incoming peer turns carry only their reply route.

- 02b7452: A reply to a peer session is decided by the permission system like any call that sends something
  off this machine, and it goes only to the sender that was admitted.

  - `agent-core` — a tool declaring `repliesToPeer` is still refused outside a peer turn; inside one it
    is decided by the ordinary steps: deny, ask and allow rules, then the mode. It declares no risk
    class, so it asks by default, is refused in plan mode and proceeds under bypass. `IPeerTurnAuthority`
    no longer has `toolUsed`.
  - `agent-session` — an "always allow" answer to the reply is remembered and answers later replies,
    as for any tool; other asks in a peer turn still need a fresh approval each time.
  - `agent-framework` — `peer_reply` asks the operator by default, showing the full text and the peer
    it goes to; `permissions.allow`/`deny` rules naming `peer_reply` apply. `PeerMessageIngress`
    refuses a message whose origin names a sender other than the admitted one, or whose admission names
    no sender, and submits the turn with the admitted identity.
  - `agent-cli` — a local peer message is taken as coming from the session it names only when that
    session confirms, at its own socket, that it is sending exactly that message to this receiver.
    The reply target, the driver id and the operator's notices come from the confirmed sender. A
    session on an earlier version cannot confirm, so its messages are refused; both sessions need this
    version to message each other.

- ec5e477: Add a credential store port (`ICredentialStore` in `agent-core`) and keep the CLI's secrets behind it: the OS keychain through the optional `@napi-rs/keyring` binding (macOS Keychain, Windows Credential Manager, Linux Secret Service), else an owner-only file under `$PRODUCT_USER_STATE_DIR/credentials`. The backend is chosen at first use, recorded, and named by `/remote-control status`; a recorded keychain that stops working fails closed instead of degrading to the file.

  The remote-control host identity key moves into the store. The old `$PRODUCT_USER_STATE_DIR/remote-host-identity.json` may have been copied by backups or dotfile sync, so it is not carried over: on the first run after upgrading a new host key is generated, the old file is removed, and the operator is told once that trusted devices must pair again.

- 18b52cc: Built-in commands are offered to the model deliberately, each described for the model, and never
  with a trust, credential or permission-widening action.

  - `agent-interface-command` — `ICommand` gains `modelDescription?` (what the model is told, beside the
    short `/help` line), and `modelInvocable` on a subcommand entry now narrows what the model may run.
  - `agent-framework` — `ISystemCommand` gains `modelDescription?` and `modelRequiresPermission?`.
    Once any subcommand of a model-invocable command declares `modelInvocable`, the model may run only
    the bare command and the subcommands declared `true`; everything else, including an alias or an
    undeclared subcommand, is refused before the command runs. The model-facing descriptor lists only
    that subset. A model-requested monitor's command is now decided by the shell tool's gate (its
    Bash/Shell rules, the mode and the prompt) and a refusal rejects with the new
    `MonitorCommandRefusedError`. The `scriptedSession` test harness accepts `permissions` patterns.
  - `agent-session` — `Session.checkToolPermission(toolName, toolArgs)` decides an action that has a
    tool's effect by another route: that tool's PreToolUse hooks, then the gate's rules, mode,
    remembered consent and prompt — never the command sandbox's auto-approval, since the action does
    not run inside the sandbox.
  - `agent-framework` also: `ICommandMCPActivationAdapter.userActionSurface?` tells `/mcp` whether the
    user can type a session command, so the model's status names the terminal sign-in otherwise.
  - `agent-command` — `/context` (bare and `list`), `/cost` (the report, not `budget`) and `/mcp`
    (`status` only, without a prompt) are now model-invocable; `/memory approve` and `/memory reject`
    are now user-only; the model's `/monitor` is decided by the shell gate rather than by consent to
    the command's name. Every model-invocable command carries a model-facing description. The model's
    `/mcp status` shows only safe names, states and the command to suggest, and a caller that does not
    identify itself gets that view. `/context list` accounts only for turns still in context. New
    `mcpUserActionNotice`, `mcpUserActionCommand` and `mcpUnavailableServersNotice` build the fixed
    notices.
  - `agent-command-workflows` — `/workflows` carries a model-facing description.
  - `agent-mcp` — `createDiscoveredTool` accepts `authFailureNotice`: a call the server refuses for
    authentication returns that host text instead of the generic failure.
  - `agent-cli` — an MCP server that did not start because the user must approve it, trust the
    workspace or sign in is named to the model at the start of an interactive session with the
    command to suggest, and a
    signed-in OAuth server that refuses a call tells the model to suggest `/mcp login <server>` — or, in print and serve runs, the terminal
    `__PRODUCT_CLI_NAME__ mcp login <server>`.

  A command whose bare form is a complete action declares `runsBare`, so choosing `/cost` or `/mcp`
  from the autocomplete menu still runs it even though they now declare subcommands.

### Patch Changes

- 007fd90: Authority per connection: pairing stays with the local operator, and driving needs the operator's yes.

  - `agent-interface-session-mobility` — `ConnectionAuthority` decides what one connection may do.
    `presence` and `message` are allowed; `delegate` and `handoff` ask the receiving operator for every
    request; `observe` and `drive` ask once per connection. With no `IOperatorApprover` the answer is
    no. `authorizeDelegation` turns an approved task into a peer turn from where admission placed the
    peer, ignoring anything else on the request, so the receiver's policy decides what it may do.
  - `agent-transport-webrtc` — `connectionApproval` asks the operator before a connection reaches the
    session, after every proof has run. Frames the peer sends meanwhile are held (bounded) and delivered
    only after a yes. A channel that closes first withdraws the question (the approval context carries
    an `AbortSignal`), and a later answer admits nothing. A first-pairing device is pinned for
    reconnect only once it is admitted.
  - `agent-command` — `/remote-control enable` and `revoke` from a connected surface are refused, and
    `status` never shows a connected surface the pairing link.
  - `agent-framework` — the `remote-control-enable` host action runs only for the operator's own
    command, whichever command asked for it.
  - `agent-cli` — every remote-control connection, a returning trusted device included, is put to the
    operator on the host terminal; without an interactive terminal it is refused.

- Updated dependencies [3038eb7]
- Updated dependencies [02b7452]
- Updated dependencies [ec5e477]
- Updated dependencies [b2e0afe]
- Updated dependencies [007fd90]
- Updated dependencies [18b52cc]
- Updated dependencies [9843fe6]
  - @robota-sdk/agent-core@3.0.0-beta.81
  - @robota-sdk/agent-tools@3.0.0-beta.81
  - @robota-sdk/agent-session@3.0.0-beta.81
  - @robota-sdk/agent-interface-session@3.0.0-beta.81
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.81
  - @robota-sdk/agent-interface-command@3.0.0-beta.81
  - @robota-sdk/agent-executor@3.0.0-beta.81
  - @robota-sdk/agent-interface-execution@3.0.0-beta.81
  - @robota-sdk/agent-interface-transport@3.0.0-beta.81
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.81
  - @robota-sdk/agent-file-authority@3.0.0-beta.81
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.81

## 3.0.0-beta.80

### Major Changes

- 9c19c50: `/fork [name] [--same-dir]` copies the live conversation into a background session.

  The session writes a copy of its own record under a fresh id — messages, system prompt, tool schemas
  and full history, and deliberately not the sandbox snapshot, goal, plan or branch — then spawns a
  background job carrying only `resumeSessionId`. The child restores that record itself, so no
  conversation crosses the child-process boundary and the worker start payload's key set is unchanged.
  The background panel gains an `attach` control that switches the terminal onto the forked session; it
  is a view switch, never a merge, and a missing record or a terminal task is refused with the task's
  own status.

  **`@robota-sdk/agent-framework` is `major` for one reason: `ICommandHostSessionAccess` gains a
  required member.** `forkSession({ name? })` is not optional, so an external implementation of that
  role port stops compiling until it adds the method. Every other change in this set is additive:

  - `agent-interface-execution` — `TExecutionControl` gains `'attach'`.
  - `agent-interface-command` — `TCommandUiIntent` gains `{ type: 'switch-session'; sessionId }`.
  - `agent-subagent-runner` — `ISubagentWorkerComposition` gains the optional `openSessionStore`, and
    the worker resumes a record when the job names one. A composition that registers no store and
    receives no `resumeSessionId` behaves exactly as before.
  - `agent-framework` also gains the fork-record builder, `SessionTurnMemory`, and
    `IAgentBackgroundTaskRequest.resumeSessionId?`; `loadSessionRecord` now returns
    `restoredSystemPrompt`, which makes a record field that was written and never read take effect on
    restore.
  - `agent-executor`, `agent-command`, `agent-transport-tui`, `agent-cli` — the spawn input, the
    `/fork` module and the attach control that carry it to the surface.

- 818f0c8: `createSession` and `ICreateSessionResult` are no longer exported from the package root.

  **Migration — `createSession`.** Use `InteractiveSession`, or `createAgentRuntime().createSession(IHeadlessSessionOptions)`, or `createQuery()`. It was the low-level assembly seam, not the intended session entry point; the session-creation route is unchanged for consumers already using one of those three.

  **Migration — `ICreateSessionResult`: there is none, and that is stated rather than glossed.** The package's `exports` map exposes only `.` and `./testing`, so the assembly barrel that still declares the type is unreachable from outside the package. A released consumer importing this type has no replacement path and must stop referring to it. What it _named_ is largely still reachable — its `session` field is a `Session`, which `@robota-sdk/agent-session` exports and which `InteractiveSession.getSession()` returns — so the loss is the aggregate type itself, not the things it described. This is the break the `major` bump declares.

  **Impact on published consumers differs between the two symbols, and the earlier draft of this note got it wrong.** Resolved against the published `3.0.0-beta.79` `dist/node/index.d.ts` (466 exported names), not against the source barrel:

  - `createSession` is **absent** from the published surface. It was root-exported on 2026-08-16, after the 2026-07-06 release, so no released consumer can be calling it.
  - `ICreateSessionResult` **is published** — root-exported since 2026-06-14 and present at the release commit. Removing it is a genuine break to the published type surface, which is what the `major` bump declares.

  Neither fact is the reason for the removal. `.agents/project-structure.md` § Forward-Provisioned Surface Rule bans consumer-count reasoning about a public surface at any count. The reason is that the surface does not fit the design — `ICreateSessionOptions` is a 60-field internal projection target, and the 2026-03-26 SDK scope redesign already decided this factory is internal. The published-surface facts are recorded so a consumer can tell which removal can affect them, not to justify either.

  `ICreateSessionOptions` remains exported: four packages read indexed-access types off it as the option SSOT, and it is this package's own type.

  Closes issue #2270's export half. Its no-opt-out half stays open against issue #2238 — this change does **not** make the unconditional executor seeding safe, and the SPEC deliberately declines to reinstate that argument even though the un-export makes it literally true again.

- 9368d00: Advisor escalation: the main model can consult a second model at the decision points it chooses.

  With an advisor configured (`--advisor <profile>[:<model>]`, or the `advisorModel` setting that
  `/advisor` saves; the flag wins), the session gets an `Advisor({ question? })` tool. The advisor reads
  the whole conversation — system prompt, messages, tool calls and results — serialized into one prompt
  and sent with `toolChoice: 'none'`, truncated from the front to fit its window with the system prompt
  kept, and declines when even that does not fit. Its answer comes back framed as guidance to verify;
  an empty or refusing answer reads as declined. Calls are limited to two per turn and a fixed number
  per session, parallel calls in one round share those limits, and a repeated question in the same
  turn returns the earlier answer. A request that was sent counts even when the provider failed (the
  decline is reported by class, never by its text); only a call declined before sending gives its slot
  back.

  Advisor usage, including in-process subagents', is recorded where each turn's usage is recorded —
  the persisted session history, under the advisor's own provider and model — so `/cost`, usage reports
  and resumed sessions include it. `/cost` now totals that history and prices each part on its own
  model, showing "mixed" when more than one model was priced.

  `/advisor <model>` and `/advisor off` change only where calls go, never the tool list, so the main
  model's prompt cache is not invalidated mid-session; the tool is added only when a session starts
  with an advisor. Sending history to a destination (provider type and endpoint host) the main model
  does not already use needs a one-time consent per destination, kept in the user settings file; a
  refusal is remembered for the session. The organization's `allowedProviders` applies, and
  `PRODUCT_DISABLE_ADVISOR=1` turns it off completely. In-process subagents inherit the advisor, bound
  to their own conversation; child-process subagents do not get it.

  **`@robota-sdk/agent-framework` is `major` for one reason: `ICommandHostSessionAccess` gains a
  required member,** `getSessionUsage()`, the session's persisted usage records. An external
  implementation of that role port stops compiling until it adds the method. The rest is additive.

  - `agent-session` — `formatConversationEntries`, the one text rendering of a conversation, now used
    by compaction too. It keeps tool calls and results, marks a user message a peer session sent
    (`user [from "peer:<id>"]`), and JSON-encodes every message onto one line so no content can forge
    another entry; compaction previously flattened all of this. `Session.getProvider()` returns the
    provider the session currently uses.
  - `agent-framework` — `AdvisorController`, `createAdvisorTool`, the advisor spec helpers, provider
    destinations (`describeProviderDestination`, `rememberProviderDestination`), `getSessionUsage` and
    `ISessionUsageRecord`, the `onUsageRecorded` session option, and the optional `advisor` command
    host adapter. Session assembly binds a host-supplied Advisor tool to the session holding it.
  - `agent-command` — the `/advisor` command module; `/cost` reads the session's persisted usage.
  - `agent-cli` — the `--advisor` flag, `advisorModel` setting, per-destination consent store and kill
    switch.
  - `agent-ui-terminal` — a usage line from another source (the advisor, a background task) names that
    source and leaves out the context window it does not have.
  - `agent-session-analytics` — personal usage counts an advisor call's tokens and cost toward its
    turn without counting it as a turn.

- f336838: One permission evaluation order for every caller. The interactive session, background tasks and
  subagents used to run two different resolvers, so the same call could be decided differently
  depending on who made it. They now share `evaluatePermission`, and a background policy only adds a
  ceiling, an ask-everything flag and the task's own lists to it:

  deny → caller ceiling → unevaluable deny (ask) → never-auto-approve set (ask) → ask-everything →
  bypassPermissions → allow → mode.

  - **`ask` rules.** `permissions.ask` patterns always ask, in every mode including
    `bypassPermissions`. They are matched per command like a deny rule, and are validated at
    construction alongside `allow` and `deny`.
  - **Never auto-approved, bypass included:** removing a critical path with `rm`/`rmdir` (the root, a
    top-level directory, home, the working directory or a parent), and a modify-class write into
    `.git`, `.__PRODUCT_DISPLAY_NAME__`, `.claude`, `.agents`, `.mcp.json`, `.gitconfig`, `.npmrc` or a shell rc file.
    Files inside an isolated worktree (`$PRODUCT_PROJECT_STATE_DIR/worktrees/<name>/…`) are ordinary files. With no
    approver attached, an ask is a denial.
  - **A ceiling is checked before bypass and before any ask.** A subagent's `inherit-allowlist` ceiling
    is now the parent's _effective_ rules, read live at spawn: settings, preset lists and command
    auto-allows. It used to be the raw settings file. An unevaluable deny under a policy now asks,
    like everywhere else, where it used to deny outright; with no approver it is still a denial.
  - **Settings layers union `permissions.allow`**, as they already did `deny`. A checked-in project
    file no longer silently discards the user's allow list.
  - **Print mode, `createQuery()` and headless sessions default to `default` mode**, not
    `bypassPermissions`. They have no approver, so a call that would ask is denied. Pass
    `--permission-mode` / `permissionMode: 'bypassPermissions'` explicitly for unattended runs.

  **Breaking:**
  - `@robota-sdk/agent-core` removes `resolvePermissionByPolicy` and `TPermissionPolicyDecision` in
    favour of `projectPermissionPolicy` plus `evaluatePermission`'s new `context` argument.
  - `@robota-sdk/agent-framework` changes the settings merge rule for `permissions.allow`, and the
    default permission mode of `createQuery()` and headless sessions.

- 807d161: **BREAKING — ARCH-010: the execution root is a required contract field, and the containment guard now fails closed.**

  The file-tool containment guard was fail-open: with no root configured it answered "allowed". A tool
  built with no `cwd` therefore had no boundary — measured, a `Read` constructed that way returned the
  contents of `/etc/hostname` — and the child-process subagent worker called `createDefaultTools()` with
  no argument at all, so subagents got exactly that. Three independent auditors found three different
  symptoms of this one missing field.

  **Removed — seven context-free tool singletons.** `readTool`, `writeTool`, `editTool`, `globTool`,
  `grepTool`, `shellTool`, `bashTool` are gone from `@robota-sdk/agent-tools`. A module-level instance is
  bound at import time and can carry no containment root, so after the guard was inverted they could only
  refuse everything.

  Migrate to the factory of the same name, passing the directory the tool is allowed to work in:

  ```ts
  // before
  import { readTool, globTool } from '@robota-sdk/agent-tools';
  const tools = [readTool, globTool];

  // after
  import { createReadTool, createGlobTool } from '@robota-sdk/agent-tools';
  const cwd = process.cwd(); // or the workspace this agent is scoped to
  const tools = [createReadTool({ cwd }), createGlobTool({ cwd })];
  ```

  `webFetchTool`, `webSearchTool` and `askUserQuestionTool` are unchanged — they touch no filesystem, so
  there is no root to contain them by.

  **`cwd` is now REQUIRED** on `ISandboxToolOptions`, `IContainedBuiltinToolOptions` (and everything
  extending them), `ICreateDefaultToolsOptions`, `ISessionOptions` and `ISubagentOptions`. The `= {}`
  default parameter was removed from every builtin factory — that default was the mechanism by which
  "forgot the root" was legal. `new Session({...})` without `cwd` no longer compiles, and also throws at
  construction, because a required field is only required to a TypeScript caller.

  **`Session` no longer reads `process.cwd()`.** It uses the root it was given, and `getCwd()` exposes it
  so a fork or subagent asks the session instead of re-deriving a root that can disagree with it.

  **Behavioural change even for callers that already passed a root**: a tool that somehow reaches the
  guard with no root now REFUSES with an explicit error ("no containment root is configured … this is an
  assembly bug, not a path problem") instead of allowing the access.

- e82215f: **ARCH-011: replace the ambiguous transport lifecycle stub with executable conformance.**

  `ITransportAdapter` now requires a frozen `service | runner` lifecycle descriptor. `start()` resolves
  at the concrete transport's documented readiness boundary; start before attach and repeated active
  start reject a stable lifecycle error, repeated stop is safe, and stopped adapters can reattach and
  restart.

  Runner adapters launch separately and expose a typed terminal outcome through
  `waitForCompletion()`. The registry accepts base adapters, rejects duplicate names, keeps
  configuration as an optional capability, returns complete ordered records whose pending slots become
  registry-owned `abandoned` outcomes on stop/rollback, and exposes a real-runner-only first-failure
  wait. It serializes startup/stop, rejects active restart before mutation, and reverses partial startup
  from the currently failing adapter with typed safe rollback details. Runtime host and serve mode
  propagate real nonzero runner results without treating normal shutdown abandonment as failure.

  HTTP, MCP, both WebSocket adapters, WebRTC, and headless invoke one shared public conformance kit.
  The former `TuiTransport` export is removed because it ignored the attached session; use `renderApp`
  or `TuiInteractionChannel`, which honestly own their session lifecycle.

- 52b7346: **BREAKING — ARCH-012: three `IInteractiveSession` members become required, and the conformant test double moves.**

  `isInitialized`, `getPendingCount` and `getActiveDriverId` were OPTIONAL. A consumer reading
  `session.getActiveDriverId?.() ?? undefined` received the same `undefined` for two unrelated
  situations — the host attributes turns and none is active, and the host cannot attribute turns at all
  — with no error, no log, and nothing to tell them apart. The second loses every co-drive attribution
  silently.

  **Any implementation of `IInteractiveSession` must now provide all three.** `null` from
  `getActiveDriverId()` means exactly one thing: nobody is driving.

  ```ts
  // before — a host could simply omit these
  class MySession implements IInteractiveSession {
    submit(/* … */) {
      /* … */
    }
  }

  // after
  class MySession implements IInteractiveSession {
    readonly isInitialized = true;
    getPendingCount(): number {
      return this.queue.length;
    }
    getActiveDriverId(): TDriverId | null {
      return this.activeDriver ?? null;
    }
    submit(/* … */) {
      /* … */
    }
  }
  ```

  **`createTestInteractiveSession` moved** from `@robota-sdk/agent-framework` (its `./testing` subpath)
  to `@robota-sdk/agent-interface-transport/testing`, beside the contract it doubles. It is **not**
  re-exported from the old location: pass-through re-exports of another package's symbols are banned in
  this repo, and the old export had no in-repo consumers — every transport package sits below
  `agent-framework` and could never import it, which is why 41 hand-rolled partials existed instead.

  ```ts
  // before
  import { createTestInteractiveSession } from '@robota-sdk/agent-framework/testing';
  // after
  import { createTestInteractiveSession } from '@robota-sdk/agent-interface-transport/testing';
  ```

- 2ebff01: Remove the obsolete session-level permission and ask callback options and the stale
  `permission-resolved` display event. Prompt requests now settle exclusively through the canonical
  request events and session resolution methods, while leaf adapters fail closed when callbacks reject.
- 2d3b2c0: Remove pass-through exports for agent-core environment-reference helpers and agent-session session-id
  guards. Import `formatEnvReference`, `hasUsableSecretReference`, `isEnvReference`, and
  `resolveEnvReference` from `@robota-sdk/agent-core`, and import `assertSafeSessionId` and
  `isSafeSessionId` from `@robota-sdk/agent-session`.
- 2d3b2c0: ARCH-024 replaces framework knowledge of command-owner ids with optional, owner-declared semantic
  roles. `ISystemCommand` can declare `skillActivation`, `contextReduction`, or `subagentSpawn`;
  `SystemCommandExecutor` exposes the selected role projection and rejects duplicate owners with the
  typed `DuplicateSystemCommandSemanticRoleError`, atomically across construction, registration, and
  replacement.

  This is a beta-line breaking contract correction: unannotated commands named `skills`, `compact`, or
  `agent` no longer receive special framework behavior. `@robota-sdk/agent-command` now declares the
  roles on its shipped skills, compact, and agent commands.

- 3a8876b: ARCH-029: decompose the command host into role ports

  `ICommandHostContext`, `ICommandSessionRuntime` and `IAgentJobHostContext` are now empty `extends`
  aggregates over 26 named role ports, so a command declares only the capability it uses. A role port
  is a supertype of the aggregate, so narrowing a declared parameter still satisfies
  `ISystemCommand.execute` by contravariance.

  All 79 members are preserved (46 + 18 + 15) with the declaration kind unchanged, so implementors and
  callers stay source-compatible.

  **Breaking:** every role-port member is now required except the adapter bag, whose contents are
  genuinely variational. 38 members went from optional to required. A host that previously omitted a
  member must now provide one — including `validateCurrentSessionReplayLog`, which was an override
  with a framework-computed default and no implementor. `createTestCommandHost`,
  `createTestAgentJobHost` and `createTestSessionRuntime` are published from
  `@robota-sdk/agent-framework/testing` as conformant, cast-free doubles for exactly this.

  Also removed: the `clearConversationHistory` fallback that reached past the host into
  `getSession().clearHistory()`. Those were never the same operation — the host path also broadcasts
  `history_cleared` to every attached surface, so a fallback clear left other surfaces still showing
  the transcript.

- 4772067: **BREAKING — ARCH-031: the subagent seam is derived from its transport SSOT instead of copied.**

  One field family — what a subagent job IS — was declared three times as independent shapes and carried
  between them by six hand-written object literals that nothing checked for totality. A field added to
  either side had to be hand-copied at every hop, and a miss compiled clean as a silent no-op. TYPE-003
  named this cause and derived one hop; the next two changes each dropped a field at a hop it had skipped
  (CORE-025's permission policy, and ANALYTICS-001's `usage`, dropped in the very commit that added it).

  ```ts
  // now, in @robota-sdk/agent-interface-transport
  export type ISubagentSpawnRequest = Omit<IAgentBackgroundTaskRequest, 'kind'>;
  export type ISubagentJobResult = Omit<IBackgroundTaskResult, 'kind' | 'exitCode' | 'signalCode'>;
  ```

  All four projections collapse to spreads. `parentTaskId` and `providerProfile` now reach the runner
  because they exist on the source, not because someone remembered them.

  **Per package, classified against each barrel:**

  - **`agent-executor` (major)** — the barrel loses `ISubagentSpawnRequest` and `ISubagentJobResult` (they
    moved to their owner; re-publishing them here would be a pass-through re-export). `ISubagentJobStart`
    and `ISubagentJobHandle` rename `jobId` → `taskId`, `ISubagentJobStart` gains `worktree?`, and
    `ISubagentWorktreePrepareRequest` renames `jobId` → `taskId`.
  - **`agent-framework` (major)** — the barrel loses eleven type-only re-exports of `agent-executor`-owned
    types. They carried zero runtime values, so they bought none of the assembly convenience a runtime
    facade exists for, while making one field family look like it had three owners. Separately,
    `ISpawnAgentTaskRequest.permissionPolicy` goes optional → **required**.
  - **`agent-subagent-runner` (major)** — `ISubagentWorkerStartPayload` renames `jobId` → `taskId` and gains
    `worktree?`. This package is not in the item's declared `area:`; the audit that caught it is the reason
    it is here.
  - **`agent-interface-transport` (minor)** — two new barrel exports; nothing removed or renamed.
  - **`agent-core` (minor)** — **two** new barrel exports. `DEFAULT_BACKGROUND_PERMISSION_POLICY` is the
    intended one; collapsing the hand-listed permissions block to `export *` also surfaced
    `clearRegisteredToolArgumentKeys`, which the old list had omitted. It is documented as public rather
    than re-narrowed — a barrel that cannot fall out of step with its owner is the point of the collapse.
    Nothing was removed: all nine previously-listed permission types remain on the barrel.
  - **`agent-cli` (patch)** — migrated as the only in-repo implementer of `ISubagentWorktreeAdapter`; no
    barrel change.

  **`permissionPolicy` is now required at the spawn boundary**, and its default is one exported constant
  owned by the permission SSOT. It was previously applied as `?? 'inherit-allowlist'` in the middle of a
  projection, in **two** packages independently, with nothing keeping them equal — a security-relevant value
  whose default was declared twice. Every spawn site now states its own policy.

  **The worktree identity moved to the runner envelope.** It is runner-produced — the worktree does not
  exist when a caller builds a request — so it rides on `ISubagentJobStart.worktree` and crosses the IPC
  boundary there. The runner no longer also rewrites `request.cwd`, which had given ARCH-010's execution-root
  rule two carriers that could disagree. `branchName` **relocated rather than being deleted**: it has no
  reader in this repository today, and for a library that is not a reason to drop a legitimate contract.

  **Renames are consistent across the SPI** (`type` → `agentType`, `jobId` → `taskId`) rather than applied to
  one shape, which would have left two names for one identifier in a single file. The IPC validator's
  string-literal keys are now typed against the contract, so the next rename is a compile error instead of a
  runtime rejection of every start payload.

- 7b85767: ARCH-035 — the default tool set becomes a composition leaf.

  **New package: `@robota-sdk/agent-tool-defaults`.** It owns `createDefaultTools` and
  `ICreateDefaultToolsOptions`, including the adapter gating that adds `CodebaseRetrieval` when a
  `retrievalAdapter` is supplied and the Computer tools when a `computerDriver` is.

  **Breaking for `@robota-sdk/agent-framework`:** `createDefaultTools` and `ICreateDefaultToolsOptions`
  are no longer exported from it. Import them from `@robota-sdk/agent-tool-defaults`. The packages are
  pre-release and this repo keeps no compatibility shims, so they are moved rather than deprecated.

  **Also breaking:** the internal `createSession` assembly factory is now `async`. This does NOT affect
  `IAgentRuntime.createSession`, which stays synchronous — it does not call that factory, and a
  verification scenario now asserts that explicitly, because propagating async through it would break
  every consumer that builds a session without supplying `defaultTools`.

  **Zero-config behaviour is unchanged**, deliberately. `createQuery` and the headless runtime have no
  `defaultTools` seam, so a session built without one still receives the built-in tool tier —
  `agent-framework` reaches the new leaf through a dynamic `import()`. An earlier revision of this work
  proposed deleting the tier outright and was rejected on measurement: two published surfaces cannot
  express the alternative, and the failure mode was a silently toolless agent behind a green typecheck.

  **Why the move matters.** `agent-subagent-runner` legitimately depends on `agent-framework`, so while
  the aggregator sat on that barrel a neutral runner could compose the product's tool surface with only
  a scan in the way. It has no manifest edge to the new leaf, so that import does not resolve there at
  all — the guarantee is carried by the type system now, mirroring what `@robota-sdk/agent-provider-defaults`
  already does on the provider axis.

  `@robota-sdk/pack-coding` is a patch: it consumes the leaf instead of rebuilding the same list by
  hand. Its contributed tool surface is unchanged — verified from the published tarballs.

- 64ba748: **BREAKING — ARCH-042: project filesystem access is now an explicit, host-issued authority instead of an ambient consequence of `cwd`.**

  `@robota-sdk/agent-framework` adds `WorkspaceTrustService` and the opaque
  `IWorkspaceProjectAuthority`, plus bounded reader, settings-writer, state-storage, and mutation
  facets. Public session, settings, context, checkpoint, memory, contribution, query, and replay
  contracts consume those facets. A caller that does not supply `projectAccess` is deliberately
  restricted to user-owned host state and receives no project filesystem capability.

  The framework removes or renames ambient Node/project exports. Migrate `checkSettingsFile` to
  `checkNodeHostSettingsFile`, `readMergedProviderSettingsFromPaths` to
  `readMergedProviderSettingsFromSources`, `resolveProviderSettingsWriteTargetPath` to
  `resolveProviderSettingsWriteTarget`, `FileSystemMemoryStore` / `createFileSystemMemoryStore` to
  `WorkspaceMemoryStore` / `createWorkspaceMemoryStore`, and `PluginSettingsStore` to
  `NodeHostPluginSettingsStore`. Host-only git helpers now carry the `FromNodeHost` suffix.
  `projectPaths`, `resolveSettingsPathForScope`, and `getProviderSettingsPaths` are removed; project
  consumers must use the authority facets rather than recover absolute paths.

  `@robota-sdk/agent-session` renames the Node filesystem implementation `SessionStore` to
  `NodeSessionStore` and adds explicit session-log/external-payload source and sink ports. Session
  replay no longer resolves external payload files from an ambient directory.

  `@robota-sdk/agent-interface-transport` changes `ISkillExecutionPort.loadCommands(cwd, home?)` to
  the authority-bound `loadCommands()` and removes the optional absolute-path leak
  `IInteractiveSessionStore.getFilePath`. `@robota-sdk/agent-command` consequently replaces the
  `cwd` option of `createSkillsCommandModule` with required `contributionSources`; default command
  composition accepts explicit contribution sources and discovers no project skills when none are
  provided.

  `@robota-sdk/agent-cli`, `@robota-sdk/agent-transport`, and
  `@robota-sdk/agent-transport-tui` thread the trusted-or-restricted project decision through every
  session surface. Embedded callers that need project settings, state, context, skills, checkpoints,
  or mutation must mint access through `WorkspaceTrustService` and pass the returned
  `projectAccess` (and a separately approved mutation/settings facet where required). Omitting it is
  still type-compatible but is behaviorally breaking: the surface now fails closed instead of
  reading or writing the current directory.

- fe48835: Honor skill model selection in forked child sessions. Skill metadata that specifies a model now requires `context: fork` instead of silently ignoring the model during ordinary execution. Startup errors for configured hooks without executors now identify their settings and enabled plugin sources.
- 1e40b5b: Move handoff source/destination orchestration and its contract from agent-framework to the session-mobility owner. Import `HandoffSource`, `HandoffDestination`, and their option types from `@robota-sdk/agent-interface-session-mobility`. Mobility now applies offer and authority decisions directly, while the CLI supplies wire effects and the session-record decoder. A successful offer no longer returns a mutable authority transaction.
- 8865acf: The framework now defaults to neutral model-facing identifiers: projected command tools use
  `command_` and attached file content uses `<file_references>`. This changes the default output of
  `MODEL_COMMAND_TOOL_PREFIX`, `createProviderSafeModelCommandToolName`,
  `createModelCommandToolProjection`, and `buildPromptWithFileReferences` for SDK consumers.

  To preserve the previous identifiers, pass `modelCommandToolPrefix: '__PRODUCT_MODEL_TOOL_PREFIX__'` and
  `promptFileReferenceTag: 'PRODUCT_file_references'` in session options, or pass those values to
  the projection and prompt-format helpers. The __PRODUCT_DISPLAY_NAME__ product profile supplies both values, so
  the __PRODUCT_DISPLAY_NAME__ CLI keeps its existing model tool names and prompt enclosure.

- 5134b3b: **BREAKING — RUNTIME-003 P2: `submit` hands back the submission's identity, so an answer belongs to
  the caller who asked for it.**

  `submit` returned nothing, so a caller that needed to know when ITS turn ended had only the
  session-global `complete` / `interrupted` / `error` events — which say that A turn ended and never
  which one. The MCP adapter did exactly that, and the result was measurable: a session runs one turn
  at a time and queues the rest, so two concurrent `submit` calls did not run concurrently. The second
  waited and then took the RUNNING turn's response as its own answer. Both callers were told about one
  turn; neither was told which.

  `submit` now returns an `ITurnHandle` — `{ turnId, completed }`. The id is minted when the submission
  is ACCEPTED and kept if it waits in the queue, so one submission is one identity from end to end.

  `completed` always settles, and that is the part that took the work. A queued submission is not
  promised a turn: the co-drive queue coalesces a same-driver input into the one behind it, drops at
  capacity, and discards everything when cleared. A handle that settled only for submissions that ran
  would leave the rest waiting forever — a worse failure than the ambiguity it replaces — so each of
  those rejects with a typed `TurnNotRunError` naming which happened (`coalesced`, `dropped`,
  `cancelled` — shutdown clears the queue through the same path, so it reports as cancelled).

  **Migration.** A caller that ignores the return value is unaffected: `await session.submit(...)`
  still means what it did, and the direct path still resolves only when the turn is over. An
  IMPLEMENTER of `IInteractiveSession` must now return a handle:

  ```ts
  // before
  async submit(input: string): Promise<void> {
    await runTurn(input);
  }

  // after
  async submit(input: string): Promise<ITurnHandle> {
    const turnId = crypto.randomUUID();
    return { turnId, completed: runTurn(input) };
  }
  ```

  `createTestInteractiveSession` already returns a conforming handle, so a double built on it needs no
  change.

  One thing this deliberately does NOT do: DAG run advancement (P3) stays with DAG-001.

  An earlier draft of this note claimed the HTTP route's documented TOCTOU had been measured and was
  not reachable. That was wrong, and it is corrected here rather than left for a reader to trip over.
  The probe behind it used a `submit` stub with no suspension point, so it could not exhibit the race
  it was written to rule out; the real `submit` opens with `await ensureInitialized()`. The race is
  real and is fixed in its own change (#1656), where the route CLAIMS the turn instead of asking
  whether one is running.

- 1f57e7f: **BREAKING — RUNTIME-006: align the exported concrete `InteractiveSession.submit` options with the
  transport-owned `IInteractiveSession` contract.**

  The concrete class no longer exposes framework-internal turn metadata through its fourth argument;
  public callers may pass only `ISubmitOptions` (`driverId`). New public and internal submissions
  always mint a fresh turn identity. An already accepted queued submission now resumes through a
  private required-identity path instead of re-entering public `submit`, so runtime extra properties
  cannot select or reuse another turn's identity.

  Queued entries, execution, and every settle/fail/refuse operation now require `turnId`. The former
  undefined no-op guards and the alternate settler lookup seam are removed, preserving the contract
  that every accepted handle settles for its own turn or typed refusal.

- db5c439: Framework query, runtime, interactive, and headless session creation now pass through one validated `SessionRecipe` constructor seam. Standard interactive options require provider and working directory; wrapping a host-owned session remains an explicit recipe mode, and test doubles use the package's `/testing` entry.
- 4a01a87: Use the shared strict frontmatter decoder for skill, command, bundle plugin, and agent discovery. Reject malformed authority metadata with source diagnostics, preserve plugin invocation restrictions, and reject invalid agent limits before registration.

  Remove the permissive public `parseFrontmatter` export as a breaking API change. Discovery sources now own validation; no compatibility parser is retained. The test-session harness accepts explicit project authority for trusted contribution fixtures.

- 242a644: Require versioned, event-decoded session replay logs. Reject unknown, malformed, and unsupported
  entries instead of dropping them or inventing message fields. Replay-only session loads and lists
  report damaged logs explicitly. Legacy unversioned JSONL is not accepted; snapshot encoding remains
  unchanged. Persisted logs now use schema version 1, and all replay entry points share the session-owned
  decoder and preserve sidecar integrity failures.

### Minor Changes

- d4189b9: The rest of the per-server MCP OAuth lifecycle: signing in to a server without a local browser,
  signing out of it with token revocation, and each server's sign-in state in `/mcp`.

  - **`__PRODUCT_CLI_NAME__ mcp login <name> --no-browser`** prints the authorization URL and reads the redirect URL
    the user pastes back (not echoed). `runMCPOAuthLogin` takes `readRedirect` for this; nothing
    listens on the redirect URI then. The pasted URL is held to the loopback listener's rules through
    `createPastedRedirectAcceptor`: it must be the registered redirect URI (same origin and path, no
    user info), carry the sign-in's `state` (compared in constant time), and is accepted once; an
    error redirect is `authorization-denied` without its `error_description`, and the RFC 9207 `iss`
    check applies as before. `openBrowser` now also receives the redirect URI. `readRedirect` gets a
    signal that aborts on cancel or at `callbackTimeoutMs` (5 minutes by default, as for the loopback
    listener); a paste longer than the prompt accepts fails as `redirect-too-long`.
  - **Signing out** (`runMCPOAuthLogout`; `__PRODUCT_CLI_NAME__ mcp logout <name>`; `/mcp logout <serverId>`):
    deletes the stored credential under the refresh lock, then revokes the refresh token and the
    access token (RFC 7009) when the stored issuer advertises `revocation_endpoint`. Revocation is a
    POST through the egress policy that never follows a redirect and is byte-bounded; it authenticates
    the client by `revocation_endpoint_auth_methods_supported` when advertised, otherwise the way its
    refresh does. The local delete always happens. Each token's outcome is reported in `tokens`, and
    overall as `revoked`, `partial`, `unsupported`, `failed` or `not-attempted`, with fixed reasons
    only (new: `revocation-failed`, and `token-type-not-revocable` for RFC 7009
    `unsupported_token_type`). `/mcp logout` also makes the session's authenticator drop the token it
    holds (`IMCPOAuthAuthenticator.forget`).
  - **Sign-in state:** `readMCPOAuthCredentialState` answers `signed-in`, `expired-refreshable`,
    `sign-in-required` or `signed-out` — never anything token-derived. `/mcp` shows it for every
    OAuth server; a server this session was told needs a sign-in reads `sign-in-required`.
    `ICommandMCPActivationAdapter` gains optional `oauthStatus` and `oauthLogout`
    (`ICommandMCPOAuthStatus`, `ICommandMCPOAuthLogoutResult`).
  - **No in-session sign-in:** signing in stays `__PRODUCT_CLI_NAME__ mcp login <server>` in a terminal, since it
    needs the terminal (browser, pasted redirect, hidden secret prompt) a running session owns. `/mcp`
    names that command for a server that needs a sign-in, as does the session's sign-in notice; the
    server name is shown there only when it is safe to paste into any shell — a plain token not
    starting with `-` or `=` — and is otherwise replaced by `<server>` (`shellArgumentForDisplay` in
    `agent-core`; nothing is quoted, since quoting rules differ between shells). Server names in OAuth
    notices have control and format characters escaped.
  - **Refresh hardening:** on `invalid_grant`, the store is read again under the lock; a refresh token
    another holder rotated in meanwhile is kept (and used when still valid) instead of being deleted.
    The expiry skew is capped at half the token's lifetime, so a short-lived token is not refreshed on
    every request; credentials now record `issuedAt` for this.

- 4078a72: Model fallback chain. `--fallback-model a,b` (or the `fallbackModel` settings array; the flag wins) names up to three models a turn moves to when its model is overloaded, unavailable or failing on the server. An entry is a provider profile, `profile:model`, a bare model on the primary's provider, or `default`. The move happens only before any output has streamed, lasts for the current turn, and is shown as a system note; entries that cannot be built are passed over and entries outside the organization's `allowedProviders` are dropped with a notice. `FallbackProvider` in agent-framework implements it over the session's provider; `IChatOptions` gains `executionId`, `onModelFallback` and `preserveContextWindow`, `IAIProvider` gains optional `resolveModelRoute`, and the execution loop emits a `provider_fallback` event and attributes requests, call observations, committed replies, the response cache and usage to the model that answered. A turn that ran on more than one model records per-model `modelShares` on its usage observation, which personal usage reports split by model and provider. A `/provider` switch keeps the chain, read again for the new primary.
- af2f2ad: `/cd <directory>` continues the conversation in another directory.

  - **A move is a new session in the target directory.** In the TUI, __PRODUCT_DISPLAY_NAME__ saves a copy of the
    conversation where the target's session store will find it, ends the current run through its
    normal end-of-life flow, and starts again in the target directory resuming that copy. The target's
    settings, trust decision, tools, skills and `AGENTS.md` apply, exactly as if __PRODUCT_DISPLAY_NAME__ had been
    launched there. The process boundary makes the move atomic, so no tool call can straddle it.
  - **The system prompt is kept as recorded**, so a provider's prompt cache survives. One appended
    `<workspace-move>` message tells the model the new directory, and which project instructions now
    apply.
  - **Refused** while a turn is running or a background task is still running, for a missing directory
    or the current one, and for a target a `Cd(...)` deny rule names.
  - **Access never widens:** a restricted session stays restricted after a move, and a trusted session
    takes the target's own trust decision.
  - New contracts: the `workspace-move` host action, `ICommandWorkspaceAdapter` /
    `IWorkspaceMoveRequest`, `InteractiveSession.moveWorkspace`, and the `workspaceMovedFrom` session
    option. The CLI's `--moved-from` and `--restricted-workspace` flags are internal.

- 34e50f0: A new permission mode, `auto`, lets a model classifier approve or block what would otherwise prompt.

  - **What it decides:**
    - Reads and in-workspace edits run as in `acceptEdits`.
    - Commands and other calls the mode leaves open go to the classifier, a side call to the
      session's own model. It sees the call, the working directory and the git remotes, never the
      conversation.
    - A block reaches the model with its reason, so it can take another route.
  - **What still reaches a person, or is refused:**
    - Deny rules and background ceilings apply first.
    - `ask` rules, critical removals and protected paths ask a person.
    - After 3 refusals in a row (blocks, or no usable verdict), or 20 blocks in the session, the
      mode asks a person until one approves.
      With no one to ask, the call is denied.
  - **Allow rules:** in `auto` mode, allow rules that approve any command are set aside while the
    mode is on. Examples are `Bash(*)`, an interpreter (`Bash(python *)`), a package runner
    (`Bash(npm run *)`, `Bash(pnpm exec *)`), `Agent`, `ExecuteCommand` or `Computer`. Narrow
    rules still apply.
  - **Retry:** `/permissions` lists classifier blocks. `/permissions retry <n>` lets that exact call
    run once, unjudged, when the model tries it again.
  - **Turning it on and off:**
    - `--permission-mode auto`, `/mode auto` or `/permissions auto`.
    - An organization turns it off with `disableAutoMode` in the org policy.
  - **New contracts:**
    - `TPermissionMode` gains `'auto'`.
    - `allowRulesForAutoMode` and `isBroadExecutionAllowRule`.
    - `IPermissionClassifier` and `AutoModeGate`.
    - The `permissionClassifier` session option.
    - `Session.retryPermissionDenial`, and `retryDenial` on the permission-mode adapter.
    - The `'classifier'` denial reason.
    - `createModelPermissionClassifier`.
    - The `disableAutoMode` option on `createSession` and `IOrgPolicy`.

- 722e88a: Shell commands can run in an OS-level sandbox: bubblewrap on Linux and WSL2, Seatbelt on macOS.

  - **Confinement:** covers the command and every process it starts.
    - Writes are limited to the working directory, the temporary directories and
      `sandbox.filesystem.allowWrite`.
    - Agent, git-hook, MCP and shell configuration inside the workspace stays read-only.
    - `sandbox.filesystem.denyRead` hides paths from the command.
    - The network is on or off (`sandbox.network.enabled`).
  - **Modes:** `/sandbox` switches between `auto-allow`, `regular` and `off` for the next command and
    saves the choice.
    - In `auto-allow` (`sandbox.autoAllowBashIfSandboxed`), a confined command runs without a prompt
      in `default` and `acceptEdits`.
    - Deny rules, ask rules, critical removals and plan mode still apply first.
  - **Exclusions:** `sandbox.excludedCommands` run unconfined, through the ordinary permission path.
  - **When the sandbox cannot run:** a missing or unusable backend is reported at startup, in
    `__PRODUCT_CLI_NAME__ doctor` and in `/sandbox`, and commands then run unconfined.
    `sandbox.failIfUnavailable` refuses to start instead.
  - **New contracts:**
    - `OsSandboxClient`, `detectOsSandbox`, `bubblewrapArguments`, `seatbeltProfile`.
    - `ISandboxClient.wrapCommand` and `autoApproves`.
    - `IPermissionEvaluationContext.sandboxAutoApproved`.
    - The `commandSandbox` session option.
    - The `sandbox` settings key and the `sandbox` command host adapter.

- a5cc36e: `/permissions` shows the rules the session enforces and the calls it refused.

  - **Rules by source:** each allow, deny and ask rule the gate reads is listed under the settings file
    that declares it. Rules added by a CLI flag, a preset or a command are listed under "this session".
    A rule a settings file declares but the session does not enforce is not shown.
  - **Recent denials:** the latest refused calls, most recent first, with the reason: a rule or the
    mode, the user declining, or no one available to approve.
  - New contracts: `Session.getRecentPermissionDenials()`, `PermissionEnforcer.getRecentDenials()`,
    `IPermissionDenial`, the `permissionRules` host adapter (`createSettingsPermissionRulesAdapter`),
    and `getPermissionRules` / `listRecentDenials` on `ICommandPermissionModeAdapter`. Settings
    provenance now covers `permissions.ask`.

- b70fa3d: `__PRODUCT_CLI_NAME__ --safe-mode` starts a session with every customization off, to rule one out in one run.

  - **Off:** project and user instruction files, skills, custom commands, agent definitions, output
    styles, external presets, plugins, hooks from every settings layer, and MCP servers.
  - **Unchanged:** provider, model, built-in tools and permissions work as usual. Nothing on disk
    changes.
  - **Project access:** the project starts Restricted whatever its trust decision, so safe mode also
    runs in print and serve mode.
  - **Notice:** a line at startup says that safe mode is on.
  - **Embedders:** `startCli({ safeMode: true })` does the same as the flag.
  - **New framework option:** `skipConfiguredHooks` on interactive and headless sessions, also
    carried by the TUI and serve session options.

- 2711ec6: One broken skill or agent file no longer stops the session.

  Skill, command and agent definitions are shared with other hosts through `.claude`, and those hosts
  define fields of their own. The frontmatter decoder now validates only the fields __PRODUCT_DISPLAY_NAME__ owns and
  ignores the rest (nested `metadata` entries included); a malformed value of an owned field is still
  refused. A refused file is skipped with a single warning and still claims its name, so a
  lower-priority definition cannot stand in for it. An empty `argument-hint` reads as no hint. When
  initialization does fail, the session reports the cause to readiness probes instead of "not
  initialized", so the terminal shows the reason at once rather than a 15-second timeout.

  The terminal also stops printing type names for message-less telemetry records, keeps its own notices
  in place across a history sync so the following answer is not skipped, and CLI diagnostics print
  their context instead of `[object Object]`, through the console so Ink renders them above the frame.

- 4dd45cc: `/peers` shows how each other local session's workspace relates to this one's: `same worktree`,
  `same repo`, `different repo`, or `workspace unknown`.

  A session now publishes a workspace claim with its rendezvous entry — the root commits reachable
  from HEAD, a SHA-256 of its normalized `origin` URL (never the URL itself), and the real path of its
  worktree — and re-reads it as it runs, so a first commit or a checkout does not leave it stale. The
  reader does not take the claim as written: it reads git at the claimed path itself, and a claim whose
  contents disagree is shown as `workspace claim mismatched, not believed` and relates to nothing. Those
  git reads are local-only and asynchronous, run only for the view that shows the relation (and for
  the sender of an incoming peer message), and are cached per announcement. The relation also reaches
  the peer-turn origin, computed by the receiver; a relation the sender put on the wire is discarded,
  and the admission never carries it.

  The relation is display and routing information only and is never an authorization input.

  Additive: `agent-interface-session-mobility` exports `TWorkspaceRelation` and gains the optional
  `IPeerOrigin.workspaceRelation`; `agent-framework`'s `ILocalPeerSummary` gains the optional
  `workspaceRelation` and `workspaceClaim`, and `ICommandLocalPeersAdapter` the optional
  `listWithWorkspace()`.

- 4c5148e: ARCH-005 Stage S2 — `__PRODUCT_CLI_NAME__` is now expressed as an `IProductProfile` and assembled by `assembleProduct`;
  the hand-wired composition root in `agent-cli` is gone.

  - **`@robota-sdk/agent-product`** — provider construction returns IN-KERNEL. `assembleProduct` builds the
    provider from `providerDefinitions` + the shell's already-resolved `providerSettings` via agent-core's
    pure `createProviderFromConfig`; `provider` is now an OPTIONAL injected override. Both are optional, so a
    Mode A profile can carry only `providerDefinitions`. The fold stays pure and IO-free — every
    settings/env/file read still happens in the shell. Adds `IAssembledProduct.buildRuntimeOptions`, the pure
    overlay `buildRuntime` delegates through, and `IAssembledProduct.providerDefinitions`.
    **Breaking for pre-release consumers:** `IProductProfile.providerDefinitions` is now required and
    `IProductProfile.provider` / `IAssembledProduct.provider` are now optional.
  - **`@robota-sdk/agent-framework`** — a scoped, additive session seam: `agentDefinitions` on
    `TInteractiveSessionOptions` / `ICreateSessionOptions`, composed into the built-in agent tier ahead of
    `BUILT_IN_AGENTS`, so capability-pack subagents actually reach the runtime. Precedence: discovered
    project/user definitions > injected > built-in. `AgentDefinitionLoader` now dedupes within that tier
    (first wins). Absent ⇒ unchanged behavior.
  - **`@robota-sdk/agent-transport` / `@robota-sdk/agent-transport-tui`** — forward the optional
    `agentDefinitions` through the headless and TUI channels so every __PRODUCT_DISPLAY_NAME__ surface carries the seam.
  - **`@robota-sdk/agent-cli`** — `__PRODUCT_CLI_NAME__`'s identity (branding, provider surface, presets,
    `packs: [codingPack]`, base command modules, injected transports/runners/subagent factory) is declared as
    data in a product profile and folded by `assembleProduct`. The coding command modules (`/shell`,
    `/editor`) now come from `pack-coding` rather than the base set, so the pack is load-bearing. What remains
    in the CLI is product-shell only: arg parsing, settings/file IO, terminal notices, first-run/init/
    `--configure`, memory + session-resume UX, and print/serve/TUI mode dispatch.

  End-user `__PRODUCT_CLI_NAME__` behavior is unchanged in substance — the assembled command-module set, provider surface,
  tool set, subagent roster, and preset resolution all match the pre-change assembly — with one accepted
  cosmetic delta: `/shell` and `/editor` now appear at the END of `/help` output and of the slash-command
  autocomplete popup rather than mid-list, because they arrive from `pack-coding` and both surfaces render in
  module-insertion order. Same commands, same behavior, different position.

- 37af5dc: ARCH-006 + ARCH-007 — the capability-pack TOOL axis reaches parity with the command and subagent axes,
  and `__PRODUCT_CLI_NAME__` consumes the composition kernel's RUNTIME SEAM instead of only its materials.

  - **`@robota-sdk/agent-framework` (ARCH-006)** — the default tool set is no longer hard-coded.
    `createSession` accepts `defaultTools`, which REPLACES the `createDefaultTools()` tier (`[]` suppresses
    it entirely) — the tool-axis mirror of NEUT-003's `builtInAgents` seam for subagents. The assembled
    list `defaultTools ⊕ additionalTools ⊕ goalTool` is now **deduplicated by tool name, first occurrence
    wins**, the same rule `AgentDefinitionLoader` applies within the subagent built-in tier. So a
    contributed tool with a NEW name is additive, a contributed tool that mirrors a framework default is
    deduped rather than listed twice, and a product can hand its whole tool surface to its capability
    packs. A name collision keeps the framework default and drops the contribution: the default tier is
    built WITH the session context (`cwd` supplies `agent-tools`' working-directory path guard, plus the
    sandbox client and retrieval adapter) and an already-constructed contribution carries none of it, so
    replacement is expressible only through the explicit `defaultTools` seam — never as a side effect of a
    collision. The edit-checkpoint wrap now covers the assembled set, so a pack-contributed `Write`/`Edit`
    is checkpointed too. Option threaded through `ICreateSessionOptions` / `IInitOptions` /
    `IInteractiveSessionStandardOptions`. Absent `defaultTools` and absent a duplicate name, every existing
    path is byte-identical.
  - **`@robota-sdk/agent-product` (ARCH-007)** — `buildRuntimeOptions` no longer overwrites a
    caller-supplied `commandModules`. A shell that has already narrowed the merged `base ⊕ packs` superset
    (as `__PRODUCT_CLI_NAME__` does with its preset's enabled/disabled delta) keeps that selection; the assembled set is
    overlaid only when the caller left it unset — the same rule `permissionMode` already followed.
  - **`@robota-sdk/agent-cli` (ARCH-007)** — `startCli` now routes through
    `product.buildRuntimeOptions(...)`. The shell resolves its own session inputs and the kernel lays the
    product-owned materials on top: the packs' tools (`additionalTools`), the packs' subagents
    (`agentDefinitions`), and the default preset's permission posture when `--permission-mode` left it
    unset. The hand-threaded `product.subagents` path and the three per-surface
    `args.permissionMode ?? resolvedPreset.permissionMode` expressions are gone — every surface binds to
    the one kernel result.

  End-user `__PRODUCT_CLI_NAME__` behavior is unchanged: the assembled command-module set, provider surface, tool set,
  subagent roster, preset resolution, and permission posture all match the pre-change assembly.

- 2ebff01: Emit the complete persisted checkpoint and branch lifecycle, forward plan, context-refresh, and
  branch events through protocol transports, and render deterministic bounded notices in the TUI.
  Transport-owned delivery failures now enter the owning carrier cleanup lifecycle without reversing
  an already-committed session operation.
- b078afa: Forward the runtime-owned session store into headless sessions by default while preserving explicit
  per-session override and disable semantics.
- 0f98419: ARCH-037 — published-contract hygiene.

  **Breaking for anyone importing these from `@robota-sdk/agent-interface-transport`** — hence `major`,
  matching ARCH-031's precedent for a barrel that loses names (a `minor` would file the removal under
  "Minor Changes" and a beta consumer scanning for breaking changes would meet it as a `TS2305` after
  upgrading instead). The package is
  pre-release and the repo keeps no compatibility shims, so the names are removed rather than deprecated;
  both are re-exports of types `@robota-sdk/agent-core` owns and still exports under the same names.

  - `IActionRequest` — import from `@robota-sdk/agent-core`.
  - `TBackgroundPermissionPolicy` — import from `@robota-sdk/agent-core`.

  `TActionResponse` deliberately STAYS. It is the one path by which `agent-transport-gui` and
  `agent-transport-protocol` can name the type: neither may depend on `agent-core`, and `agent-core` is
  the bottom layer, so the type cannot move down either. It is now a named exception carrying that
  reasoning in the source.

  **Added** to `@robota-sdk/agent-framework`: `ICreateDefaultToolsOptions`. `createDefaultTools` was
  exported without it, so a consumer could call the function but could not name what it must pass —
  they had to reverse-engineer the shape or cast into it. A new `barrel-parameter-types` harness floor
  now fails on that shape rather than leaving it to review.

  `@robota-sdk/agent-executor` is a patch only: it now sources `TBackgroundPermissionPolicy` from
  `@robota-sdk/agent-core` (which it already depends on) instead of through the interface package. Its
  own published surface is unchanged.

- d312755: Provider DIP Stage D (ARCH-PROVIDER-005): invert the skill node's dependency on the
  agent-framework assembly. New `ISkillExecutionPort` contract in
  `@robota-sdk/agent-interface-transport`; `@robota-sdk/agent-framework` exports
  `createSkillExecutionPort()`; `@robota-sdk/dag-node-skill` now requires an injected
  `skillPort` (via `ISkillNodeDefinitionOptions.skillPort`) and no longer depends on
  `agent-framework`. The concrete port is injected at the `dag-nodes-default` composition
  root. Closes ARL-11 (skill-half).

  BREAKING (@robota-sdk/dag-node-skill): `SkillNodeDefinition`/`SkillResolverRuntime` now
  require an injected `skillPort`; the no-arg `createSkillNodeDefinition()` factory is removed.

- 1e3f91a: CMD-004 Phase 2 Stage E (breaking, beta line): the legacy `TCommandEffect` union and
  `ICommandResult.effects` are DELETED. Commands emit the split contract directly —
  `hostActions` (session-executed via `ICommandHostAdapters`; works headless and remote) and
  `uiIntents` (requester-routed `ui_intent` session events with UI-neutral `show-*` names).
  Final carriers for the former notification effects: `session_renamed` and the new
  `history_cleared` are BROADCAST session events (forwarded to every WS surface, folded by the
  TUI transcript/title and the GUI reducer's new `sessionName`/transcript-reset state);
  `session-execution-started` rides `result.data.sessionExecution`; the plugin-registry refresh
  rides `result.data.pluginRegistryReloaded`. A mechanical grep floor
  (`command-effect-grep-floor.test.ts`) keeps `tui-requested`/`TCommandEffect`/`effects:` out of
  every `packages/*/src` production tree.
- 4b76cfa: NEUT-005 (wave 2): restore an actionable context-capacity hint at the surface tier, neutrally. The zero-dependency `agent-core` layer emits a product-neutral hard-capacity notice and exposes the `IAgentConfig.contextCapacityHint` seam (wave 1). This wave wires that seam end-to-end without baking product vocabulary into a neutral library:

  - `agent-session`: `ISessionOptions.contextCapacityHint` is forwarded into the agent configuration factory, making the core seam reachable from the consuming layer.
  - `agent-framework`: new `deriveContextCapacityHint(commandModules)` derives the concrete remediation wording from the surface's OWN registered command set (names a registered `compact` command → `"Run /compact and retry."`; `undefined` when none, leaving the neutral core default). It is applied automatically in interactive session assembly across the TUI, print, and `--serve` surfaces.
  - `agent-cli`: the default command set registers `/compact`, so end users regain the actionable hint.
  - `agent-interface-transport`: reworded the `'allow-project'` permission comment so it no longer hardcodes a storage path (the location is owned by the consuming layer), matching the `agent-session` twin.

- d9bd9ec: Framework neutrality batch (NEUT-001/003/004/007): `planSelfHostingVerification` now requires injected
  command templates (repo-process literals evicted from the library); built-in agent set, subagent prompt
  suffix, and self-verification content are injectable; `claudeMd` renamed to `projectNotesMd` (breaking,
  beta line); `.agents/tasks` context injection is now opt-in via `taskContext` settings and the unused
  `updateTaskFileStatus` write API was removed; memory candidate-extractor trigger/vocabulary policy is
  constructor-injectable with the previous bilingual/dev set as the documented default; session-name
  sanitizer is Unicode-aware (non-Latin titles preserved).
- 90e7a10: The default background observer warning code and exported `OBSERVER_FAILURE_WARNING_CODE` value
  change from `PRODUCT_BACKGROUND_OBSERVER_FAILURE` to `BACKGROUND_OBSERVER_FAILURE`. Hosts matching
  the old warning code should match the new neutral code or provide `observerFailureWarningCode` in
  their background manager or session options. The __PRODUCT_DISPLAY_NAME__ CLI supplies its existing code explicitly
  across print, goal, serve, MCP, and TUI sessions.
- fcb0da3: PAYLOAD-2153: make external-payload replay stable across Linux, macOS, and Windows.

  - Add the domain-free `@robota-sdk/agent-file-authority` leaf with bounded, root-relative reads over retained native handles and a typed, path-safe refusal taxonomy.
  - Route session replay and framework project reads through the shared authority while preserving their existing domain-specific budgets, integrity checks, and error mappings.
  - Expose the canonical safe session-id predicate through the framework facade so CLI exact-session lookup stays within the SDK package boundary.
  - Package the pinned native bridge in clean-installed Node CLI archives and exact-host standalone Bun binaries, refusing unsupported or mismatched targets before artifact mutation.

- 9665c6e: Make the permission and "ask the user" flows transport-neutral (REMOTE-007 / B4-2a). A session now
  emits `permission_request` / `ask_request` / `prompt_resolved` events and exposes
  `resolvePermission` / `resolveAsk`, so any attached surface — local TUI, a WS/WebRTC driver, or a web
  UI — can render and answer the SAME prompt (local == remote). The framework builds event-emitting
  default handlers bound to the session emitter (id-keyed parking, fail-closed on zero listeners / on
  detach / backstop, teardown drain on abort/cancelQueue/shutdown), replacing the injected
  askHandler/permissionHandler at their source. `getUserInteraction()` is gated on the `ask_request`
  listener count so the headless "no-human ⇒ proceed" contract is preserved. The WS protocol carries the
  new events + `permission-response` / `ask-response` verbs, and WebRTC gets them for free via the shared
  handler. No `/remote-control` enable path is added.
- 44393be: Add the `/remote-control` enable path (REMOTE-008 Stage B4-2b) — turn on P2P remote control locally, get
  a QR + link, and a paired device co-drives the SAME live session over pairing-gated WebRTC. The command
  is a declarative trigger returning `remote-control-enable-requested`/`-stop-requested` effects (SSOT
  agent-interface-transport) and reads state via a new `ICommandHostAdapters.remoteControl.getStatus()`;
  the TUI dispatches the effects to injected callbacks; all transport construction lives at the agent-cli
  composition root (`WsSignalingClient` + pairing-gated `WebRtcTransport`, relay URL from
  `transports.webrtc.options.relayUrl`, QR/link rendered into history). Fail-closed: no relay configured ⇒
  does nothing; pairing mismatch/timeout ⇒ the session is never exposed. Consumes REMOTE-007 so a paired
  remote owner answers their own permission/ask prompts over the WebRTC channel.
- c7fa299: REMOTE-003 + REMOTE-006 (merged — net behavior; the interim deny-by-default gate never appeared in a
  published version): commands now carry an invocation source. A `'remote'` value is added to the command
  invocation source (SSOT relocated to `@robota-sdk/agent-interface-transport`, re-exported by
  `agent-framework`) and an optional `source` is threaded into
  `IInteractiveSession.executeCommand(name, args, source?)` (defaults to `'user'`, so all local callers are
  unchanged). The shared `createWsHandler` tags transport-origin commands `'remote'`. Policy: local == remote
  (owner principle) — pairing is the sole trust boundary, so a transport-origin command runs exactly as a
  locally-typed one under the universal permission system (permission modes + PermissionEnforcer + the
  ask/approval handler); `createDefaultRemoteCommandPolicy()` allows by default. The `IRemoteCommandPolicy`
  seam remains as an OPTIONAL, user-configured restriction, and the genuinely-remote WebRTC path stays
  pairing-gated.
- fde558e: Forward organization policy through TUI, print, and goal sessions so blocked commands are enforced consistently. Preserve print/goal preset generation, language, prompt-seed, and structured-response options through the headless channel, and guard declared session-capability projections against silent field loss.
- cbee54e: Surface unmatched preset command-module names instead of silently dropping them (INFRA-032). A preset `enabledCommandModules`/`disabledCommandModules` entry that matches no built command module — a short form like `"editor"` instead of `agent-command-editor`, or a typo — is now reported as a non-fatal notice on both the startup `--preset` path (CLI terminal) and the in-session `/preset` path (command result). Detection lives once in agent-framework's new pure `findUnknownModuleNames`, and agent-command's duplicate module filter now delegates to the framework's `selectCommandModules`; `createDefaultCommandModules` returns `{ modules, unknownModuleNames }`.

### Patch Changes

- 5307f8a: Discriminate `IBackgroundTaskResult` by kind, the same way `TBackgroundTaskRequest` already is:
  `exitCode`/`signalCode` exist only on the `process` member and `usage` only on the `agent` member,
  instead of being optional-and-unreachable on every kind. `IBackgroundTaskResult<K>` narrows to the
  kind-specific member; called with no type argument it is still the full union, which is what
  `IBackgroundTaskState.result` continues to hold (that field stays undiscriminated — a later change).
  `ISubagentJobResult` is now derived as `Omit<IBackgroundTaskResult<'agent'>, 'kind'>` rather than a
  hand-maintained `Omit<IBackgroundTaskResult, 'kind' | 'exitCode' | 'signalCode'>`.

  `IBackgroundTaskHandle` gains the same kind parameter as `IBackgroundTaskStart`: a runner declared
  for kind `K` resolves its handle's `result` to `IBackgroundTaskResult<K>`, so a caller that starts a
  known-kind runner gets a correctly-narrowed result with no cast, and reading a cross-kind field on it
  is a compile error. Consumers reading `state.result` through the generic (kind-erased) manager or
  task-state path are unaffected in behavior, but a `.exitCode`/`.signalCode`/`.usage` read there must
  now narrow on the result's own `kind` first, since the fallback default keeps `IBackgroundTaskResult`
  as the full union rather than the previously flat, always-present shape.

  `agent-session`'s session-record decoder now rejects a persisted result carrying a field outside its
  own kind (e.g. an `'agent'` result with `exitCode`) as corrupt, reported at that field's own path —
  the same corruption-reporting style the taskId/kind identity check already uses.

  **Breaking for `@robota-sdk/agent-interface-execution` and `@robota-sdk/agent-executor`**: code that
  read `exitCode`/`signalCode`/`usage` off an unnarrowed `IBackgroundTaskResult`, or that implemented
  `IBackgroundTaskHandle`/a custom runner without specifying its kind parameter, needs to narrow on
  `result.kind` (or specify the kind parameter) before those fields are visible again.

- b462ee7: Discriminate `IBackgroundTaskState` by kind, the same way `TBackgroundTaskRequest` and (as of the
  prior change) `TBackgroundTaskResult` already are. Fields only one runner ever produces now live
  only on that kind's member instead of being optional-and-cross-kind-reachable on every kind:

  - `agent`-only: `agentType`, `isolation`, `resumeSessionId`, `promptPreview`, and the
    worktree-isolation fields (`worktreePath`, `branchName`, `worktreeStatus`, `worktreeNextAction`,
    `worktreeBaseRevision`, `parentWorktreeStatus`).
  - `scheduled`-only: `schedule`, `nextFireAt`.
  - Every kind except `agent`: `commandPreview` (a process command, an MCP tool-invocation summary, or
    a schedule's shell command / wake instruction).
  - `state.result` is now `IBackgroundTaskResult<K>` — correlated with `state.kind`, not the free
    full-result union.

  `pid`, `logPath`, and `transcriptPath` stay on the shared base rather than becoming agent- or
  process-exclusive: the runner handle SPI already reports them for whichever runner's process
  happens to produce them, and a subagent run via the worktree/child-process runner carries a `pid`
  exactly as a `process`-kind task does. `timeoutReason` also stays base — session restore sets
  `'stale_worker'` on any non-terminal, non-rearmable task regardless of kind, not only agent ones.

  `IBackgroundTaskState<K>` narrows to the kind-specific member; called with no type argument it is
  still the full union. The session-record decoder (`agent-session`) now rejects a persisted task
  state carrying a field outside its own kind as corrupt, reported at that field's own path, the same
  way it already rejects a `state.result` whose kind disagrees with `state.kind`.

  **Breaking for `@robota-sdk/agent-interface-execution` and `@robota-sdk/agent-executor`**: code that
  read a kind-specific field (e.g. `state.agentType`, `state.schedule`, `state.commandPreview`) off an
  unnarrowed `IBackgroundTaskState` needs to narrow on `state.kind` first, since the fallback default
  no longer carries every field on every kind. `agent-session`, `agent-framework`, and `agent-command`
  land the corresponding narrowing at every read site the type change touched; no runtime behavior
  changes there beyond the state decoder's new corruption checks.

- 08a9bd6: The CLI update-check cache is now written owner-only (`0600`) into an owner-only directory (`0700`), instead of inheriting the process umask.

  SEC-020 made every writer into the CLI's own store owner-only and scoped this one file out as "not a session record", which left it the only file the product created there at `0644` under a permissive umask. The store directory is the confidentiality boundary and the file modes are the layer beneath it — an exception in that layer is only invisible while the layer above it holds.

  The write now goes through `writeOwnerOnlyFile`, which creates the parent owner-only and sets the mode at creation rather than tightening afterwards, so the file never exists readable. A cache an older version left at `0644` is repaired at its next write.

  `getUserUpdateCheckCachePath`, `readUpdateCheckCache`, `writeUpdateCheckCache` and `IUpdateCheckCache` moved to an internal `update-check-cache` module. **They are exported from the package root under the same names, so no import changes.**

- 267af5f: The execution containment seam states where tools run.

  - **`ISandboxClient.filesystem`** (`'shared' | 'separate'`, absent means `separate`).
    - With a **separate** filesystem (E2B, in-memory), every file tool goes through the sandbox, and
      `Glob`/`Grep`, which can only read the host, are withheld. Previously a remote sandbox still
      offered host-reading search tools beside sandbox-writing edit tools.
    - With a **shared** filesystem (OS-level confinement over the host's files), file tools stay on
      the host under the path guard, and only commands go through the sandbox.
  - **`describeExecutionContainment` / `routesFilesThroughSandbox`** name the containment (`host`,
    `sandbox-shared`, `sandbox-separate`) instead of inferring it from an absent value.
  - **`__PRODUCT_CLI_NAME__ doctor` reports `execution.containment`.** __PRODUCT_DISPLAY_NAME__ composes no sandbox today, so the
    doctor says shell commands run unconfined on the host and the permission rules are the only
    boundary. The CLI composition and the doctor read the same value.
  - **The `Agent` and `BackgroundProcess` tools no longer fall back to `process.cwd()`** when they
    were built without an execution root. They report an assembly error instead, as the file tools
    already did (ARCH-010).

- baa6863: **ARCH-025: `SubagentManager.wait()` carries `usage`, and `IScheduleEditPatch` becomes nameable.**

  Two declared contract fields were unreachable by the projections meant to carry them.

  `wait()` returned `{ jobId, output, metadata }` and dropped `usage`, though `ISubagentJobResult.usage` is
  declared (ANALYTICS-001) and populated end to end. The field was born dropped: the commit that added
  `usage` to `toBackgroundResult` never touched `wait()` two hundred lines above. It now uses the same
  conditional spread, so the two directions of the hop read identically.

  This is a **contract repair, not a user-visible one** — worth stating because an earlier draft of this work
  claimed otherwise. `/cost` is fed by the `background_task_completed` event path and already worked;
  `wait()` feeds `IOrchestrationStepResult.usage`, which nothing currently reads. Forward-provisioned
  surfaces carry the same quality bar, which is why it is fixed rather than deferred.

  `IScheduleEditPatch` is the parameter type of the public `IBackgroundTaskManager.editScheduledTask` and
  `IBackgroundTaskHandle.editSchedule`, but it was on neither barrel, so a consumer of those methods could
  not name its own parameter type. It is now exported (**new export → minor**), and both structural
  re-declarations in `agent-framework` are gone — `IAgentJobHostContext.editSchedule`, the interface every
  command module programs against, and the class method implementing it.

  ```ts
  // before — the caller could not name the type it had to pass
  editSchedule(
    taskId: string,
    patch: { cronExpression?: string; agentInstruction?: string; command?: string },
  ): Promise<void>;

  // after
  import type { IScheduleEditPatch } from '@robota-sdk/agent-executor';
  editSchedule(taskId: string, patch: IScheduleEditPatch): Promise<void>;
  ```

  Not a surface change for `agent-framework`: TypeScript is structural, so every existing implementer and
  caller satisfies the named type unchanged.

  **Deliberately not in this change.** `providerProfile` is a dead contract field whose disposition belongs
  with the seam, and the seam itself — one field family declared three times and carried by hand-written
  literals nothing checks for totality — is filed as **ARCH-031** (issue #1747) after a `FOUNDATIONAL`
  finding-depth verdict. ARCH-031's derivation will subsume the `wait()` repair rather than undo it.

- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- bed26ea: Fix: an in-flight autonomous `goal` is no longer lost on session resume. `fromSessionRecord` was a hand-enumerated field whitelist that omitted `goal` (while the write path persisted it), so the goal silently vanished on load. The read path is now a structural mirror of the write path (`{ ...session }`), so every persisted field — including `goal` — round-trips, and a future field cannot be dropped by omission (ARL-08 / DATA-006). `ISessionRecord` gains an opaque `goal?: unknown` for contract honesty.
- 07b627f: A local peer can now be answered, and what its turn may do depends on where it runs.

  - `agent-core`: the permission evaluator takes a peer turn's authority as one more input
    (`IPermissionEvaluationContext.peerTurn`), decided after the deny list and ceiling and before
    bypass and allow rules. A peer on another host uses no tool. A peer on the same host may use an
    inspect-class tool that declares `workspacePaths`, only when every named location resolves inside
    the workspace and is not a credential (`isSecretPath`); write and execute tools are refused unless
    enabled, and then every use asks. A tool declaring `repliesToPeer` exists only in a peer turn and
    asks once the turn used another tool. New: `isToolAvailableInPeerTurn`, `TPeerReach`,
    `IPeerTurnAuthority`. `IRunOptions.withholdHostedTools` leaves a provider's hosted tools out of a
    run's requests (`nativeWebTools` with `false` withholds a hosted tool for one call).
  - `agent-tools`: `Read` and `Glob` declare the arguments that say where they look. `Grep` does not:
    it reads files it was never named, so a peer turn does not get it.
  - `agent-session`: `ISessionRunOptions.peerReach` makes a run a peer turn for the permission policy;
    every ask in it needs a fresh approval, and its requests carry no provider-hosted tool. `ISessionOptions.allowPeerChanges` enables write and execute
    tools for same-host peer turns.
  - `agent-interface-session`: `ISubmitOptions.peer` (`IPeerTurnContext`) carries a peer turn's reach,
    the message it answers and the session a reply goes to.
  - `agent-interface-session-mobility`: `IPeerMessage.inReplyTo` threads a conversation;
    `peerReachOf(admission)` maps admission to a reach.
  - `agent-framework`: a peer turn is offered what its origin allows, and a new `peer_reply` tool
    answers the peer that sent the message, threaded to it. The setting `peers.allowChanges` enables
    write and execute tools for same-host peer turns.
  - `agent-ui-terminal`: a permission prompt in a peer turn names the requesting peer.
  - `agent-cli`: incoming peer turns carry their reach and reply route; a conversation is limited in
    depth and in how often this session answers it, and a reply over a limit is not sent and the
    operator is told.
  - `agent-provider-anthropic`, `agent-provider-openai-compatible` (Qwen): a request whose
    `nativeWebTools` sets a hosted tool to `false` is sent without it.

- d0de5b2: A peer session's message now reaches the model as a peer's, and a peer turn runs on the external
  baseline.

  - `agent-core` marks every user message whose driver id starts with `peer:` as
    `<peer_message from="…">…</peer_message>` in the outgoing request — both the round and the forced
    summary — while the stored history keeps the text as sent. Wrapper-shaped text in user and tool
    messages is escaped, and an id that is not a plain identifier is printed as `peer:unverified`.
    New exports: `peerDriverOf`, `printablePeerDriver`.
  - `agent-session`'s conversation transcript (compaction, advisor) labels a peer message with the same
    printable id, so no rendering echoes a sender-chosen id that is not a plain identifier.
  - `agent-framework` runs a `peer` turn like an `external` one — no tools (`toolChoice: 'none'`), no
    `@path` expansion, no context references — and adds a per-turn system statement that the message
    came from another session and carries no authority. A `peer` turn must carry a `peer:` driver id.

- dd444c1: Bind interactive prompt, fork-skill, and foreground-command execution cleanup to an opaque
  controller-owned claim so stale cleanup cannot release another active operation or drain its queued
  input.
- 833afe1: Remove the remaining polynomial-ReDoS backtracking (SEC-003, CodeQL `js/polynomial-redos`) and stop the DTLS fingerprint binding to SDP free text.

  **`extractDtlsFingerprint` (agent-remote-pairing) — remote-reachable, pre-authentication.** Unlike the rest of this class, the SDP it parses arrives over the signaling relay, which the pairing design treats as untrusted, and it is parsed _before_ the channel-binding confirmation — on the browser peer, before `setRemoteDescription` too. Unanchored, `a=fingerprint:\S+\s+…` restarted from every offset in a non-space run: 5.0 s on a 400 KB SDP. It is now anchored to the start of an SDP line (`/^…/m`), which is linear and also stops the extractor from returning a value smuggled into another line's free text (`s=`, `i=`, an unrelated attribute) — text no DTLS stack reads, and which a relay controls. **Behaviour change:** a mid-line `a=fingerprint:` is no longer recognised. Every SDP a WebRTC stack emits puts the attribute at the start of its own line, so no real SDP is affected. A session-level line can still shadow a media-level one; that residual is recorded in the SEC-003 backlog.

  **Trailing-run trims (agent-framework, agent-cli, agent-tools).** `replace(/-+$/, '')`-shaped regexes have no start anchor, so the engine retried the run from every offset inside it and each retry rescanned to the end — 3.0 s at 100 K characters, ~50 s at 400 K. The memory topic sanitiser, the provider profile-name sanitiser, the model-command tool-name projection, the npm registry URL builder, the git-worktree path-segment sanitiser and the sandbox-root normaliser now use linear index scans (`trimEdgeChars` / `trimTrailingChars` in agent-framework, local helpers elsewhere), proven equivalent to the regexes they replace over every string of the relevant alphabet up to 12 characters.

  **Whitespace-ambiguity parsers (agent-framework).** The skill and agent-definition frontmatter list splitters used `/\s*,\s*/`, whose whitespace run overlapped nothing after it on a failed comma — 12.6 s on a 200 K run. They now split on `','`; the padding was already removed by the `.trim()` that follows, so the parsed lists are unchanged. The `.git` `gitdir:` pointer and the task-file open-item matcher used `\s*(.+)$` / `\s+(.+)$`, where `\s` and `.` both match a space; the capture is now pinned to start non-space, which accepts exactly the same inputs (verified exhaustively) and removes 14.5 s and 15.4 s worst cases.

  **`WebFetch` HTML-to-text (agent-tools) — carried no CodeQL alert.** Found by sweeping for the same shapes rather than the flagged lines, and the only quadratic here whose input is a live response body from an arbitrary URL. `<[^>]+>`, `<script[\s\S]*?</script>` and `<style…>` each restarted from every opener that had no terminator: 12.6 s on 200 KB of `<`, and the 5 MB the fetch allows would have taken hours. All three are now single-pass scans, verified character-for-character identical to the regexes over ~800 K generated inputs.

  Apart from the `extractDtlsFingerprint` anchoring noted above, no behaviour changes: every fix accepts the same inputs and produces the same values, and each ships an equivalence test pinning that.

- 7863b16: Create settings files owner-only (SEC-003, CodeQL `js/insecure-temporary-file`).

  `writeSettings` persists `provider.apiKey` verbatim when a profile is configured without
  `--api-key-env` — the CLI even warns that the key is "stored as plain text in settings" — but the
  file was created with the process umask (measured `0644`/`0664`), leaving that credential readable
  by every user on the host. It is now created `0600`.

  This is a permissions change only — file locations, names, formats, and APIs are unchanged. `mode`
  applies at creation, so a settings file that already exists keeps whatever mode it has; only newly
  created settings files are affected.

- 9814afc: Type-SSOT convergence (TYPE-003; re-audit CONTRACT-002/003/011/012 + RUNTIME-47 + STRUCT-04). Behavior is unchanged — this is a type-level refactor. `ITokenUsage` (agent-core) is confirmed as the usage-triple SSOT: `ISessionUsageTotals` and `IBackgroundTaskUsage` become aliases, and every inline `{ promptTokens; completionTokens; totalTokens }` copy (service/orchestration/executor/remote-client shapes) now references the SSOT (structurally identical → patch). The subagent-job contracts derive from the background-task SSOT — `TSubagentJobStatus = Exclude<TBackgroundTaskStatus, 'paused'>`, mode alias, and a `Pick`-projection `ISubagentJobState` — with a compile-enforced parity test so a drifting hand copy can no longer exist. `@robota-sdk/agent-session` is minor because the public `ISessionRecord` type is now the typed `IInteractiveSessionRecord` alias (previously a relaxed `unknown[]` mirror): runtime behavior of `SessionStore` is identical, but downstream code that assigned loose payloads to the record's fields may need explicit casts at its own trust boundary (the framework store facade's `as unknown as` cast bridge is deleted). agent-session's duplicate `@robota-sdk/agent-core` deps/devDeps declaration is also removed (STRUCT-04).
- Updated dependencies [9c19c50]
- Updated dependencies [7b6234c]
- Updated dependencies [5307f8a]
- Updated dependencies [b462ee7]
- Updated dependencies [37b4bd7]
- Updated dependencies [4eea54b]
- Updated dependencies [30e5e50]
- Updated dependencies [bb4696a]
- Updated dependencies [2345c0b]
- Updated dependencies [118fe0e]
- Updated dependencies [240777e]
- Updated dependencies [718bdf5]
- Updated dependencies [50d2c9f]
- Updated dependencies [1698be4]
- Updated dependencies [a5961c9]
- Updated dependencies [9368d00]
- Updated dependencies [d4189b9]
- Updated dependencies [9edae52]
- Updated dependencies [4078a72]
- Updated dependencies [4c73a0b]
- Updated dependencies [af2f2ad]
- Updated dependencies [267af5f]
- Updated dependencies [196a900]
- Updated dependencies [f336838]
- Updated dependencies [34e50f0]
- Updated dependencies [722e88a]
- Updated dependencies [a5cc36e]
- Updated dependencies [d23c848]
- Updated dependencies [4dd45cc]
- Updated dependencies [807d161]
- Updated dependencies [fec722f]
- Updated dependencies [e82215f]
- Updated dependencies [52b7346]
- Updated dependencies [9db63ee]
- Updated dependencies [b078afa]
- Updated dependencies [b078afa]
- Updated dependencies [2ebff01]
- Updated dependencies [2ebff01]
- Updated dependencies [9db63ee]
- Updated dependencies [2ebff01]
- Updated dependencies [baa6863]
- Updated dependencies [2d3b2c0]
- Updated dependencies [4772067]
- Updated dependencies [7b85767]
- Updated dependencies [0f98419]
- Updated dependencies [64ba748]
- Updated dependencies [9fbab1b]
- Updated dependencies [d312755]
- Updated dependencies [a009f5b]
- Updated dependencies [61db70f]
- Updated dependencies [db80aba]
- Updated dependencies [1e3f91a]
- Updated dependencies [4f3c075]
- Updated dependencies [475e085]
- Updated dependencies [6085cad]
- Updated dependencies [e477440]
- Updated dependencies [9dcb5da]
- Updated dependencies [a95ca85]
- Updated dependencies [b6d14ce]
- Updated dependencies [0382a51]
- Updated dependencies [93d061d]
- Updated dependencies [39554a1]
- Updated dependencies [d28430a]
- Updated dependencies [bed26ea]
- Updated dependencies [1e40b5b]
- Updated dependencies [7669851]
- Updated dependencies [c6c56a6]
- Updated dependencies [4b76cfa]
- Updated dependencies [90e7a10]
- Updated dependencies [fcb0da3]
- Updated dependencies [07b627f]
- Updated dependencies [d0de5b2]
- Updated dependencies [9665c6e]
- Updated dependencies [44393be]
- Updated dependencies [c7fa299]
- Updated dependencies [5134b3b]
- Updated dependencies [ebd40a0]
- Updated dependencies [833afe1]
- Updated dependencies [d6b9404]
- Updated dependencies [5c5ff23]
- Updated dependencies [9814afc]
- Updated dependencies [242a644]
  - @robota-sdk/agent-interface-execution@3.0.0-beta.80
  - @robota-sdk/agent-interface-command@3.0.0-beta.80
  - @robota-sdk/agent-executor@3.0.0-beta.80
  - @robota-sdk/agent-core@3.0.0-beta.80
  - @robota-sdk/agent-session@3.0.0-beta.80
  - @robota-sdk/agent-interface-session@3.0.0-beta.80
  - @robota-sdk/agent-interface-transport@3.0.0-beta.80
  - @robota-sdk/agent-tools@3.0.0-beta.80
  - @robota-sdk/agent-interface-session-mobility@3.0.0-beta.80
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.80
  - @robota-sdk/agent-tool-defaults@3.0.0-beta.80
  - @robota-sdk/agent-file-authority@3.0.0-beta.80

## 3.0.0-beta.79

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.79
- @robota-sdk/agent-executor@3.0.0-beta.79
- @robota-sdk/agent-interface-transport@3.0.0-beta.79
- @robota-sdk/agent-session@3.0.0-beta.79
- @robota-sdk/agent-tools@3.0.0-beta.79

## 3.0.0-beta.78

### Patch Changes

- Updated dependencies [6f308d1]
  - @robota-sdk/agent-core@3.0.0-beta.78
  - @robota-sdk/agent-executor@3.0.0-beta.78
  - @robota-sdk/agent-interface-transport@3.0.0-beta.78
  - @robota-sdk/agent-session@3.0.0-beta.78
  - @robota-sdk/agent-tools@3.0.0-beta.78

## 3.0.0-beta.77

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.77
  - @robota-sdk/agent-executor@3.0.0-beta.77
  - @robota-sdk/agent-interface-transport@3.0.0-beta.77
  - @robota-sdk/agent-session@3.0.0-beta.77
  - @robota-sdk/agent-tools@3.0.0-beta.77

## 3.0.0-beta.76

### Patch Changes

- c0a6287: Relocate session feature logic out of the CLI shell and the transport (DQ-AUDIT-004):

  - Extract session-log timing analysis into the new `@robota-sdk/agent-session-analytics` package (pure analysis over canonical session records — no duplicate types, no file I/O). `agent-cli`'s `session analyze` command shrinks to thin wiring and loads records via the new `createUserSessionStore()` / existing `createProjectSessionStore()` framework facades.
  - Move LLM-based session auto-naming (`generateSessionName`) from `agent-transport/tui` into `agent-framework` (session-lifecycle owner); the TUI transport now invokes it through the framework.

- 9df3a88: Split the consolidated `@robota-sdk/agent-transport` package into per-concern transport packages (DQ-AUDIT-005) so unrelated heavy dependencies (React/Ink, ws, Hono, MCP SDK) no longer share one publishable unit and are not dragged into non-TUI consumers' graphs:

  - `@robota-sdk/agent-transport` — lean core: headless adapter + `TransportRegistry` + scripted-provider testing fixtures (no external runtime deps).
  - `@robota-sdk/agent-transport-tui` — React + Ink terminal UI.
  - `@robota-sdk/agent-transport-ws` — WebSocket transport + protocol (`agent-web-ui` now depends only on this for WS types).
  - `@robota-sdk/agent-transport-http` — Hono HTTP transport.
  - `@robota-sdk/agent-transport-mcp` — MCP server transport.

  The default transport-registry wiring (pre-registering `WsTransport`) moves to the CLI composition root, removing the core→ws edge.

- 576af62: Fix `ConfigurationError: Agent must be fully initialized before changing model configuration` when running `/preset` (or any live model re-apply) on a fresh interactive session before the first message. The __PRODUCT_DISPLAY_NAME__ agent initialized lazily on the first `run()`, but `setModel` requires full initialization. `Session.applyModelOptions` now awaits the new idempotent `__PRODUCT_DISPLAY_NAME__.ensureReady()` before `setModel`, and the preset live-switch path (`applyPresetToSession` → `executePresetCommand`) is async end-to-end. Adds a real cold-session regression test (no mocked __PRODUCT_DISPLAY_NAME__).
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies [576af62]
  - @robota-sdk/agent-core@3.0.0-beta.76
  - @robota-sdk/agent-session@3.0.0-beta.76
  - @robota-sdk/agent-executor@3.0.0-beta.76
  - @robota-sdk/agent-interface-transport@3.0.0-beta.76
  - @robota-sdk/agent-tools@3.0.0-beta.76

## 3.0.0-beta.75

### Patch Changes

- Agent preset system + live preset switching + context/history correctness fixes.

  - **Preset system (PRESET-001~017):** new `@robota-sdk/agent-preset` package layering framework
    assembly options into named, selectable profiles (`default`, `autonomous-builder`, `careful-reviewer`,
    `neutral-executor`) plus user-authored external presets loaded from `$PRODUCT_USER_STATE_DIR/presets/*.json`.
  - **Live preset switching:** `/preset` command (list + active marker + switch) and a TUI active-preset
    display. Switching live re-applies permission posture, model/effort, persona, command-module
    selection, parallel-subagents gating, and a self-verification system-prompt section via the single
    `applyPresetToSession` engine.
  - **CTX-001:** the TUI Context display + session auto-compact now use the accurate provider-based token
    estimate (system prompt + tool schemas included) instead of a crude history-only char heuristic.
  - **HIST-001:** conversation history is now append-only — removed the silent 100-message count cap that
    could drop early context; context size is managed solely by size-based compaction.

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.75
  - @robota-sdk/agent-session@3.0.0-beta.75
  - @robota-sdk/agent-executor@3.0.0-beta.75
  - @robota-sdk/agent-interface-transport@3.0.0-beta.75
  - @robota-sdk/agent-tools@3.0.0-beta.75

## 3.0.0-beta.74

### Patch Changes

- Architecture conformance release: doc-vs-code audit (INFRA-002), conformance skill system + GATE-CONFORMANCE blocking scan (INFRA-003), canonical-doc drift cleanup (INFRA-004~~011, BEHAVIOR-004), and the interface-type SSOT extraction to `@robota-sdk/agent-interface-transport` with a mechanically-enforced interface-import rule across packages and apps (DATA-001, INFRA-012~~014). Harness process lessons baked into skills (INFRA-015).
  - @robota-sdk/agent-core@3.0.0-beta.74
  - @robota-sdk/agent-executor@3.0.0-beta.74
  - @robota-sdk/agent-interface-transport@3.0.0-beta.74
  - @robota-sdk/agent-session@3.0.0-beta.74
  - @robota-sdk/agent-tools@3.0.0-beta.74

## 3.0.0-beta.73

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.73
- @robota-sdk/agent-executor@3.0.0-beta.73
- @robota-sdk/agent-interface-transport@3.0.0-beta.73
- @robota-sdk/agent-session@3.0.0-beta.73
- @robota-sdk/agent-tools@3.0.0-beta.73

## 3.0.0-beta.72

### Patch Changes

- Emit context_update event after session restore so TUI status bar reflects correct context usage immediately on /resume.
  - @robota-sdk/agent-core@3.0.0-beta.72
  - @robota-sdk/agent-executor@3.0.0-beta.72
  - @robota-sdk/agent-interface-transport@3.0.0-beta.72
  - @robota-sdk/agent-session@3.0.0-beta.72
  - @robota-sdk/agent-tools@3.0.0-beta.72

## 3.0.0-beta.71

### Patch Changes

- fix(context): unify token estimation to single SSOT — status bar and /context list now use the same serialized JSON estimate
- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.71
  - @robota-sdk/agent-executor@3.0.0-beta.71
  - @robota-sdk/agent-interface-transport@3.0.0-beta.71
  - @robota-sdk/agent-session@3.0.0-beta.71
  - @robota-sdk/agent-tools@3.0.0-beta.71

## 3.0.0-beta.70

### Patch Changes

- CLI UX fixes: /context list full LLM context breakdown (CLI-B10), logo resize fix (CLI-B03), token estimates in context list (CLI-B04)
  - @robota-sdk/agent-core@3.0.0-beta.70
  - @robota-sdk/agent-executor@3.0.0-beta.70
  - @robota-sdk/agent-interface-transport@3.0.0-beta.70
  - @robota-sdk/agent-session@3.0.0-beta.70
  - @robota-sdk/agent-tools@3.0.0-beta.70

## 3.0.0-beta.69

### Patch Changes

- Fix /context list showing empty despite non-zero context percentage. System context files (AGENTS.md, CLAUDE.md) loaded at session startup now appear in the list with [system, active] label. Prompt execution no longer re-adds them as manual duplicates.
  - @robota-sdk/agent-core@3.0.0-beta.69
  - @robota-sdk/agent-executor@3.0.0-beta.69
  - @robota-sdk/agent-interface-transport@3.0.0-beta.69
  - @robota-sdk/agent-session@3.0.0-beta.69
  - @robota-sdk/agent-tools@3.0.0-beta.69

## 3.0.0-beta.68

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.68
- @robota-sdk/agent-executor@3.0.0-beta.68
- @robota-sdk/agent-interface-transport@3.0.0-beta.68
- @robota-sdk/agent-session@3.0.0-beta.68
- @robota-sdk/agent-tools@3.0.0-beta.68

## 3.0.0-beta.67

### Patch Changes

- CLIR: agent-cli layer separation, agent-framework interactive session improvements, subagent runner fix, TUI interface README
  - @robota-sdk/agent-core@3.0.0-beta.67
  - @robota-sdk/agent-executor@3.0.0-beta.67
  - @robota-sdk/agent-interface-transport@3.0.0-beta.67
  - @robota-sdk/agent-session@3.0.0-beta.67
  - @robota-sdk/agent-tools@3.0.0-beta.67

## 3.0.0-beta.66

### Patch Changes

- refactor: CLI-001/002 — agent-cli layer separation and monorepo-wide readability lint rules
  - CLI-001: Extract startup phases into focused modules; enforce agent-cli layer separation
  - CLI-002: Apply import/order, consistent-type-imports, explicit-function-return-type, prefer-const, object-shorthand across all packages
  - Fix stale child-process-subagent-worker entry in agent-cli tsdown.config.ts (build fix)
  - @robota-sdk/agent-core@3.0.0-beta.66
  - @robota-sdk/agent-executor@3.0.0-beta.66
  - @robota-sdk/agent-interface-transport@3.0.0-beta.66
  - @robota-sdk/agent-session@3.0.0-beta.66
  - @robota-sdk/agent-tools@3.0.0-beta.66

## 3.0.0-beta.65

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.65
- @robota-sdk/agent-executor@3.0.0-beta.65
- @robota-sdk/agent-interface-transport@3.0.0-beta.65
- @robota-sdk/agent-session@3.0.0-beta.65
- @robota-sdk/agent-tools@3.0.0-beta.65

## 3.0.0-beta.64

### Minor Changes

- feat: add displayName and requiresPermission to command interfaces
  - `ICommand`, `ISystemCommand`, `ICommandListEntry`: add optional `displayName` field for user-friendly labels
  - `ISystemCommand`: add optional `requiresPermission` field for per-command permission policy declaration
  - `SystemCommandExecutor`: add `resolveRequiresPermission()` — derives from `safety` when field is undefined
  - All 24 built-in commands declare explicit `displayName` and `requiresPermission`
  - TUI autocomplete renders `displayName ?? name`; Tab completion still inserts the technical command ID
  - `/help` output shows `Display Name (/command-id)` format

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.64
- @robota-sdk/agent-executor@3.0.0-beta.64
- @robota-sdk/agent-interface-transport@3.0.0-beta.64
- @robota-sdk/agent-session@3.0.0-beta.64
- @robota-sdk/agent-tools@3.0.0-beta.64

## 3.0.0-beta.63

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.63
- @robota-sdk/agent-session@3.0.0-beta.63
- @robota-sdk/agent-tools@3.0.0-beta.63
- @robota-sdk/agent-interface-transport@3.0.0-beta.63
- @robota-sdk/agent-executor@3.0.0-beta.63

## 3.0.0-beta.62

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.62
  - @robota-sdk/agent-executor@3.0.0-beta.62
  - @robota-sdk/agent-session@3.0.0-beta.62
  - @robota-sdk/agent-tools@3.0.0-beta.62

## 3.0.0-beta.61

### Minor Changes

- e243fb0: Add provider-neutral sandbox execution ports, E2B-compatible sandbox adapter, and SDK sandbox injection for Bash and core file tools.
- 18fcc5b: Add provider-neutral sandbox snapshot hydration for interactive sessions. Snapshot-capable sandbox clients now persist `sandboxSnapshotId` on shutdown and restore it before saved message replay on non-fork resume, while the E2B structural adapter supports both `createSnapshot()`-style checkpoints and pause/resume sandbox references.
- 3bde012: Add provider-neutral sandbox workspace manifests and wire `InteractiveSession` to apply them before session creation.

### Patch Changes

- 36eb7a9: Add provider-owned native replay payload hooks, replay validation coverage, and a session log validation command.
- cc0223d: Add SDK-owned provider profile name suggestions, create model-derived profile keys during interactive setup, and show the active provider profile identity in the CLI status area.
- d97bdf2: Add provider-owned model catalog metadata, route `/model` suggestions through the active provider, and make `cli:dev` resolve the CLI workspace dependency closure through source export conditions.
- Updated dependencies [e243fb0]
- Updated dependencies [1c0d44c]
- Updated dependencies [36eb7a9]
- Updated dependencies [18fcc5b]
- Updated dependencies [d97bdf2]
- Updated dependencies [3bde012]
  - @robota-sdk/agent-tools@3.0.0-beta.61
  - @robota-sdk/agent-core@3.0.0-beta.61
  - @robota-sdk/agent-session@3.0.0-beta.61
  - @robota-sdk/agent-executor@3.0.0-beta.61

## 3.0.0-beta.60

### Minor Changes

- 7439391: Add provider-neutral native web search/fetch capability contracts, explicit unsupported handling for OpenAI-compatible/LM Studio profiles, and local WebFetch/WebSearch permission/documentation alignment.

### Patch Changes

- 41ae788: Restore the CLI thinking indicator and add structured Agent tool batch provenance/count metadata.
- Updated dependencies [7439391]
  - @robota-sdk/agent-core@3.0.0-beta.60
  - @robota-sdk/agent-session@3.0.0-beta.60
  - @robota-sdk/agent-executor@3.0.0-beta.60
  - @robota-sdk/agent-tools@3.0.0-beta.60

## 3.0.0-beta.59

### Patch Changes

- Updated dependencies [95721ff]
  - @robota-sdk/agent-tools@3.0.0-beta.59
  - @robota-sdk/agent-core@3.0.0-beta.59
  - @robota-sdk/agent-session@3.0.0-beta.59
  - @robota-sdk/agent-executor@3.0.0-beta.59

## 3.0.0-beta.58

### Patch Changes

- Refresh package docs and __PRODUCT_DISPLAY_NAME__.io content for the beta 57 feature set.
- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.58
  - @robota-sdk/agent-executor@3.0.0-beta.58
  - @robota-sdk/agent-session@3.0.0-beta.58
  - @robota-sdk/agent-tools@3.0.0-beta.58

## 3.0.0-beta.57

### Minor Changes

- b80e51e: Add SDK-owned automatic project memory capture, approval review, bounded retrieval, and session-log provenance.
- 1cfdce9: Add SDK-owned edit checkpointing for Write/Edit tool mutations with `/rewind` list and code restore commands.
- f61e2cb: Add Qwen provider-owned Responses API support for built-in web search/fetch tools and pass provider-owned profile options through generic CLI/runtime configuration.
- 822a78b: Add self-hosting verification planning and atomic UTF-8 writes for built-in file mutation tools.
- 9817f99: Add active task context loading, formatting, and status update helpers for `.agents/tasks/*.md`.

### Patch Changes

- 16c3b6f: Persist and render provider-neutral per-turn usage summaries with pre-send context updates in CLI sessions.
- 4eca470: Render command tool output as bounded transcript previews and persist tool result metadata in SDK tool summaries.
- 90a2802: Render Edit tool summaries as context-aware diff hunks with structured truncation metadata.
- 26a1718: Preserve and render Edit tool diff metadata in persisted CLI tool summaries.
- e504d30: Route project memory through the model-visible `/memory` command descriptor instead of hidden automatic prompt injection.
- 0e0e533: Remove obsolete automatic memory policy configuration and top-level automatic memory orchestration exports from the SDK public surface.
- Updated dependencies [16c3b6f]
- Updated dependencies [b80e51e]
- Updated dependencies [26a1718]
- Updated dependencies [f61e2cb]
- Updated dependencies [822a78b]
  - @robota-sdk/agent-core@3.0.0-beta.57
  - @robota-sdk/agent-session@3.0.0-beta.57
  - @robota-sdk/agent-executor@3.0.0-beta.57
  - @robota-sdk/agent-tools@3.0.0-beta.57

## 3.0.0-beta.56

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.56
  - @robota-sdk/agent-executor@3.0.0-beta.56
  - @robota-sdk/agent-session@3.0.0-beta.56
  - @robota-sdk/agent-tools@3.0.0-beta.56

## 3.0.0-beta.55

### Patch Changes

- 38a72bf: fix: resolve ESLint tsconfig parsing errors and improve pnpm CI reliability
  - Add tsconfig.eslint.json to all packages for per-package ESLint runs
  - Migrate typecheck from pnpm -r exec tsc to per-package typecheck scripts
  - Add --if-present to all recursive pnpm run scripts
  - Fix React type imports, dynamic imports in tests, Express.Multer types

- Updated dependencies [38a72bf]
  - @robota-sdk/agent-core@3.0.0-beta.55
  - @robota-sdk/agent-session@3.0.0-beta.55
  - @robota-sdk/agent-tools@3.0.0-beta.55

## 3.0.0-beta.54

### Patch Changes

- fix: resolve all typecheck errors across packages
- Updated dependencies
  - @robota-sdk/agent-session@3.0.0-beta.54
  - @robota-sdk/agent-core@3.0.0-beta.54
  - @robota-sdk/agent-tools@3.0.0-beta.54

## 3.0.0-beta.53

### Patch Changes

- refactor: monolith decomposition — all agent-\* files under 300 lines
- fix: PR #69 code review — session resume tool messages, type SSOT, fork isolation, settings crash, Notification removal, chat validation
- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.53
  - @robota-sdk/agent-session@3.0.0-beta.53
  - @robota-sdk/agent-tools@3.0.0-beta.53

## 3.0.0-beta.52

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.52
- @robota-sdk/agent-session@3.0.0-beta.52
- @robota-sdk/agent-tools@3.0.0-beta.52

## 3.0.0-beta.51

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.51
- @robota-sdk/agent-session@3.0.0-beta.51
- @robota-sdk/agent-tools@3.0.0-beta.51

## 3.0.0-beta.50

### Patch Changes

- fix: reinsert repository/homepage/bugs in correct field order
- Updated dependencies
  - @robota-sdk/agent-tools@3.0.0-beta.50
  - @robota-sdk/agent-core@3.0.0-beta.50
  - @robota-sdk/agent-session@3.0.0-beta.50

## 3.0.0-beta.49

### Patch Changes

- fix: add repository, homepage, bugs metadata to all publishable packages
- Updated dependencies
  - @robota-sdk/agent-tools@3.0.0-beta.49
  - @robota-sdk/agent-core@3.0.0-beta.49
  - @robota-sdk/agent-session@3.0.0-beta.49

## 3.0.0-beta.48

### Patch Changes

- fix: record individual tool-start/tool-end in history + fix streaming tool display
  - Individual tool-start/tool-end events recorded as IHistoryEntry for persistence
  - TuiStateManager.onToolEnd uses findIndex (first match only, not all with same name)
  - MessageList hides tool-start/tool-end entries (not rendered as System:)
  - @robota-sdk/agent-core@3.0.0-beta.48
  - @robota-sdk/agent-session@3.0.0-beta.48
  - @robota-sdk/agent-tools@3.0.0-beta.48

## 3.0.0-beta.47

### Minor Changes

- feat: ITransportAdapter unified interface + headless transport + CLI adapter pattern
  - ITransportAdapter interface in agent-sdk (name, attach, start, stop)
  - InteractiveSession.attachTransport(transport) method
  - createHttpTransport, createWsTransport, createMcpTransport, createHeadlessTransport factories
  - CLI print mode uses adapter pattern: session.attachTransport(transport)
  - agent-transport-headless: text/json/stream-json output, stdin pipe, exit codes
  - --output-format, --system-prompt, --append-system-prompt CLI flags

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.47
- @robota-sdk/agent-session@3.0.0-beta.47
- @robota-sdk/agent-tools@3.0.0-beta.47

## 3.0.0-beta.46

### Minor Changes

- feat: session continue/resume — persist, restore, and switch sessions
  - ISessionRecord.history field (required) for UI timeline restoration
  - Session.injectMessage() for AI context restoration on resume
  - InteractiveSession: sessionStore, resumeSessionId, forkSession, getName/setName
  - CLI: --continue, --resume, --fork-session, --name flags
  - TUI: /resume (session picker), /rename (session naming)
  - ListPicker generic component with viewport scrolling
  - Session name display: input border title, terminal title, StatusBar
  - Session picker: cwd filtering, date+time, response preview
  - React key remount for instant session switching

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-session@3.0.0-beta.46
  - @robota-sdk/agent-core@3.0.0-beta.46
  - @robota-sdk/agent-tools@3.0.0-beta.46

## 3.0.0-beta.45

### Patch Changes

- refactor: transports consume InteractiveSession only — commandExecutor param removed
  - Add InteractiveSession.listCommands() for transport tool discovery
  - All transports use session.executeCommand() instead of separate commandExecutor
  - Simplified factory signatures: only InteractiveSession required
  - @robota-sdk/agent-core@3.0.0-beta.45
  - @robota-sdk/agent-session@3.0.0-beta.45
  - @robota-sdk/agent-tools@3.0.0-beta.45

## 3.0.0-beta.44

### Patch Changes

- feat: IHistoryEntry universal history architecture + test quality cleanup
  - IHistoryEntry as universal history type across all 4 packages (core → sessions → sdk → cli)
  - Tool summary stored as event entry in history (category: 'event', type: 'tool-summary')
  - TuiStateManager pure TypeScript class for CLI rendering state
  - MessageList renders IHistoryEntry[] with Tool:/System:/You:/__PRODUCT_DISPLAY_NAME__: labels
  - Display order fixed: Tool → __PRODUCT_DISPLAY_NAME__ (both streaming and abort)
  - Remove 25 tautological, duplicate, and hardcoded tests

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.44
  - @robota-sdk/agent-session@3.0.0-beta.44
  - @robota-sdk/agent-tools@3.0.0-beta.44
