# @robota-sdk/agent-session

## 3.9.0
### Minor Changes

- Share session error codes across clients and hosts. Generate safe IDs with `createSessionId` from the session package and reuse its Node record handling.

### Patch Changes

- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-os@3.5.1
  - @robota-sdk/agent-core@3.9.0
  - @robota-sdk/agent-interface@3.9.0

## 3.8.1
### Patch Changes

- Updated dependencies [de81413]
  - @robota-sdk/agent-core@3.8.0
  - @robota-sdk/agent-interface@3.8.1

## 3.8.0
### Minor Changes

- 2fe675c: Give confined shell commands and goal checks a private `TMPDIR` per session and remove it at shutdown. Linux keeps literal `/tmp` writes on a private mount per command. On macOS, use `"$TMPDIR"` instead of a shared folder. An explicit write grant can still name a shared folder. Hidden paths stay protected against reads, writes, moves and replacement.

### Patch Changes

- Updated dependencies [b279f8c]
  - @robota-sdk/agent-interface@3.8.0

## 3.7.0
### Minor Changes

- a9002fa: `Session.shutdown()` resolves only when no hook of the session runs any more. Beside `SessionEnd`, which fires as soon as the record is saved, it now waits for the hooks that nothing awaited: `SessionStart`, `PreModelCall`, `PostModelCall`, `PermissionDecision`, `PostToolUse`, `PostCompact`, `Stop` and `StopFailure`. One of them that is slow delays only the end of `shutdown()`. `run()` returns before them as it did, and their failure is still only logged. The wait is as long as the hook's executor allows, 600 seconds by default for a command hook and 10 for an HTTP hook, so a host that has to leave sooner bounds its own wait.
  
  `Session.whenBackgroundHooksSettled()` resolves once those hooks have ended.
- f66e8de: `NodeSessionStore` takes `maxHeldRecords`: how many records a store that seals remembers so it can save them while the keys are locked, beside those of the sessions it runs. It stays 32 when not given. `StoredSessionRecords` takes it with the refusal words, and `IStoredSessionRecordsOptions` names both.
- 391d531: `Session.shutdown()` and `whenBackgroundHooksSettled()` wait for every hook fired for the session without being awaited, whichever package fires it: `SubagentStart`, `SubagentStop`, `WorktreeCreate`, `WorktreeRemove`, and the hooks of a subagent or fork that runs in the same process. Before, they knew only the hooks the session fired itself, and the others could still run after the shutdown. `agent-core` exports the owner, `BackgroundHooks`, and `Session` accepts one as `backgroundHooks`. The options of `createWorktreeSubagentRunner` state `trackBackgroundHook`, which hands its hooks to that owner.

### Patch Changes

- 496b355: An SDK package installs the other `@robota-sdk` packages it needs at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.
  
  None of them is left to install as a peer: `agent-interface`, `agent-mcp` and `agent-tools` bring `agent-core`, `agent-roundtable-robota` brings `agent-core` and `agent-session`, and `agent-transport` brings `agent-keyring` and `agent-remote-pairing`.
  
  An application that names several SDK packages itself takes versions that agree on every SDK package they share, as the latest versions of all of them do, and saves them exactly. When the versions are mixed, a second copy of a package is installed, which `npm ls` shows.
- Updated dependencies [2b4fc6c]
- Updated dependencies [b8621df]
- Updated dependencies [713468b]
- Updated dependencies [a2bbe73]
- Updated dependencies [e68a562]
- Updated dependencies [0cd8c5a]
- Updated dependencies [71498bc]
- Updated dependencies [cee8b0a]
- Updated dependencies [1d1cc45]
- Updated dependencies [391d531]
- Updated dependencies [450a64f]
- Updated dependencies [496b355]
- Updated dependencies [1f88133]
- Updated dependencies [2fa3f94]
  - @robota-sdk/agent-core@3.7.0
  - @robota-sdk/agent-os@3.5.0
  - @robota-sdk/agent-interface@3.7.0

## 3.6.0
### Minor Changes

- 98e3f50: A session's writer marker is a file its writer keeps locked, so whether that writer still runs is asked of the kernel. A session whose process was killed opens again at once, in the next container of the same machine too, and a writer that runs is never displaced: a forced release of its marker is refused while it runs on this machine. The folder of a tool-result spill store is owned the same way.
  
  Lending a session to another process no longer hands the marker over. The lender holds it, the process given the nonce claims the id by holding the same marker, and the marker stands until both have let go; `ISessionLease.end()` lets the lender's hold go and no longer takes the id from a borrower that still runs. A claim under a lease that has ended is refused as `released`.
  
  A refusal says a holder that is alive "is open in another process (pid N on HOST)" and one that cannot be checked "may be open on another machine (HOST)", and names the release command only for the second. `ISessionWriterHolder` loses `startTime`, and its `liveness` is `alive` or `unknown`: a marker nobody holds is taken, never refused. A refusal of a lent id no longer names the borrower's pid. The third argument of `SessionClaimedError` takes `ownPid` instead of `ownProcess`.
  
  `@robota-sdk/agent-session/node` passes on `createProcessScopedDirectory` from `@robota-sdk/agent-os/node-lock`, beside `createProcessOperationLock`, and the types of the two: `IProcessScopedDirectory`, `ICreateProcessScopedDirectoryOptions`, `IProcessOperationLock` and `IProcessOperationLockHandle`. `StoredSessionRecords` takes markers of the new port shape and no operation lock.
  
  A writer marker or a spill folder an earlier version left reads as unknown: the session answers "may be open on another machine" until the marker is released by force, and the folder stays until it is removed by hand. No `.guard` file is kept beside a marker any more.

### Patch Changes

- Updated dependencies [05a1a80]
- Updated dependencies [c9c8693]
- Updated dependencies [22591e6]
- Updated dependencies [d135313]
  - @robota-sdk/agent-core@3.6.0
  - @robota-sdk/agent-interface@3.6.0
  - @robota-sdk/agent-os@3.4.0

## 3.5.1
### Patch Changes

- 9b40ce9: A goal's verification and pull request no longer use git settings the agent changed. git runs programs its settings name, such as a clean filter, and the host runs git outside the sandbox. The settings the repository, and each one inside it, had when the goal started are saved with the goal as digests. When one was added, changed or removed, the goal does not end satisfied, nothing is pushed, and the message names the setting. A goal that is continued later is held to the same settings. Common settings that name neither a program nor a place, such as `user.name` or `pull.rebase`, may change, and so may the person's own settings outside the repository. The host runs no hook of the repository. A goal with requirements now needs git 2.26 or newer. A host with its own `IGoalCheckPort` has to follow its contract: `readSource(signal, settings?)` always returns a reading, without `source` where there is no repository or no commit yet. The reading's own `settings` are the ones it was read with; the `settings` passed in are the ones the goal started with, and `readSource` throws, before git uses them, when the repository's are no longer those.
- Updated dependencies [70b529b]
- Updated dependencies [9b40ce9]
- Updated dependencies [03307e9]
- Updated dependencies [ce0b15f]
  - @robota-sdk/agent-core@3.5.1
  - @robota-sdk/agent-interface@3.5.1

## 3.5.0
### Minor Changes

- afeec4f: A goal can carry requirements: `setGoal(objective, { requirements: { checks, commit } })`. When the agent reports the goal satisfied, the host runs the checks as the session's own shell commands run, on one unchanged source, and only a pass ends the goal; a failure goes back to the agent as the next iteration. The goal state keeps the requirements, the starting source and the latest verification.
  
  Headless goal runs report one result that is a success only for a satisfied goal: an interrupted, refused or failed run no longer hangs or exits 0, JSON output is JSON only and carries the goal state and the last reply, `continueGoal` goes on with an unfinished goal, and `onEnded` lets a product add to the result. A turn left from an earlier goal no longer advances a new one, and how a goal ended stays in the record when its session is resumed.
  
  `buildGoalStartPrompt` takes the goal instead of its objective. The unused `planSelfHostingVerification` and `transitionSelfHostingLoop` are removed.

### Patch Changes

- Updated dependencies [bd7faba]
- Updated dependencies [afeec4f]
  - @robota-sdk/agent-interface@3.5.0

## 3.4.1
### Patch Changes

- e3dd4b9: `Session.getMessageCount()` returns the messages the conversation holds, as its saved record counts them, instead of the turns completed in this process. A resumed session no longer reports zero messages in `/cost`, a cleared one reports zero, and `/compact` reports the messages it removed.
- Updated dependencies [ff74893]
  - @robota-sdk/agent-core@3.5.0

## 3.4.0
### Minor Changes

- 31f81c8: A managed-run provider declares its continuation as one value: `continuation` is `{ mode: 'fresh' }`, `{ mode: 'live', release }` or `{ mode: 'restartable', release, position, sealed }`. The host calls `release(connectionId)` once for each connection it ends (a clear, a rewind, a begun turn that ends unattested, a connection a preparation reported as ended, shutdown) and `sealed(binding)` once the host acknowledged saving the position `position(binding)` proved. `isolatesHelperRequests` is a required boolean and `stopWithinMs` and `close()` are required; `restartFromCheckpoint`, `captureRestartPosition`, the optional `continuation: 'live-process'`, `dispose` and the optional `close` are removed. The scripted managed provider takes `continuation: 'fresh' | 'live' | 'restartable'` and reports the connections released and positions sealed.
  
  `Session.invalidateManagedContinuation()` is replaced by `Session.endManagedContinuation(ended)`. A managed turn refused because its conversation's continuation ended now throws `ManagedContinuationEndedError` (code `MANAGED_CONTINUATION_ENDED`) carrying `ended`: `turn-unattested`, `provider-state-gone`, `history-changed`, `tools-changed`, `workspace-rewound` or `restart-unavailable`, in place of an `EXECUTION_RECOVERY_REQUIRED` refusal with only a message.
- a425bdf: Effort is read from the serving provider when asked. `Session` and the framework's `ICommandSessionModel` expose `getModelEffortCapability()`, the effort levels the provider declares for the active model. `/effort` reads that capability and the session's selection when it runs, so its choices follow `/model`, a level the model lacks is refused with the supported list, and a model with no effort entry reports that it has no effort levels. `createEffortCommandModule()` takes no capability.
  
  `@robota-sdk/agent-framework` removes `resolveModelEffort`, `IModelEffortResolution`, `IModelEffortInputs`, `TEffortDisposition`, `TEffortSource`, `ICommandEffortAdapter` and `ICommandHostAdapters.effort`. The headless runner and channel option `effortResolution` becomes `reportEffort`, which reports the session's effort resolved by its provider. The CLI folds its own effort sources and no longer imports the framework resolver.
- 904c8bb: The neutral layers name no model and invent no provider. `ISessionOptions.model` is required (and so is `SessionHostOptions.model` of `agent-roundtable-robota`, which is derived from it): a `Session` built without one throws instead of sending a Claude model name to whichever provider it holds. The settings loader resolves no provider when no profile is current and no model when the profile names none (`IResolvedConfig.provider` and its `model` are optional), and `createSession`, `createQuery` and the runtimes built on them fail by name when neither the `model` option nor the settings name one. `createProgrammaticAgent` and `createInteractiveRuntime` gain a `model` option, and the scripted test harness names its own scripted model.
  
  Short model names in an agent definition are injected, not built in. `createSubagentSession` loses its Anthropic `sonnet`/`haiku`/`opus` table and resolves a definition's model through the new `modelAliases` option, a map keyed by provider name (`TModelAliases`) threaded through session assembly, the agent tool's dependencies and `ISubagentWorkerComposition` of `agent-subagent-runner`. A name the map defines only for other providers is refused by name, and with no map a name is sent as written. `IInProcessSubagentRunnerDeps` gains a required `model`: the model the parent session runs on, which child-process subagents are started with.
- 409f7ae: A usage observation is the only stored usage record. A turn, each call a session makes beside its turns (a title, advice, a permission verdict, a compaction) and each child run is one observation, named by its source; the session no longer writes `usage-summary`. `IUsageSource.scope` `side` replaces `tool`, `IUsageSnapshot.source` is removed, `IUsageObservation.turnId` is optional (present for a turn and for a unit that ran inside one), and `IPersonalUsageCoverage.invalidObservations` replaces `legacyObservations`. A stored usage entry that does not decode, or is in a shape the session no longer writes, is counted as invalid and adds nothing; it is never read through a second path. `agent-session-analytics` reads usage through `decodeUsageObservation` and `decodeProviderCallTrace`, takes a turn's observation as the timeline boundary, and no longer matches a turn's observation to a summary by content. `agent-framework` removes `getSessionUsage`, `ISessionUsageRecord` and the session role's `getSessionTokenUsage` (and `agent-session` its `getSessionTokenUsage`), adds `onProviderCall` to the interactive session options for a host that meters, and adds `getFullHistory` to the command host's session access. `/cost` composes the per-source usage reducer over the session's recorded history, so it and the usage report give the same totals, lists a side call under its own source, and says how many parts could not be priced; `agent-product` now depends on `agent-session-analytics`. The terminal prints one usage line per turn from its observation and none for a side call, and the usage dashboard says how many usage records could not be read.
- ae4f3fe: A managed turn is prepared, then admitted in one step, and enters through its own method. `IManagedRunProvider.prepare(input, signal)` replaces `run` and `validateConfig`: it answers `{ kind: 'ready', turn }` (the turn's `run(host)` resolves the attested outcome) or `{ kind: 'refused', reason: 'connection-ended' | 'provider' }`, and changes nothing a refused or cancelled turn would have to undo. `IManagedTurnInput` is now `history`, `prompt`, `tools`, `model`, `binding` and `restart`; the prompt is no longer part of the history it is prepared against, and `options`, `messages`, `restartPosition` and `checkpointNativeRestart` are gone. `IManagedTurnAdmission` is `check`, `assertActive`, `begin` and `settle`; `assertHistory` and `beforeNativeInput` are removed, and `begin` runs in the same synchronous step as, and immediately before, the commit of the turn's user message.
  
  `ConversationAgent.runManagedTurn(input, admission, options)` replaces `IRunOptions.managedTurn`; its options type `IManagedRunOptions` is exactly what the managed option table honours, and `run()` on a managed agent refuses by capability. A preparation that finds its connection ended refuses the turn with `ManagedTurnRefusedError` and reason `connection-ended`. A cancelled turn that kept no partial now commits an empty interrupted assistant message of the host's own, which its settlement names. The scripted managed provider and conformance cases follow the new port (`TManagedRunStep`, a `preparing` option, `started()`), and the managed run harness takes an `admission` override.
  
  The Session retires a saved restart position inside `begin` instead of before the prompt hooks: a Session lost during the hooks restarts from the position, one lost after `begin` is refused. A connection that ended during preparation leaves the saved prefix as the only way to continue.
- 6171f8e: `ISessionOptions.onProviderCall` hands the host each settled provider call as the `TProviderCallObservation` agent-core's reader rebuilds from the run's event; a call ID that is not a UUID still reaches it. The session no longer re-emits `provider_call_completed` on its event bus. Removed: the `IProviderCallTraceObservation` export.
- 95e7fa9: A restart position is now claims and state. `IManagedRestartPosition` is `{ claims, state }`: `claims` name what the host checks against its saved conversation (`after` `completed`, `rejected` or `interrupted`, the final `messageId`, and for an interruption the `promptDigest` and `replyDigest` of the saved prompt and partial reply), and `state` (`{ kind, version, value }`) is the provider's own, stored and handed back unread. The native session and message identifiers, the transcript digest and the interruption proof are removed from the host's vocabulary.
  
  agent-core: `assertSettledManagedExecution` is removed. `readManagedExecution(records, { executionId, settledBy? })` replaces it on the same walker `commitManagedToolFrame` uses and returns the frame and action identities, the route and the owner stamps without judging them, so a host changes its stamp without a core edit (`IManagedExecutionRead` is new).
  
  agent-session: the Session checks its own stamp, verifies the claims and decodes the sealed checkpoint by its declared keys. `verifyManagedRestart` (new) replaces the internal loader and returns `{ ok, checkpoint }` or a `TRestartRefusal` reason; `TRestartRefusal` is now the union `no-position`, `unreadable`, `outcome`, `provider`, `provider-version`, `model`, `workspace`, `tools`, `conversation`, `journal` or `claims`, and `ManagedContinuationEndedError.restart` carries it instead of `{ reason }`. `IManagedRestartCheckpoint` has no `version`, its `outcome` is `completed`, `rejected` or `interrupted`, and it carries a `positionDigest`; a checkpoint sealed by an earlier build reads as `unreadable` and is refused. `ISessionExecutionJournal.managedRestart` is replaced by a required `restartPosition` (`current`, `advanceIfNone`, `retireIfCurrent`), `seal` takes and `IExecutionSeal` returns opaque `evidence` in place of `managedCheckpoint`, and `ISessionJournalPort` (new) is a journal with a no-argument `assertWriter`, which `ISessionRecoverableRunOptions.managedRestartHost` now takes. `sealRestartPosition` and `retireRestartPosition` hold the ordering rule: the seal is durable before the position names its execution, and a second position is refused while one is current. `NodeExecutionJournalStore.connectionDirectory` gives a host one private directory per connection, removed with its session.
  
  `TManagedContinuation` documents that `release` is called once for each connection the host ends, since a restart reuses the saved binding's connection id.
- b116aa0: Every layer asks the provider's capability statement instead of probing its kind. The SDK packages no longer raise `ManagedRunUnavailableError` or `ManagedHelperProviderError`; they remain exported only for packages still built against published pins. A refusal is the `ExecutionCapabilityError` that names the capability and the use (`modelRequests` for a helper, subagent, fallback model, title, model-backed hook or pre-built session; `compaction`; `reconfiguration`; `requestOptions`). The managed option rules (`assertManagedOptions`, `TManagedOptionRule`, `TManagedOptionTable`) are exported so a host holds its own table. The Session keeps a table over its per-turn run options and refuses by the option's own name (`ephemeralSystemContext`, `peerTurn`, `toolChoice`, `traceContext`) before the core is reached. A provider without compaction gets a tracker with the trigger off, and a numeric auto-compact threshold for it is refused. A provider or model change the provider's reconfiguration does not allow is refused with the reason and the conversation continues, where it used to end the live continuation without a word; `applyModelOptions` refuses effort, temperature and output limits by `requestOptions`. The interactive session closes a provider the Session refused. `getExecutionCapabilities()` joins the command session identity port and `switchProvider(profileName)` joins the command host's session access (`InteractiveSession.switchProvider` is public). `/model` to another profile and `/provider switch|edit` now perform the swap themselves instead of returning a `provider-hot-swap` host action, and write the previous settings back when the Session refuses, so a refused change persists nothing. The roundtable adapter refuses a provider without `requestOptions` as an unmetered caller.
- aee76c3: The session plans against the window its provider declares. `ContextWindowTracker` takes a reader of the window and loses `setModel`; the session reads the host's `contextMaxTokens`, else what the provider it holds states for the active model, so a model switch or a provider swap is followed, and forwards `contextMaxTokens` to the agent so core plans against the same number. A model nobody states a window for reports usage without a maximum and never compacts automatically. `createSession` and the interactive session options accept `contextMaxTokens`. `FallbackProvider` answers `modelLimits` and `modelPrice` for the model serving the run's route, applies the context-window check to a fallback when the chain reaches it using the windows the instances declare, and loses `contextWindowOf`. `IAdvisorTarget` loses `contextWindow`; the advisor sizes its request from its target's own declared window and declines by name when there is none.
- d0da9a8: A Session holds its own journal. A managed provider is built with `executionJournal` (the conversation's journal and the proof this process may write it) and a Session without one is refused with the reason; `Session.run` then routes a managed turn itself, refuses behind unfinished executions, seals each execution when the turn settles and offers `refreshUnresolvedExecutions` and `abandonUnresolvedExecutions`. Emptying the conversation retires the saved native position and restoring keeps it, `Session.getExecutionProvider` is the one provider accessor and `runRecoverable` refuses a managed provider.
  
  Removed from `@robota-sdk/agent-session`: `runJournaledTurn`, `abandonUnresolvedExecutions` and `revokeSessionManagedRestart` as functions, `IJournaledSessionRunOptions`, `retireRestartPosition`, `sealRestartPosition`, the `helperProvider` and `permissionClassifierFromHelper` session options, `Session.getProvider`, `Session.getHelperProvider`, `Session.holdUnresolvedExecutions` and `Session.releaseUnresolvedExecutions`, and the `managedRestartHost` and `sealManagedCheckpoint` run options. The framework keeps the helper provider, builds the classifier and the title route from it, and hands the Session its journal.
- 93e2d49: A session makes requests beside its turns through one port. Added: `Session.sideCall(purpose, request)`, whose observations reach `onProviderCall` like a round's. A compaction's summary request is now an observed side call (`compaction`), and `CompactionOrchestrator` requires a `sideCall` option. Changed: `IPermissionClassifier.classify(call, signal)` is now `classify(call, sideCall, signal)`, so a classifier holds no provider and its verdict requests are observed; `AutoModeGate` takes the port as its second constructor argument and `IPermissionEnforcerOptions` gains `sideCall`, required with a classifier. The auto-mode classifier answers on the session's current provider with the session's current model, so a provider swap moves its verdict requests too; only an explicit helper keeps the model the classifier was built with.

### Patch Changes

- be9b990: A delegated run reports its spend to its parent. The agent background-task result gains `spendByModel`, the run's settled provider calls folded by the model that answered with core's fold. The in-process runner and the child-process worker collect their session's calls through `onProviderCall` (now accepted by `createSubagentSession`), and the parent records the child's usage observation with one share per model and the folded cost, so a child's billed calls stay billed and its unpriced calls are counted as calls instead of one unpriced run. The framework exports `createChildSpendCollector` and `createSubagentSession` accepts `onProviderCall`. The session record decoder accepts the new result member.
- 403330d: A context state can say that no window is known. `IContextWindowState.maxTokens`, `usedPercentage` and `remainingPercentage` become optional and are stated together or not at all; `IUsageSnapshot.contextMaxTokens` and `contextUsedPercentage` likewise, and the wire compaction event's `beforeUsedPercentage` and `afterUsedPercentage` are optional. Readers of these members must handle their absence. The session log codec and the personal-usage decoder accept the share all present or all absent and report anything else. A side request and a source-attributed usage summary no longer record a zero maximum, and `/context`, `/compact`, the terminal status bar and usage summary, and the web status control print the used tokens alone when there is no maximum.
- bdf4381: A provider states what it lets the host do in one place. `executionCapabilities(provider)` answers `IExecutionCapabilities` (model requests, request options, reply streaming, compaction, reconfiguration, parked approvals, and `continuation`: `history`, `none`, `live` or `restartable`); `isExecutionCapabilities` recognises it after it crosses the wire; `requireCapability` and `modelStepProvider` refuse with the new `ExecutionCapabilityError`, which names the capability and the use. `ManagedProtocolError` and `ManagedTurnRefusedError` join it as execution control errors, so a refusal raised inside a tool body ends the run instead of becoming a tool failure. A managed run refuses each run option, agent setting and default-model setting its provider cannot honour by the option's own name, from option tables that must list every key. `IModelStepProvider` and `TDiscriminatedExecutionProvider` are removed; the provider slot is `TExecutionProvider`. A session no longer hands a managed provider a reply-streaming callback it cannot feed.
- 2a6dd53: Resume a paused auto-mode classifier when a person approves a managed turn's call in place, so the next call is judged by the classifier again instead of asking the person each time.
- 71d27f3: A refused native restart now says which check failed. A turn cancelled before it reaches the native process no longer loses a verified restart position, and a restart position that cannot be saved is written to the session log.
- 22c001c: Stop running the automatic compaction check under a managed provider, which cannot be compacted: a long managed conversation is no longer refused on every later turn, and its context state is still reported.
- 8c18842: A managed run is bounded like a model call. The configured provider timeout is the run's idle bound: the host restarts it on a new `activity` event, a usage report or a reasoning delta, and stands it still while a tool batch or approval is in the host's hands. A run still pending `stopWithinMs` after the host's abort is ended as a failure and its port is closed. A configured provider timeout now reaches a managed session instead of being dropped.
- 262abd6: A managed turn ends in one attested outcome and one settlement. `IManagedRunProvider.run` resolves `TManagedTurnOutcome` (a reply, an interruption of the host's own cancel, or a rejection by the model service before any reply or tool activity) as plain data the host reads without running provider code, and rejects only for what it cannot attest; a thrown value becomes a typed provider failure by its data. A rejection is recorded as a provider failure under the host's own sentence, so a 403 reaches the wire classification as an authentication failure, and the host hands the Session one `IManagedTurnSettlement` through `IManagedTurnAdmission.settle`, listing the frames and actions its journal acknowledged, a frame a cancel cut included. `advanceManagedBinding` and `managedFailureRecord` are exported.
  
  Removed from `@robota-sdk/agent-core`: `ManagedTurnInterruptedError` (return `{ kind: 'interrupted' }`), `IManagedTurnHost.settleFailure` and `IManagedTurnFailure` (return `{ kind: 'rejected' }`), `TManagedTurnResult` (return `{ kind: 'completed' }`), and the admission callbacks `onInterrupted` and `onSettledFailure` (implement `settle`). The `managedTurnOutcome` message metadata key is gone; a rejected turn's message carries `providerError`. The Session keeps a live continuation after an interrupted or rejected settlement and ends it for a thrown failure, whatever wraps the error on its way.
- 9b6be09: Preserve a managed conversation after a verified terminal API rejection before tool execution. Save and validate the exact native failure boundary for subsequent continuation.
- 0f0272c: Carry verified route-specific list-price estimates into session cost.
- d1b5e3f: Resume a saved managed conversation after a verified native interruption that preserved a partial reply and involved no tools.
- 0021fbf: The file session store offers a checked durable save. It flushes the record before replacing the previous one, then the directory it lives in and any directory the save created, and throws when a step cannot be confirmed instead of skipping it.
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
- Updated dependencies [bdf4381]
- Updated dependencies [763c1d1]
- Updated dependencies [9ef73d1]
- Updated dependencies [8c18842]
- Updated dependencies [d143817]
- Updated dependencies [0253725]
- Updated dependencies [262abd6]
- Updated dependencies [6421668]
- Updated dependencies [93e2d49]
- Updated dependencies [2603e05]
- Updated dependencies [409f7ae]
- Updated dependencies [f26dadb]
- Updated dependencies [ae4f3fe]
- Updated dependencies [74e7c11]
- Updated dependencies [6171f8e]
- Updated dependencies [0253725]
- Updated dependencies [2fb094c]
- Updated dependencies [f56a304]
- Updated dependencies [fef4f94]
- Updated dependencies [9b6be09]
- Updated dependencies [95e7fa9]
- Updated dependencies [0f0272c]
- Updated dependencies [37709a4]
- Updated dependencies [b116aa0]
- Updated dependencies [d1b5e3f]
- Updated dependencies [0021fbf]
- Updated dependencies [78a49ef]
- Updated dependencies [073bb9f]
- Updated dependencies [62de6ba]
- Updated dependencies [488ecc3]
  - @robota-sdk/agent-interface@3.4.0
  - @robota-sdk/agent-core@3.4.0

## 3.3.2
### Patch Changes

- f7ba655: Allow an opted-in managed provider to attach to a verified saved position under the session's writer claim. Retire the position before later work or a workspace rewind.
- 6e8159d: Allow opted-in managed providers to report a native restart position after the host saves the conversation and settles the tool journal.
- 56e764d: Record charges from the official OpenRouter Chat Completions endpoint once per request, including streamed turns and non-streamed session titles. Provider-call traces and usage exports distinguish reported billing from list-price estimates, including verified zero charges.
- b03404f: Authorize native transcript persistence only for managed turns with a durable writer claim, and carry the verified private transcript fingerprint in the completed checkpoint.
- Updated dependencies [f7ba655]
- Updated dependencies [6e8159d]
- Updated dependencies [56e764d]
- Updated dependencies [b03404f]
  - @robota-sdk/agent-core@3.3.6
  - @robota-sdk/agent-interface@3.3.5

## 3.3.1
### Patch Changes

- ecdf682: Refuse new tools before changing a live managed conversation, so it remains usable with its original tool set.
- b1be823: Tool approvals during a managed turn are now asked in place and saved as the wait and its answer, instead of failing the turn.
- b1be823: A managed turn the person cancels now keeps the conversation when its provider can stop the turn without ending its native process; the cut-off reply is kept as interrupted.
- c9d727e: Costs now price prompt-cache reads and writes at the rates each provider registers, and a part of the prompt with no declared cache rate bills at the input rate. Usage carries the cache write count beside the read count through the provider call, the session observation and the persisted trace. Gemini usage now counts thinking tokens as output, so those calls are priced instead of rejected, and reports cached prompt tokens as cache reads. These packages ship together.
- Updated dependencies [c9d727e]
- Updated dependencies [b1be823]
- Updated dependencies [b1be823]
- Updated dependencies [daf9fbd]
- Updated dependencies [c9d727e]
  - @robota-sdk/agent-core@3.3.5
  - @robota-sdk/agent-interface@3.3.4

## 3.3.0
### Minor Changes

- 91548d1: A session built on a managed provider isolates the host's helper requests from it. `createSession` accepts a managed execution provider together with an explicit model-step `helperProvider` (a managed one is refused with `ManagedHelperProviderError`; none is ever inferred from environment variables or defaults) and omits the provider timeout the managed run refuses. A managed provider may declare `isolatesHelperRequests`; only then, and only with a classifier built from the helper, does `auto` mode run, and otherwise it is refused with a message naming what to configure. Session naming uses the helper or leaves the session unnamed with one visible notice instead of failing silently. Compaction under a managed provider is refused with a reason and does not end continuation.
- 4df38ca: `@robota-sdk/agent-session/node` gains `NodeExecutionJournalStore`, a durable, append-only, fsynced and idempotent execution journal kept in the session store's directory (`journals/<session>/`). Each execution can be sealed (`completed`, `failed`, `abandoned`), which refuses further appends; a torn or corrupt journal is refused rather than repaired and can still be abandoned without being opened. The main entry exports the neutral `IExecutionJournalStore` / `ISessionExecutionJournal` ports and `ExecutionJournalStoreError`. Deleting a session in `NodeSessionStore` also removes its journals.
- b9a02ec: Managed turns can be journaled durably and recovered safely. `@robota-sdk/agent-session` adds `runJournaledTurn` (a managed turn through an `ISessionExecutionJournal`, sealed when it settles, refused behind an unresolved execution) and `abandonUnresolvedExecutions` (seals an unfinished execution as abandoned, so it can never be resumed, and reports what may already have happened outside), plus `Session.holdUnresolvedExecutions` / `releaseUnresolvedExecutions` for a crash the session's own history cannot show. `@robota-sdk/agent-framework`'s interactive session accepts a managed `provider`, an explicit `helperProvider` and an `executionJournals` store: a managed turn runs through the journal, a model-step turn is unchanged, unfinished executions found at start refuse input, and every code rewind ends the managed continuation. It gains `abandonUnresolvedExecutions()` on the command host and the `ABANDON_EXECUTION_COMMAND_DESCRIPTION` constant. `@robota-sdk/agent-product` adds the user-only `/abandon-execution` command, never offered to the model.
- 9d2777d: Managed-run providers are an opt-in, fail-closed execution form. A provider with `kind: 'managed-run'` owns its native loop and submits each complete tool batch to a turn-scoped host port; the host keeps admission, durable journaling and cancellation, and requires a readable journal and a claimed Session. By default only a fresh conversation runs. A provider that declares `continuation: 'live-process'` may continue later turns on the same live native process: `Session` holds an in-memory `IManagedConnectionBinding` (Session id, connection id, committed revision, settled-action frontier and used frame identities), gives it to the provider with each turn, and records the next revision only from acknowledged journal appends so a committed turn is never reported as failed afterwards. A continuation is refused, with a distinct message per cause, when the Session is reconstructed, the process was lost, a turn failed uncommitted, the provider, model, history or tool projection changed, or a frame or native call identity repeats an earlier turn's. It also ends on a provider or model swap, a history replacement and the new `Session.invalidateManagedContinuation()`, which a host calls after a code rewind. Compaction under a managed provider is refused without ending the connection.

### Patch Changes

- 1ce4329: The execution journal store takes its value codec from agent-core instead of a private copy.
- a9d1131: Every tool call of a run now receives the run's session id in its `IToolExecutionContext.sessionId`, including calls in parallel batches and in journaled continuations (`resume`, `resumeToolCalls`, which gain an optional `sessionId`). Before, only plugin hooks saw an id, so a tool that records its source conversation, such as a saved wiki claim, recorded none. A `sessionId` a direct caller sets on the context still wins. A session passes its own id when it resumes a run.
- Updated dependencies [1ce4329]
- Updated dependencies [91548d1]
- Updated dependencies [9d2777d]
- Updated dependencies [7e88f38]
- Updated dependencies [816a38c]
- Updated dependencies [a9d1131]
  - @robota-sdk/agent-core@3.3.4
  - @robota-sdk/agent-os@3.3.3
  - @robota-sdk/agent-interface@3.3.3

## 3.2.8
### Patch Changes

- 21d52f7: A session now stores the sections its system prompt was composed from, beside the prompt: each section's id, source and rendered length, in prompt order, plus a digest of the product's own harness text (`none` when a run carries none). `/context prompt` lists them with their sizes and `/context prompt <section-id>` prints one exactly as the model receives it. A prompt a caller supplied whole has no known composition and is reported as such, and a fork inherits its parent's sections with the prompt.
  
  Breaking for code that wires a session by hand: the rebuilder returned from session assembly now returns `{ message, manifest }` instead of a string, `Session.updateSystemMessage` takes the manifest of the message it replaces (omit it and the session reports none), and `ICommandSessionRuntime` gains `getSystemMessage` and `getSystemPromptManifest`. The `careful-reviewer` preset no longer documents a verification loop that never existed; its `selfVerification` is a prompt directive.
- Updated dependencies [21d52f7]
  - @robota-sdk/agent-interface@3.3.2

## 3.2.7
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.
- Updated dependencies
  - @robota-sdk/agent-core@3.3.1
  - @robota-sdk/agent-interface@3.3.1
  - @robota-sdk/agent-os@3.3.1

## 3.2.6
### Patch Changes

- 8242eff: Protect subagent log directories, refuse linked prompt-history targets, decode refused tool handoffs, and capture project files whose names start with two dots.
- Updated dependencies [8242eff]
- Updated dependencies [8242eff]
  - @robota-sdk/agent-core@3.3.0

## 3.2.5
### Patch Changes

- The previous version of this package was tagged but never published to npm, because `main` moved past its release commit first. This version carries the same consolidated package set from the current `main`, with comment and test-name cleanups and no behavior change.

## 3.2.4
### Patch Changes

- 327999e: The contract packages are now one package, `@robota-sdk/agent-interface`, with one subpath per family: `session` (and `session/testing`), `session-mobility`, `command`, `execution`, `analytics`, `transport` (and `transport/testing`) and `tui`. Import the subpath of the family you use (`@robota-sdk/agent-interface/session`); there is no root export. `@robota-sdk/agent-core` is now an optional peer dependency: `analytics` and `tui` need nothing, and a project that imports another family installs `agent-core` itself (the SDK packages that import those families declare it). The exported names and signatures are unchanged. `@robota-sdk/agent-interface-session`, `-session-mobility`, `-command`, `-execution`, `-analytics`, `-transport` and `-tui` no longer receive releases. The SDK packages that import a contract depend on `@robota-sdk/agent-interface`.
- 913d334: The host primitives are now one package, `@robota-sdk/agent-os`, with one subpath each: `file-authority` (and `file-authority/testing`), `node-lock` and `process`. Import the subpath you use (`@robota-sdk/agent-os/process`); there is no root export, and a bundle that imports `process` contains no native binding. Koffi is now an optional peer dependency pinned to `3.3.1`: a project that imports `file-authority` or `node-lock` installs it itself, and a project that imports only `process` installs nothing. The exported names and signatures are unchanged. `@robota-sdk/agent-file-authority`, `@robota-sdk/agent-node-lock` and `@robota-sdk/agent-process` no longer receive releases. The framework, session, tools, executor and subagent-runner packages depend on `@robota-sdk/agent-os`; the packages that used the file authority or the lock declare `koffi` themselves, so their installs are unchanged.
- 6953fad: On Windows, session-log sealing, prompt-history compaction and every other in-place rewrite now work instead of refusing every file. The file is confirmed by its file index, since a Windows path reports no device number, and the replacement is made after the catch-up because Windows will not rename over an open file. A prompt-history path that is a directory is now an error there, as on Linux and macOS, instead of an empty history.
- Updated dependencies [1f900da]
- Updated dependencies [327999e]
- Updated dependencies [913d334]
- Updated dependencies [bf901d7]
- Updated dependencies [44f28ee]
  - @robota-sdk/agent-core@3.2.3
  - @robota-sdk/agent-interface@3.3.0
  - @robota-sdk/agent-os@3.3.0

## 3.2.3
### Patch Changes

- Drop dangling tracker references (deleted backlog IDs, stage labels and closed issue numbers) from shipped comments, type declarations and runtime messages, so agents reading this package are not sent after tickets that no longer exist. No behavior change.
- Updated dependencies
  - @robota-sdk/agent-core@3.2.2
  - @robota-sdk/agent-interface-execution@3.2.3
  - @robota-sdk/agent-interface-session@3.2.3

## 3.2.2
### Patch Changes

- 8d05c9b: Allow compatible SDK dependencies to update independently.
- Updated dependencies [8d05c9b]
  - @robota-sdk/agent-interface-execution@3.2.2
  - @robota-sdk/agent-interface-session@3.2.2

## 3.2.1
### Patch Changes

- Updated dependencies [9e86321]
  - @robota-sdk/agent-node-lock@3.2.1
  - @robota-sdk/agent-core@3.2.1
  - @robota-sdk/agent-file-authority@3.2.1
  - @robota-sdk/agent-interface-execution@3.2.1
  - @robota-sdk/agent-interface-session@3.2.1

## 3.2.0
### Minor Changes

- e5ce7d6: Preserve restored background task identities and prepare scheduled tasks before resuming them. A resumed schedule activates only after the store confirms a complete save; an unknown result stops initialization without assuming which record is present. Paused schedules stay paused, and a normal shutdown retains scheduled tasks for the next resume.

  When a claimed session has a background manager, it requires an exclusively bound built-in manager. Scheduled tasks in a claimed session require the built-in scheduled runner and a verifiable writer claim. Restoring schedules also requires a store that supplies the restore transaction. Custom managers and scheduled runners remain available to unpersisted sessions, but their saved schedules cannot be resumed. A manager must reserve restored IDs before a session with stored tasks can resume; an already-used manager is refused for a restore.

  The built-in stores serialize claim verification and record replacement with cooperating marker transitions. This requires all writers sharing a session directory to use the operation lock; older writers must be stopped before upgrading. A same-user program that replaces the lock path can bypass this coordination. External commands do not have an exactly-once guarantee.

  When a claimed session detects that it no longer owns the writer claim, it stops admitting wakes and reports a failure without intentionally saving over the new owner. A claim lost after an effect check can still permit an external effect. In-flight subprocess cancellation is best effort, and a process that has already started may still have effects.
- ad5e9fb: Allow a verified owner driving an attached terminal to review an unverified stored session. Bind each decision to the attached surface and the exact claimed bytes, and discard it when the owner cancels or the link or keys are lost.

### Patch Changes

- 384a855: Coordinate cooperating Node processes with an operating-system-backed operation lock.
- Updated dependencies [e5ce7d6]
- Updated dependencies [12ab3f5]
- Updated dependencies [ffaf7d5]
- Updated dependencies [384a855]
- Updated dependencies [ad5e9fb]
  - @robota-sdk/agent-interface-session@3.2.0
  - @robota-sdk/agent-interface-execution@3.2.0
  - @robota-sdk/agent-core@3.2.0
  - @robota-sdk/agent-node-lock@3.2.0
  - @robota-sdk/agent-file-authority@3.2.0

## 3.1.2
### Patch Changes

  - @robota-sdk/agent-core@3.1.2
  - @robota-sdk/agent-file-authority@3.1.2
  - @robota-sdk/agent-interface-execution@3.1.2
  - @robota-sdk/agent-interface-session@3.1.2

## 3.1.1
### Patch Changes

- Updated dependencies [7e55f21]
  - @robota-sdk/agent-file-authority@3.1.1
  - @robota-sdk/agent-core@3.1.1
  - @robota-sdk/agent-interface-execution@3.1.1
  - @robota-sdk/agent-interface-session@3.1.1

## 3.1.0
### Minor Changes

- bc8de21: Every CLI process that builds a conversation store (session records, prompt history, tool-result
  spill, edit checkpoints) now records that it is running: an owner-only directory under `presence/` in
  its state root holding its pid, start time and how it was started, removed when it ends, including on
  a hangup, interrupt or termination. A subagent worker does the same when it binds the grant its
  parent sends. The next start removes one a killed process left once its pid has ended. A command that
  builds no store creates none, and a presence that cannot be created is reported once on stderr while
  the session goes on. A tool that lists the state root may see `presence/` while a process runs.

  `secure migrate [--dry-run]` and `secure compact` are reserved for secure mode, which cannot be turned
  on yet: until it can, both refuse with a fixed message and write nothing, and neither is listed in the
  usage. Neither is a slash command, a skill or anything a transport can reach.

  `@robota-sdk/agent-session` adds `compactPromptHistoryFile(path, { sealer })`, which rewrites the
  prompt history with every entry sealed, one per line, replaces the file by rename and catches up what
  terminals appended meanwhile, and `inspectPromptHistoryFile(path, { sealer })`.
  `@robota-sdk/agent-core/node` adds `inspectProcessScopedDirectories(parent, prefix)`,
  `ownerOnThisMachine(owner, current)` and `stageOwnerOnlyFile(path, content)`, and
  `createProcessScopedDirectory` takes `readStartTime` and `durable`.

  What to do: nothing.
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
- 04c3233: The universal parameter-schema subset gains size bounds: `minLength`, `maxLength`, `minItems`, `maxItems`, `minProperties` and `maxProperties`. They are enforced by `validateAgainstJsonSchema` and by `FunctionTool` (at the root too), persisted and reloaded in session records, and kept by MCP schema narrowing, so a server such as Exa no longer prints an unenforceable-schema diagnostic for them. A bound that is not a non-negative integer is dropped and reported. Per provider: OpenAI strict mode keeps `minItems`/`maxItems` and leaves the others off the wire with a Schema note, Gemini carries all six, standard JSON Schema surfaces carry them unchanged, and Anthropic's `output_config.format` omits them along with `minimum`/`maximum`, which it answers with a 400. `ISchemaClosureOptions` gains `omitKeywords`.
- fab48ad: The CLI keeps spilled tool results and the `/editor` buffer in owner-only, per-process directories of its state root instead of the shared operating-system temporary directory. They are removed when the run ends, including on a hangup, interrupt or termination, and the next start removes those a killed run left behind.

  `NodeToolResultSpillStore` and `createNodeToolResultSpillStore` take a `parentDirectory`: an existing owner-only directory the host owns, used as it is. A store there records its owner, is removed when the process ends without `shutdown()`, and can be cleaned up after a kill with the new `sweepStaleToolResultSpillDirectories(parent)`. The process-scoped directory helpers behind this are exported from `@robota-sdk/agent-core/node`.
- d8cb04f: Make the session package platform-neutral.

  - `@robota-sdk/agent-core` exports `isAbsolutePath`, `resolvePath` and `joinPath` — lexical path helpers that read the platform from the path text (a drive letter or `\\` is a Windows path, anything else POSIX) and never touch the process directory — and `utf8ByteLength`.
  - `@robota-sdk/agent-session`: `NodeSessionStore`, `NodeSessionLogSink`, `NodeSessionLogSource`, `NodeExternalPayloadSource`, `NodeToolResultSpillStore` (with `ToolResultSpillError`, `sweepStaleToolResultSpillDirectories` and its option and code types) and `NodePromptHistoryFile` (with `DEFAULT_PROMPT_HISTORY_BLOCK_BYTES` and `parsePromptHistoryLine`) moved to the new `@robota-sdk/agent-session/node`, which also exports `createNodeWorkspacePathResolver` and `registerProcessExitFlush`. The main entry no longer reaches a Node built-in, a Node global or `@robota-sdk/agent-file-authority`; the sealed-store and migration exports (`StoredSessionRecords`, `StoredLines`, `StoredPayloads`, `sessionSealingOf`, `assertSessionSealing`, the `seal*` converters, `migrateNodeSessionStore`, `migrateSessionLogDirectory`, `compactPromptHistoryFile` and their companions) are on `./node` too. `ISessionLogSink`, `ISessionLogSource`, the external-payload ports, `createSessionLogExternalPayloadReference`, `loadSessionForUpdate` and the sealed-session and claim refusals stay on the main entry.
  - `@robota-sdk/agent-session`: `hookTypeExecutors` is a required option of `Session`, `PermissionEnforcer` and `CompactionOrchestrator`; a missing list throws at construction instead of defaulting to the command and HTTP executors (pass `[new CommandExecutor(), new HttpExecutor()]` from `@robota-sdk/agent-core/node`, or `[]` to run no hook handler).
  - `@robota-sdk/agent-session`: three host pieces became options with no Node default. `homeDirectory` is no longer read from the operating system — absent, the home directory is unknown, so `~` and any home-relative target not provably inside it (`~/..`) are refused, and a path inside it is not expanded. `resolveInWorkspace` replaces the built-in symlink-following resolver — absent, a shell command with a path operand is not judged read-only. `canonicalizePath` replaces `realpathSync` in snapshot, journal and approval checks — absent, directories are compared as written. `FileSessionLogger` takes `registerExitFlush` instead of listening on `process`; it registers once per distinct function.
  - `@robota-sdk/agent-session`: the execution root accepts a Windows drive or UNC root on any host and rejects a drive-less rooted path (`\work`) on a Windows host, where it was accepted before; a payload reference's `relativePath` is always written with `/` (readers accept either separator).
  - `@robota-sdk/agent-roundtable-robota`: `SessionHostOptions` requires `hookTypeExecutors`, as it extends the session options.
  - `@robota-sdk/agent-framework` passes the Node home directory, workspace resolver, `realpathSync` and exit registrar, and the command and HTTP executors, wherever it builds a session, so the CLI behaves as before.
- 44e9640: Serialize cooperating session record mutations and marker transitions with a crash-released per-session operation lock. Marker construction now requires a host lock, and hosts must stop older writers before sharing their session directory with the new version. Forced release does not stop a running writer or its children.
- b56b5a9: Ship one build per package. The platform-neutral entries moved from `dist/node` to `dist`, and the second
  `dist/browser` build of `@robota-sdk/agent-core`, `@robota-sdk/agent-transport`,
  `@robota-sdk/agent-ui-web` and `@robota-sdk/agent-transport-webrtc-web` is gone: a neutral entry runs
  unchanged in every runtime, so a subpath's `exports` map `import` and `require` to the same files and no
  longer a `node` or `browser` condition (a Node-only subpath keeps `"browser": null`). Import specifiers
  and the code behind them are unchanged; only a deep import of `dist/node/*` or `dist/browser/*` breaks.
  `@robota-sdk/agent-transport/client` also ships a CommonJS build now.

### Patch Changes

- bc8de21: Rolling back through a session's first checkpoint now survives a resume. The next turn after such a
  rollback starts a fresh root line, as documented, but the saved session kept no pointer for that
  cleared head, so a resumed session continued the line that was rolled back. The session record now
  saves `activeBranch` as `{ branchId, checkpointId: null }` for it, and `IActiveBranchPointer.checkpointId`
  is `string | null`.

  What to do: code that reads `activeBranch.checkpointId` handles `null`, which means the head was
  cleared on purpose, not that the pointer is missing.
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
- bc8de21: `NodeToolResultSpillStore` and `createNodeToolResultSpillStore` require `parentDirectory`, an existing
  owner-only directory the host owns, and no longer fall back to a private directory under the shared
  operating-system temporary directory. Spilled tool results are conversation content, so they never go
  anywhere the host did not choose.

  What to do: pass your own owner-only directory (the CLI passes one in its state root). The store's
  directory in it is removed by `shutdown()`, when the process ends without reaching it, and, after a
  kill, by `sweepStaleToolResultSpillDirectories(parent)`.
- 0a677e9: Make model-native web search a provider construction option. Sessions no longer switch it on (`IAIProvider.configureNativeWebTools` is removed); an Anthropic profile enables it with `options.nativeWebTools.webSearch`, and a provider definition declares the hosted web tools it supports in `nativeWebTools`. The CLI turns native web search on by default for every definition that declares it, unless the profile sets `nativeWebTools` itself.
- 1c19435: Give every process marker publication a fresh generation so a session writer cannot mistake a later marker from the same process for its own when the filesystem reuses an inode. Existing marker records remain readable. All writers sharing a session directory must use the cooperating operation-lock protocol.
- Updated dependencies [bc8de21]
- Updated dependencies [51ad6a4]
- Updated dependencies [bc8de21]
- Updated dependencies [bc8de21]
- Updated dependencies [eabce48]
- Updated dependencies [bc8de21]
- Updated dependencies [eabce48]
- Updated dependencies [eabce48]
- Updated dependencies [bc8de21]
- Updated dependencies [82663df]
- Updated dependencies [bc8de21]
- Updated dependencies [04c3233]
- Updated dependencies [9bc13f9]
- Updated dependencies [830d3d2]
- Updated dependencies [0a677e9]
- Updated dependencies [5b46d43]
- Updated dependencies [fab48ad]
- Updated dependencies [ea0e424]
- Updated dependencies [0fec62f]
- Updated dependencies [b7b6cd0]
- Updated dependencies [8069d0e]
- Updated dependencies [f5e3057]
- Updated dependencies [d8cb04f]
- Updated dependencies [44e9640]
- Updated dependencies [b56b5a9]
- Updated dependencies [1c19435]
- Updated dependencies [4e4c92a]
  - @robota-sdk/agent-core@3.1.0
  - @robota-sdk/agent-interface-session@3.1.0
  - @robota-sdk/agent-interface-execution@3.1.0
  - @robota-sdk/agent-file-authority@3.1.0

## 3.0.7
### Patch Changes

  - @robota-sdk/agent-core@3.0.7
  - @robota-sdk/agent-file-authority@3.0.7
  - @robota-sdk/agent-interface-execution@3.0.7
  - @robota-sdk/agent-interface-session@3.0.7

## 3.0.6
### Patch Changes

- Tighten legacy world-readable session records to owner-only when the session store reads or lists them.
- Redact `authToken` values from persisted session logs and share artifacts.
- Updated dependencies [7c4eb0d]
  - @robota-sdk/agent-file-authority@3.0.6
  - @robota-sdk/agent-core@3.0.6
  - @robota-sdk/agent-interface-execution@3.0.6
  - @robota-sdk/agent-interface-session@3.0.6

## 3.0.5
### Patch Changes

  - @robota-sdk/agent-core@3.0.5
  - @robota-sdk/agent-file-authority@3.0.5
  - @robota-sdk/agent-interface-execution@3.0.5
  - @robota-sdk/agent-interface-session@3.0.5

## 3.0.4
### Patch Changes

  - @robota-sdk/agent-core@3.0.4
  - @robota-sdk/agent-file-authority@3.0.4
  - @robota-sdk/agent-interface-execution@3.0.4
  - @robota-sdk/agent-interface-session@3.0.4

## 3.0.3
### Patch Changes

  - @robota-sdk/agent-core@3.0.3
  - @robota-sdk/agent-file-authority@3.0.3
  - @robota-sdk/agent-interface-execution@3.0.3
  - @robota-sdk/agent-interface-session@3.0.3

## 3.0.2
### Patch Changes

  - @robota-sdk/agent-core@3.0.2
  - @robota-sdk/agent-file-authority@3.0.2
  - @robota-sdk/agent-interface-execution@3.0.2
  - @robota-sdk/agent-interface-session@3.0.2

## 3.0.1
### Patch Changes

  - @robota-sdk/agent-core@3.0.1
  - @robota-sdk/agent-file-authority@3.0.1
  - @robota-sdk/agent-interface-execution@3.0.1
  - @robota-sdk/agent-interface-session@3.0.1

## 3.0.0
### Major Changes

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
- 242a644: Require versioned, event-decoded session replay logs. Reject unknown, malformed, and unsupported
  entries instead of dropping them or inventing message fields. Replay-only session loads and lists
  report damaged logs explicitly. Legacy unversioned JSONL is not accepted; snapshot encoding remains
  unchanged. Persisted logs now use schema version 1, and all replay entry points share the session-owned
  decoder and preserve sidecar integrity failures.

### Minor Changes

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
- 4078a72: Model fallback chain. `--fallback-model a,b` (or the `fallbackModel` settings array; the flag wins) names up to three models a turn moves to when its model is overloaded, unavailable or failing on the server. An entry is a provider profile, `profile:model`, a bare model on the primary's provider, or `default`. The move happens only before any output has streamed, lasts for the current turn, and is shown as a system note; entries that cannot be built are passed over and entries outside the organization's `allowedProviders` are dropped with a notice. `FallbackProvider` in agent-framework implements it over the session's provider; `IChatOptions` gains `executionId`, `onModelFallback` and `preserveContextWindow`, `IAIProvider` gains optional `resolveModelRoute`, and the execution loop emits a `provider_fallback` event and attributes requests, call observations, committed replies, the response cache and usage to the model that answered. A turn that ran on more than one model records per-model `modelShares` on its usage observation, which personal usage reports split by model and provider. A `/provider` switch keeps the chain, read again for the new primary.
- 196a900: Permission rules can say more than one argument per tool.

  - **`Tool(name:value)` in deny and ask rules** matches a named top-level parameter, with `*` in the
    value (`Bash(run_in_background:true)`, `Agent(model:opus*)`, `github__create_issue(repo:acme/*)`).
    It is a parameter rule only when `name` is one of the tool's parameters, so
    `WebFetch(https://…)` keeps its meaning. A parameter the call omits never matches, and a
    non-scalar value is unevaluable, so the call asks. Allow rules may not use the form.
  - **A rule on the primary field** (`Bash(command:rm *)`) is reported at startup and asks on every
    call, instead of being silently ignored.
  - **Tool-name globs.** Deny and ask rules may glob the tool name (`github__*`). Allow rules may do so
    only after a literal `<server>__` prefix; an unanchored allow glob is refused at construction.
  - **A bare-name deny removes the tool from the model's context.** `Tool`, `Tool(*)` or a name glob
    withholds it from the offered set and the deferred-tool catalogue, live, instead of offering it
    and refusing every call. `IAgentConfig.isToolVisible` is the new seam.
  - **MCP canonical names keep the whole `<server>__` prefix when truncated**, so a server glob still
    names every tool of that server.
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
- d23c848: Built-in read-only shell commands run without a prompt.

  A Bash call is decided like a read, and runs without a prompt in every mode (`plan` included), when
  every command in it comes from the fixed read-only set (`ls`, `cat`, `grep`, `find` without actions,
  `git status`/`log`/`diff`/`show` and similar) and it also:

  - stays inside the workspace: every path operand resolves inside once symlinks are followed, as
    `Read` requires;
  - uses only printable ASCII syntax that bash, zsh, fish and PowerShell all read the same way.

  Deny and ask rules still apply first. A command that writes through a redirect, expands or
  substitutes anything, or runs git outside the session's repository takes the ordinary path.

  New exports: `isReadOnlyCommandLine` and `TResolveInWorkspace`. `IPermissionEvaluationContext`
  gains `resolveInWorkspace`, which `PermissionEnforcer` supplies.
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
- 9f46375: A session can save a pending tool approval and answer it after it is reopened.
  `Session.runRecoverable()` runs a prompt with a host-owned execution journal from
  `@robota-sdk/agent-core`. When a tool call needs approval, it returns `waiting` with the saved
  request (the exact action and its arguments) instead of asking a live approver.
  `Session.resumeRecoverable()` takes the answer and continues that execution without adding another
  user message; a session recreated with the same session ID, workspace, provider and model can do the
  same. Ordinary `run()` keeps asking for approval live.

  An approval covers only the action and arguments it was given; it never grants session-wide consent.
  Current permissions, hooks and task restrictions are still checked when the tool runs, and a saved
  denial holds even if the policy has since become more permissive. Reusing a response ID with
  different content is refused.

  While an execution waits, the session refuses new prompts. `Session.getPendingExecution()` returns
  its `executionId` and saved requests, also after a cancellation that ended the turn once the wait
  was saved. A resume refused before it continues, such as a stale response or a storage failure,
  leaves the execution pending for another attempt; once it has continued, a later failure ends it
  like an ordinary turn. `Session.abandonPendingExecution(executionId)` gives it up so the session
  accepts new input: nothing runs and nothing is written to the journal, its open tool calls are
  closed as failed in history, and that execution can no longer be resumed. The same journal also
  records compaction's model call before history changes, and a journal write failure stays a failure
  even when the turn is being cancelled.
- 94b2c87: A PreToolUse `command` hook can now steer a tool call, not only refuse it. The permission gate
  applies the winning `hookSpecificOutput.permissionDecision`:

  - `allow` skips the prompt a person would otherwise get. Deny rules, refusals from the mode, the
    `auto` mode classifier and asks that must reach a person (an `ask` rule, a protected path, a
    policy that asks about everything) still apply.
  - `ask` sends the call to a person even when the mode or a remembered consent would run it. The
    answer is not remembered, and with no one to ask the call is refused.
  - `defer` leaves the call to the normal flow, as before.

  Before this change these decisions were read and then ignored.

  `updatedInput` is still not applied: the call runs the input it was made with, and an `allow` sent
  with an `updatedInput` is not applied either, since it approved another input.

  `runHooks` (agent-core) now reads a decision and an `updatedInput` only from `command` hooks: a
  `prompt` or `agent` hook answers from a model that reads the tool input it judges, so it can only
  refuse. With several hooks, `ask` now outranks `defer` (`deny` > `ask` > `defer` > `allow`), and the
  reported `updatedInput` is the one sent with the winning decision.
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
- b078afa: Restore full-fidelity replay for session-log values externalized to content-addressed sidecar files.

  `agent-session` now exports a bounded, containment- and integrity-checked recursive payload resolver,
  hydrates JSONL logs at their read boundary, and rejects unresolved replay-substrate values during raw
  validation. `agent-provider-replay` reuses that resolver for direct construction and file loading so
  large recorded responses remain aligned with later calls.
- b078afa: Preserve complete resumable session records when the raw Session writer re-saves them.

  `IInteractiveSessionStore` is now the canonical persistence port, including its optional file-backed
  record-path capability. `agent-session` consumes the canonical record and store contracts directly and
  keeps its former type names only as compatibility re-exports.
- 2ebff01: Complete the public session-log event vocabulary for every production writer/reader event and pass
  the session-owned compaction trigger unchanged to PreCompact, PostCompact, logging, and callbacks.
- 7d9cc66: Preserve an explicitly supplied host tool scheduling policy through session assembly and CLI presentation modes, retaining permission admission and conservative handling of undeclared resources.
- 4b76cfa: NEUT-005 (wave 2): restore an actionable context-capacity hint at the surface tier, neutrally. The zero-dependency `agent-core` layer emits a product-neutral hard-capacity notice and exposes the `IAgentConfig.contextCapacityHint` seam (wave 1). This wave wires that seam end-to-end without baking product vocabulary into a neutral library:

  - `agent-session`: `ISessionOptions.contextCapacityHint` is forwarded into the ConversationAgent config (`buildConversationAgent`), making the core seam reachable from the consuming layer.
  - `agent-framework`: new `deriveContextCapacityHint(commandModules)` derives the concrete remediation wording from the surface's OWN registered command set (names a registered `compact` command → `"Run /compact and retry."`; `undefined` when none, leaving the neutral core default). It is applied automatically in interactive session assembly across the TUI, print, and `--serve` surfaces.
  - `agent-cli`: the default command set registers `/compact`, so end users regain the actionable hint.
  - `agent-interface-transport`: reworded the `'allow-project'` permission comment so it no longer hardcodes a storage path (the location is owned by the consuming layer), matching the `agent-session` twin.
- fcb0da3: PAYLOAD-2153: make external-payload replay stable across Linux, macOS, and Windows.

  - Add the domain-free `@robota-sdk/agent-file-authority` leaf with bounded, root-relative reads over retained native handles and a typed, path-safe refusal taxonomy.
  - Route session replay and framework project reads through the shared authority while preserving their existing domain-specific budgets, integrity checks, and error mappings.
  - Expose the canonical safe session-id predicate through the framework facade so CLI exact-session lookup stays within the SDK package boundary.
  - Package the pinned native bridge in clean-installed Node CLI archives and exact-host standalone Bun binaries, refusing unsupported or mismatched targets before artifact mutation.
- 9814afc: Type-SSOT convergence (TYPE-003; re-audit CONTRACT-002/003/011/012 + RUNTIME-47 + STRUCT-04). Behavior is unchanged — this is a type-level refactor. `ITokenUsage` (agent-core) is confirmed as the usage-triple SSOT: `ISessionUsageTotals` and `IBackgroundTaskUsage` become aliases, and every inline `{ promptTokens; completionTokens; totalTokens }` copy (service/orchestration/executor/remote-client shapes) now references the SSOT (structurally identical → patch). The subagent-job contracts derive from the background-task SSOT — `TSubagentJobStatus = Exclude<TBackgroundTaskStatus, 'paused'>`, mode alias, and a `Pick`-projection `ISubagentJobState` — with a compile-enforced parity test so a drifting hand copy can no longer exist. `@robota-sdk/agent-session` is minor because the public `ISessionRecord` type is now the typed `IInteractiveSessionRecord` alias (previously a relaxed `unknown[]` mirror): runtime behavior of `SessionStore` is identical, but downstream code that assigned loose payloads to the record's fields may need explicit casts at its own trust boundary (the framework store facade's `as unknown as` cast bridge is deleted). agent-session's duplicate `@robota-sdk/agent-core` deps/devDeps declaration is also removed (STRUCT-04).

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
- 30e5e50: Reject background runner results whose task ID or kind differs from the task being completed, and report the same mismatch as corruption when decoding a persisted session record.
- be0e53c: A tool instance shared by several sessions sends each call's span to the session that made the call.

  - **Before:** each session set its event service on the shared instance, so the span went to whichever session had set it last.
  - **`agent-core`:** `IToolExecutionContext` gains an optional `instanceEventService`. `FunctionTool` emits its span there when a call carries one.
  - **`agent-session`:** the permission wrapper keeps its session's service and passes it with every call.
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
- 10597b2: Apply command-hook PreToolUse input rewrites only after every enforcing hook evaluates the final
  input. Permission checks and tool execution share those arguments; rewrite cycles and replacements
  that a delegated or already-settled action cannot apply are refused.
- 2c612ba: Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- e706b43: Live telemetry can name its spans with the OpenTelemetry GenAI semantic conventions. Set
  `PRODUCT_TELEMETRY_SEMCONV` to `gen_ai` to export `invoke_agent`, `chat {model}` (client) and
  `execute_tool {tool}` spans with `gen_ai.*` attributes, keeping Robota-only facts as `agent.*`; or to
  `gen_ai/dup` to emit both attribute sets while dashboards move. The default, `agent`, exports exactly
  the spans it did before. An unknown value, or the setting while neither traces nor metrics are exported,
  refuses startup. Console traces under a GenAI mode print the same projected spans.

  The live prompt trace now carries each tool body's name (the session's tool-body observation includes it
  and the framework's live projection passes a label-safe name through); it reaches spans only under a
  GenAI mode and is never written to session history.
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
- c207a31: Keep automatic compaction aligned with the active model and pending input, preserve provider usage when estimating new context, and keep summary text out of the response stream. Display live context changes and successful automatic compaction in the shared app interface.
- 9b4f63b: Allow explicitly borrowed providers to outlive agent destruction and Session shutdown while keeping
  owned providers as the default. Track replaced and removed provider cleanup, expose current provider
  registrations after swapping, and hold Roundtable resource leases until runtime teardown finishes.
  Borrowing does not permit concurrent provider use across leases.
  Serialize manager lifecycle transitions so reinitialization cannot admit providers during pending teardown.
- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- 6085cad: CORE-031: a compaction with nothing to summarise no longer replaces the conversation

  `Session.compact()` guarded on the FULL conversation and then compacted a DIFFERENT array — the same
  history with system messages filtered out. So a conversation consisting only of system messages
  passed the guard, reached the orchestrator empty, took its `return ''` shortcut, and came back as a
  "summary" the caller wrote over the conversation: cleared, and replaced with an empty
  `[Context Summary]` block.

  The guard now tests the messages that will actually be compacted. Nothing to summarise is a no-op,
  not a failure — the conversation is left exactly as found, no hook fires, no `context_compact` event
  is written, and the provider is not called.

  `CompactionOrchestrator.compact()` correspondingly throws `CompactionError` on an empty `history`
  rather than returning `''`, which contradicted the contract two lines above it in its own docblock
  ("always a non-empty string") and was the value that made the overwrite possible. Whether there is
  anything worth compacting is the caller's judgement, made before it commits to replacing anything.

  Reachable from the public SDK surface: `Session.injectMessage` is what `--resume` and `--fork` drive
  on every restore.
- 93d061d: CORE-043: structured output now knows which transport can carry the schema before the first call

  `run(input, { output })` asked every provider for `responseFormat: { type: 'json_schema' }`. A
  provider whose surface cannot express that accepted the option and dropped it — and the schema was
  stated in words only by the RETRY feedback turn, which runs on attempt two. So against such a
  provider, attempt one carried nothing describing the required shape and could only succeed by luck:
  the advertised three attempts were really two, and the first was spent discovering something the
  capability table already knew.

  A `(provider, model)` pair now resolves to a mechanism (`response_schema` / `json_object` / `none`)
  and a provenance (`catalog` / `vendor-default` / `undeclared` / `unverified-endpoint`), and the
  request is shaped to match at the one seam that holds both the resolved provider and the outgoing
  messages. When the wire cannot carry the shape, the schema is stated in the prompt on the FIRST
  attempt. Each structured request emits a `structured_output_transport` event reporting what the
  request actually did.

  - `IAIProvider.endpointIsVendorDefault?()` — a provider configured with a custom `baseURL` reports
    it, so the runtime stops claiming enforcement a gateway may not provide. Separate from
    `capabilityTable?()` on purpose: `@robota-sdk/agent-provider-openai` declares no table (nobody has
    verified one) and must still be able to answer.
  - DeepSeek's capability table declared `json_schema`; DeepSeek guarantees the response PARSES but
    takes no schema parameter. Corrected to `json_object`.
  - A provider that declares nothing is still sent the request unchanged — silence is not a denial.
- bed26ea: Fix: an in-flight autonomous `goal` is no longer lost on session resume. `fromSessionRecord` was a hand-enumerated field whitelist that omitted `goal` (while the write path persisted it), so the goal silently vanished on load. The read path is now a structural mirror of the write path (`{ ...session }`), so every persisted field — including `goal` — round-trips, and a future field cannot be dropped by omission (ARL-08 / DATA-006). `ISessionRecord` gains an opaque `goal?: unknown` for contract honesty.
- bad976f: Persist turn and tool intent before effects, restore interrupted calls with unknown outcomes, reap owned foreground shell groups after owner death, and prune proven dead peer announcements.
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
- 7d9cc66: Retain typed resource and audio observations alongside structured tool results through history, durable receipts, recovery, size admission, and session persistence. Preserve opaque resource references without fetching them, project embedded text and explicit unsupported binary/audio diagnostics into provider requests and compaction transcripts, and validate persisted observation shapes on reload.
- 7d9cc66: Retain registered tool source attribution in observations and preserve ordered outcome receipts independently of conversation summaries.
- 7911a7d: Preserve pending execution discovery and input admission in atomic Session conversation snapshots.
  Strict synchronous checkpoints now gate waiting, settlement and abandonment acknowledgment; failed saves
  require checkpoint repair without repeating execution. Restore before framework queue and autonomous
  input admission, and refuse unresolved conversation copies. Read v1/v2 session envelopes and write v2;
  older readers preserve v2 as unsupported, so coordinate reader versions when rolling back.
- ebd40a0: Harden on-disk log permissions against CWE-377 (SEC-003, CodeQL `js/insecure-temporary-file`).

  Session logs, externalized session payloads, and OpenAI request/response payload logs all carry
  conversation and prompt content, but were created with the process umask (typically `0644`) inside a
  caller-supplied directory that may be shared or world-writable. They are now created owner-only
  (`0600`), and the directories that hold them are created `0700`.

  This is a permissions change only — file locations, names, formats, and APIs are unchanged. Anything
  that read these logs as a _different_ OS user will no longer be able to; the owning user is
  unaffected.
- 7d9cc66: Retain mixed tool observations alongside structured results through live session events and history
  display. The shared app renderer previews inline raster images and keeps resource URIs inert, with
  explicit diagnostics for unsupported media instead of silently dropping it.
- 7d9cc66: Retain registered attribution on refused and interrupted call receipts without replacing the source of actual or recovered settlements, and project undispatched registered calls into live and restored presentation history.
- Updated dependencies [9c19c50]
- Updated dependencies [7b6234c]
- Updated dependencies [5307f8a]
- Updated dependencies [b462ee7]
- Updated dependencies [37b4bd7]
- Updated dependencies [4eea54b]
- Updated dependencies [1698be4]
- Updated dependencies [d4189b9]
- Updated dependencies [9edae52]
- Updated dependencies [4078a72]
- Updated dependencies [4c73a0b]
- Updated dependencies [196a900]
- Updated dependencies [f336838]
- Updated dependencies [34e50f0]
- Updated dependencies [722e88a]
- Updated dependencies [d23c848]
- Updated dependencies [3038eb7]
- Updated dependencies [02b7452]
- Updated dependencies [e689c8e]
- Updated dependencies [ec5e477]
- Updated dependencies [c7f9203]
- Updated dependencies [7b72344]
- Updated dependencies [6ae3f28]
- Updated dependencies [be0e53c]
- Updated dependencies [57f57f5]
- Updated dependencies [ba822c1]
- Updated dependencies [6e6b06b]
- Updated dependencies [8bd5fac]
- Updated dependencies [57280bf]
- Updated dependencies [5033dd9]
- Updated dependencies [18c0d5c]
- Updated dependencies [dbd888d]
- Updated dependencies [1887e54]
- Updated dependencies [9f46375]
- Updated dependencies [41cca13]
- Updated dependencies [ada3841]
- Updated dependencies [5093a30]
- Updated dependencies [94b2c87]
- Updated dependencies [3ab2eca]
- Updated dependencies [e8d70ac]
- Updated dependencies [2c612ba]
- Updated dependencies [66af868]
- Updated dependencies [60f3965]
- Updated dependencies [115e104]
- Updated dependencies [04719a9]
- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [6f41c53]
- Updated dependencies [fec722f]
- Updated dependencies [2d3b2c0]
- Updated dependencies [4772067]
- Updated dependencies [9fbab1b]
- Updated dependencies [a009f5b]
- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
- Updated dependencies [4f3c075]
- Updated dependencies [475e085]
- Updated dependencies [e477440]
- Updated dependencies [9dcb5da]
- Updated dependencies [a95ca85]
- Updated dependencies [b6d14ce]
- Updated dependencies [0382a51]
- Updated dependencies [93d061d]
- Updated dependencies [39554a1]
- Updated dependencies [d28430a]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [df02568]
- Updated dependencies [fcb0da3]
- Updated dependencies [07b627f]
- Updated dependencies [d0de5b2]
- Updated dependencies [9c6a8db]
- Updated dependencies [dfb9b15]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7911a7d]
- Updated dependencies [d6b9404]
- Updated dependencies [5783499]
- Updated dependencies [62663ae]
- Updated dependencies [9c6a8db]
- Updated dependencies [23a30cd]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [9814afc]
- Updated dependencies [7d9cc66]
- Updated dependencies [02053ec]
  - @robota-sdk/agent-interface-execution@3.0.0
  - @robota-sdk/agent-core@3.0.0
  - @robota-sdk/agent-interface-session@3.0.0
  - @robota-sdk/agent-file-authority@3.0.0

## 3.0.0-beta.106
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.106
  - @robota-sdk/agent-file-authority@3.0.0-beta.106
  - @robota-sdk/agent-interface-execution@3.0.0-beta.106
  - @robota-sdk/agent-interface-session@3.0.0-beta.106

## 3.0.0-beta.105
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.105
  - @robota-sdk/agent-file-authority@3.0.0-beta.105
  - @robota-sdk/agent-interface-execution@3.0.0-beta.105
  - @robota-sdk/agent-interface-session@3.0.0-beta.105

## 3.0.0-beta.104
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.104
  - @robota-sdk/agent-file-authority@3.0.0-beta.104
  - @robota-sdk/agent-interface-execution@3.0.0-beta.104
  - @robota-sdk/agent-interface-session@3.0.0-beta.104

## 3.0.0-beta.103
### Patch Changes

- Updated dependencies [6f41c53]
  - @robota-sdk/agent-core@3.0.0-beta.103
  - @robota-sdk/agent-interface-execution@3.0.0-beta.103
  - @robota-sdk/agent-interface-session@3.0.0-beta.103
  - @robota-sdk/agent-file-authority@3.0.0-beta.103

## 3.0.0-beta.102
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.102
  - @robota-sdk/agent-file-authority@3.0.0-beta.102
  - @robota-sdk/agent-interface-execution@3.0.0-beta.102
  - @robota-sdk/agent-interface-session@3.0.0-beta.102

## 3.0.0-beta.101
### Patch Changes

- Updated dependencies [5783499]
- Updated dependencies [62663ae]
  - @robota-sdk/agent-file-authority@3.0.0-beta.101
  - @robota-sdk/agent-core@3.0.0-beta.101
  - @robota-sdk/agent-interface-execution@3.0.0-beta.101
  - @robota-sdk/agent-interface-session@3.0.0-beta.101

## 3.0.0-beta.100
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.100
  - @robota-sdk/agent-file-authority@3.0.0-beta.100
  - @robota-sdk/agent-interface-execution@3.0.0-beta.100
  - @robota-sdk/agent-interface-session@3.0.0-beta.100

## 3.0.0-beta.99
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.99
  - @robota-sdk/agent-file-authority@3.0.0-beta.99
  - @robota-sdk/agent-interface-execution@3.0.0-beta.99
  - @robota-sdk/agent-interface-session@3.0.0-beta.99

## 3.0.0-beta.98
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.98
  - @robota-sdk/agent-file-authority@3.0.0-beta.98
  - @robota-sdk/agent-interface-execution@3.0.0-beta.98
  - @robota-sdk/agent-interface-session@3.0.0-beta.98

## 3.0.0-beta.97
### Patch Changes

- c207a31: Keep automatic compaction aligned with the active model and pending input, preserve provider usage when estimating new context, and keep summary text out of the response stream. Display live context changes and successful automatic compaction in the shared app interface.
- 9b4f63b: Allow explicitly borrowed providers to outlive agent destruction and Session shutdown while keeping
  owned providers as the default. Track replaced and removed provider cleanup, expose current provider
  registrations after swapping, and hold Roundtable resource leases until runtime teardown finishes.
  Borrowing does not permit concurrent provider use across leases.
  Serialize manager lifecycle transitions so reinitialization cannot admit providers during pending teardown.
- 7911a7d: Preserve pending execution discovery and input admission in atomic Session conversation snapshots.
  Strict synchronous checkpoints now gate waiting, settlement and abandonment acknowledgment; failed saves
  require checkpoint repair without repeating execution. Restore before framework queue and autonomous
  input admission, and refuse unresolved conversation copies. Read v1/v2 session envelopes and write v2;
  older readers preserve v2 as unsupported, so coordinate reader versions when rolling back.
- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
- Updated dependencies [7911a7d]
- Updated dependencies [23a30cd]
  - @robota-sdk/agent-core@3.0.0-beta.97
  - @robota-sdk/agent-interface-session@3.0.0-beta.97
  - @robota-sdk/agent-interface-execution@3.0.0-beta.97
  - @robota-sdk/agent-file-authority@3.0.0-beta.97

## 3.0.0-beta.96
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.96
  - @robota-sdk/agent-file-authority@3.0.0-beta.96
  - @robota-sdk/agent-interface-execution@3.0.0-beta.96
  - @robota-sdk/agent-interface-session@3.0.0-beta.96

## 3.0.0-beta.95
### Minor Changes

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
- Updated dependencies [60f3965]
- Updated dependencies [115e104]
- Updated dependencies [04719a9]
- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [02053ec]
  - @robota-sdk/agent-interface-session@3.0.0-beta.95
  - @robota-sdk/agent-core@3.0.0-beta.95
  - @robota-sdk/agent-interface-execution@3.0.0-beta.95
  - @robota-sdk/agent-file-authority@3.0.0-beta.95

## 3.0.0-beta.94
### Patch Changes

- e706b43: Live telemetry can name its spans with the OpenTelemetry GenAI semantic conventions. Set
  `PRODUCT_TELEMETRY_SEMCONV` to `gen_ai` to export `invoke_agent`, `chat {model}` (client) and
  `execute_tool {tool}` spans with `gen_ai.*` attributes, keeping Robota-only facts as `agent.*`; or to
  `gen_ai/dup` to emit both attribute sets while dashboards move. The default, `agent`, exports exactly
  the spans it did before. An unknown value, or the setting while neither traces nor metrics are exported,
  refuses startup. Console traces under a GenAI mode print the same projected spans.

  The live prompt trace now carries each tool body's name (the session's tool-body observation includes it
  and the framework's live projection passes a label-safe name through); it reaches spans only under a
  GenAI mode and is never written to session history.
  - @robota-sdk/agent-interface-session@3.0.0-beta.94
  - @robota-sdk/agent-core@3.0.0-beta.94
  - @robota-sdk/agent-file-authority@3.0.0-beta.94
  - @robota-sdk/agent-interface-execution@3.0.0-beta.94

## 3.0.0-beta.93
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.93
  - @robota-sdk/agent-interface-execution@3.0.0-beta.93
  - @robota-sdk/agent-interface-session@3.0.0-beta.93
  - @robota-sdk/agent-file-authority@3.0.0-beta.93

## 3.0.0-beta.92
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.92
  - @robota-sdk/agent-interface-execution@3.0.0-beta.92
  - @robota-sdk/agent-interface-session@3.0.0-beta.92
  - @robota-sdk/agent-file-authority@3.0.0-beta.92

## 3.0.0-beta.91
### Patch Changes

- bad976f: Persist turn and tool intent before effects, restore interrupted calls with unknown outcomes, reap owned foreground shell groups after owner death, and prune proven dead peer announcements.
  - @robota-sdk/agent-core@3.0.0-beta.91
  - @robota-sdk/agent-file-authority@3.0.0-beta.91
  - @robota-sdk/agent-interface-execution@3.0.0-beta.91
  - @robota-sdk/agent-interface-session@3.0.0-beta.91

## 3.0.0-beta.90
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.90
  - @robota-sdk/agent-file-authority@3.0.0-beta.90
  - @robota-sdk/agent-interface-execution@3.0.0-beta.90
  - @robota-sdk/agent-interface-session@3.0.0-beta.90

## 3.0.0-beta.89
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.89
  - @robota-sdk/agent-file-authority@3.0.0-beta.89
  - @robota-sdk/agent-interface-execution@3.0.0-beta.89
  - @robota-sdk/agent-interface-session@3.0.0-beta.89

## 3.0.0-beta.88

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.88
- @robota-sdk/agent-file-authority@3.0.0-beta.88
- @robota-sdk/agent-interface-execution@3.0.0-beta.88
- @robota-sdk/agent-interface-session@3.0.0-beta.88

## 3.0.0-beta.87

### Minor Changes

- 7d9cc66: Preserve an explicitly supplied host tool scheduling policy through session assembly and CLI presentation modes, retaining permission admission and conservative handling of undeclared resources.

### Patch Changes

- Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- 7d9cc66: Retain typed resource and audio observations alongside structured tool results through history, durable receipts, recovery, size admission, and session persistence. Preserve opaque resource references without fetching them, project embedded text and explicit unsupported binary/audio diagnostics into provider requests and compaction transcripts, and validate persisted observation shapes on reload.
- 7d9cc66: Retain registered tool source attribution in observations and preserve ordered outcome receipts independently of conversation summaries.
- 7d9cc66: Retain mixed tool observations alongside structured results through live session events and history
  display. The shared app renderer previews inline raster images and keeps resource URIs inert, with
  explicit diagnostics for unsupported media instead of silently dropping it.
- 7d9cc66: Retain registered attribution on refused and interrupted call receipts without replacing the source of actual or recovered settlements, and project undispatched registered calls into live and restored presentation history.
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
  - @robota-sdk/agent-core@3.0.0-beta.87
  - @robota-sdk/agent-file-authority@3.0.0-beta.87
  - @robota-sdk/agent-interface-execution@3.0.0-beta.87
  - @robota-sdk/agent-interface-session@3.0.0-beta.87

## 3.0.0-beta.86

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.86
- @robota-sdk/agent-file-authority@3.0.0-beta.86
- @robota-sdk/agent-interface-execution@3.0.0-beta.86
- @robota-sdk/agent-interface-session@3.0.0-beta.86

## 3.0.0-beta.85

### Minor Changes

- 94b2c87: A PreToolUse `command` hook can now steer a tool call, not only refuse it. The permission gate
  applies the winning `hookSpecificOutput.permissionDecision`:

  - `allow` skips the prompt a person would otherwise get. Deny rules, refusals from the mode, the
    `auto` mode classifier and asks that must reach a person (an `ask` rule, a protected path, a
    policy that asks about everything) still apply.
  - `ask` sends the call to a person even when the mode or a remembered consent would run it. The
    answer is not remembered, and with no one to ask the call is refused.
  - `defer` leaves the call to the normal flow, as before.

  Before this change these decisions were read and then ignored.

  `updatedInput` is still not applied: the call runs the input it was made with, and an `allow` sent
  with an `updatedInput` is not applied either, since it approved another input.

  `runHooks` (agent-core) now reads a decision and an `updatedInput` only from `command` hooks: a
  `prompt` or `agent` hook answers from a model that reads the tool input it judges, so it can only
  refuse. With several hooks, `ask` now outranks `defer` (`deny` > `ask` > `defer` > `allow`), and the
  reported `updatedInput` is the one sent with the winning decision.

### Patch Changes

- 10597b2: Apply command-hook PreToolUse input rewrites only after every enforcing hook evaluates the final
  input. Permission checks and tool execution share those arguments; rewrite cycles and replacements
  that a delegated or already-settled action cannot apply are refused.
- Updated dependencies [41cca13]
- Updated dependencies [ada3841]
- Updated dependencies [5093a30]
- Updated dependencies [94b2c87]
- Updated dependencies [3ab2eca]
  - @robota-sdk/agent-core@3.0.0-beta.85
  - @robota-sdk/agent-interface-execution@3.0.0-beta.85
  - @robota-sdk/agent-interface-session@3.0.0-beta.85
  - @robota-sdk/agent-file-authority@3.0.0-beta.85

## 3.0.0-beta.84

### Minor Changes

- 9f46375: A session can save a pending tool approval and answer it after it is reopened.
  `Session.runRecoverable()` runs a prompt with a host-owned execution journal from
  `@robota-sdk/agent-core`. When a tool call needs approval, it returns `waiting` with the saved
  request (the exact action and its arguments) instead of asking a live approver.
  `Session.resumeRecoverable()` takes the answer and continues that execution without adding another
  user message; a session recreated with the same session ID, workspace, provider and model can do the
  same. Ordinary `run()` keeps asking for approval live.

  An approval covers only the action and arguments it was given; it never grants session-wide consent.
  Current permissions, hooks and task restrictions are still checked when the tool runs, and a saved
  denial holds even if the policy has since become more permissive. Reusing a response ID with
  different content is refused.

  While an execution waits, the session refuses new prompts. `Session.getPendingExecution()` returns
  its `executionId` and saved requests, also after a cancellation that ended the turn once the wait
  was saved. A resume refused before it continues, such as a stale response or a storage failure,
  leaves the execution pending for another attempt; once it has continued, a later failure ends it
  like an ordinary turn. `Session.abandonPendingExecution(executionId)` gives it up so the session
  accepts new input: nothing runs and nothing is written to the journal, its open tool calls are
  closed as failed in history, and that execution can no longer be resumed. The same journal also
  records compaction's model call before history changes, and a journal write failure stays a failure
  even when the turn is being cancelled.

### Patch Changes

- Updated dependencies [9f46375]
- Updated dependencies [e8d70ac]
- Updated dependencies [9c6a8db]
- Updated dependencies [9c6a8db]
  - @robota-sdk/agent-core@3.0.0-beta.84
  - @robota-sdk/agent-interface-session@3.0.0-beta.84
  - @robota-sdk/agent-interface-execution@3.0.0-beta.84
  - @robota-sdk/agent-file-authority@3.0.0-beta.84

## 3.0.0-beta.83

### Minor Changes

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

### Patch Changes

- be0e53c: A tool instance shared by several sessions sends each call's span to the session that made the call.

  - **Before:** each session set its event service on the shared instance, so the span went to whichever session had set it last.
  - **`agent-core`:** `IToolExecutionContext` gains an optional `instanceEventService`. `FunctionTool` emits its span there when a call carries one.
  - **`agent-session`:** the permission wrapper keeps its session's service and passes it with every call.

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
- Updated dependencies [e689c8e]
- Updated dependencies [7b72344]
- Updated dependencies [6ae3f28]
- Updated dependencies [be0e53c]
- Updated dependencies [57f57f5]
- Updated dependencies [ba822c1]
- Updated dependencies [6e6b06b]
- Updated dependencies [8bd5fac]
- Updated dependencies [57280bf]
- Updated dependencies [5033dd9]
- Updated dependencies [18c0d5c]
- Updated dependencies [dbd888d]
- Updated dependencies [1887e54]
  - @robota-sdk/agent-core@3.0.0-beta.83
  - @robota-sdk/agent-interface-session@3.0.0-beta.83
  - @robota-sdk/agent-file-authority@3.0.0-beta.83
  - @robota-sdk/agent-interface-execution@3.0.0-beta.83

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
  - @robota-sdk/agent-core@3.0.0-beta.82
  - @robota-sdk/agent-interface-execution@3.0.0-beta.82
  - @robota-sdk/agent-interface-session@3.0.0-beta.82
  - @robota-sdk/agent-file-authority@3.0.0-beta.82

## 3.0.0-beta.81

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

### Patch Changes

- Updated dependencies [3038eb7]
- Updated dependencies [02b7452]
- Updated dependencies [ec5e477]
  - @robota-sdk/agent-core@3.0.0-beta.81
  - @robota-sdk/agent-interface-session@3.0.0-beta.81
  - @robota-sdk/agent-interface-execution@3.0.0-beta.81
  - @robota-sdk/agent-file-authority@3.0.0-beta.81

## 3.0.0-beta.80

### Major Changes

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

- 242a644: Require versioned, event-decoded session replay logs. Reject unknown, malformed, and unsupported
  entries instead of dropping them or inventing message fields. Replay-only session loads and lists
  report damaged logs explicitly. Legacy unversioned JSONL is not accepted; snapshot encoding remains
  unchanged. Persisted logs now use schema version 1, and all replay entry points share the session-owned
  decoder and preserve sidecar integrity failures.

### Minor Changes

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

- 4078a72: Model fallback chain. `--fallback-model a,b` (or the `fallbackModel` settings array; the flag wins) names up to three models a turn moves to when its model is overloaded, unavailable or failing on the server. An entry is a provider profile, `profile:model`, a bare model on the primary's provider, or `default`. The move happens only before any output has streamed, lasts for the current turn, and is shown as a system note; entries that cannot be built are passed over and entries outside the organization's `allowedProviders` are dropped with a notice. `FallbackProvider` in agent-framework implements it over the session's provider; `IChatOptions` gains `executionId`, `onModelFallback` and `preserveContextWindow`, `IAIProvider` gains optional `resolveModelRoute`, and the execution loop emits a `provider_fallback` event and attributes requests, call observations, committed replies, the response cache and usage to the model that answered. A turn that ran on more than one model records per-model `modelShares` on its usage observation, which personal usage reports split by model and provider. A `/provider` switch keeps the chain, read again for the new primary.
- 196a900: Permission rules can say more than one argument per tool.

  - **`Tool(name:value)` in deny and ask rules** matches a named top-level parameter, with `*` in the
    value (`Bash(run_in_background:true)`, `Agent(model:opus*)`, `github__create_issue(repo:acme/*)`).
    It is a parameter rule only when `name` is one of the tool's parameters, so
    `WebFetch(https://…)` keeps its meaning. A parameter the call omits never matches, and a
    non-scalar value is unevaluable, so the call asks. Allow rules may not use the form.
  - **A rule on the primary field** (`Bash(command:rm *)`) is reported at startup and asks on every
    call, instead of being silently ignored.
  - **Tool-name globs.** Deny and ask rules may glob the tool name (`github__*`). Allow rules may do so
    only after a literal `<server>__` prefix; an unanchored allow glob is refused at construction.
  - **A bare-name deny removes the tool from the model's context.** `Tool`, `Tool(*)` or a name glob
    withholds it from the offered set and the deferred-tool catalogue, live, instead of offering it
    and refusing every call. `IAgentConfig.isToolVisible` is the new seam.
  - **MCP canonical names keep the whole `<server>__` prefix when truncated**, so a server glob still
    names every tool of that server.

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

- d23c848: Built-in read-only shell commands run without a prompt.

  A Bash call is decided like a read, and runs without a prompt in every mode (`plan` included), when
  every command in it comes from the fixed read-only set (`ls`, `cat`, `grep`, `find` without actions,
  `git status`/`log`/`diff`/`show` and similar) and it also:

  - stays inside the workspace: every path operand resolves inside once symlinks are followed, as
    `Read` requires;
  - uses only printable ASCII syntax that bash, zsh, fish and PowerShell all read the same way.

  Deny and ask rules still apply first. A command that writes through a redirect, expands or
  substitutes anything, or runs git outside the session's repository takes the ordinary path.

  New exports: `isReadOnlyCommandLine` and `TResolveInWorkspace`. `IPermissionEvaluationContext`
  gains `resolveInWorkspace`, which `PermissionEnforcer` supplies.

- b078afa: Restore full-fidelity replay for session-log values externalized to content-addressed sidecar files.

  `agent-session` now exports a bounded, containment- and integrity-checked recursive payload resolver,
  hydrates JSONL logs at their read boundary, and rejects unresolved replay-substrate values during raw
  validation. `agent-provider-replay` reuses that resolver for direct construction and file loading so
  large recorded responses remain aligned with later calls.

- b078afa: Preserve complete resumable session records when the raw Session writer re-saves them.

  `IInteractiveSessionStore` is now the canonical persistence port, including its optional file-backed
  record-path capability. `agent-session` consumes the canonical record and store contracts directly and
  keeps its former type names only as compatibility re-exports.

- 2ebff01: Complete the public session-log event vocabulary for every production writer/reader event and pass
  the session-owned compaction trigger unchanged to PreCompact, PostCompact, logging, and callbacks.
- 4b76cfa: NEUT-005 (wave 2): restore an actionable context-capacity hint at the surface tier, neutrally. The zero-dependency `agent-core` layer emits a product-neutral hard-capacity notice and exposes the `IAgentConfig.contextCapacityHint` seam (wave 1). This wave wires that seam end-to-end without baking product vocabulary into a neutral library:

  - `agent-session`: `ISessionOptions.contextCapacityHint` is forwarded into the agent configuration factory, making the core seam reachable from the consuming layer.
  - `agent-framework`: new `deriveContextCapacityHint(commandModules)` derives the concrete remediation wording from the surface's OWN registered command set (names a registered `compact` command → `"Run /compact and retry."`; `undefined` when none, leaving the neutral core default). It is applied automatically in interactive session assembly across the TUI, print, and `--serve` surfaces.
  - `agent-cli`: the default command set registers `/compact`, so end users regain the actionable hint.
  - `agent-interface-transport`: reworded the `'allow-project'` permission comment so it no longer hardcodes a storage path (the location is owned by the consuming layer), matching the `agent-session` twin.

- fcb0da3: PAYLOAD-2153: make external-payload replay stable across Linux, macOS, and Windows.

  - Add the domain-free `@robota-sdk/agent-file-authority` leaf with bounded, root-relative reads over retained native handles and a typed, path-safe refusal taxonomy.
  - Route session replay and framework project reads through the shared authority while preserving their existing domain-specific budgets, integrity checks, and error mappings.
  - Expose the canonical safe session-id predicate through the framework facade so CLI exact-session lookup stays within the SDK package boundary.
  - Package the pinned native bridge in clean-installed Node CLI archives and exact-host standalone Bun binaries, refusing unsupported or mismatched targets before artifact mutation.

- 9814afc: Type-SSOT convergence (TYPE-003; re-audit CONTRACT-002/003/011/012 + RUNTIME-47 + STRUCT-04). Behavior is unchanged — this is a type-level refactor. `ITokenUsage` (agent-core) is confirmed as the usage-triple SSOT: `ISessionUsageTotals` and `IBackgroundTaskUsage` become aliases, and every inline `{ promptTokens; completionTokens; totalTokens }` copy (service/orchestration/executor/remote-client shapes) now references the SSOT (structurally identical → patch). The subagent-job contracts derive from the background-task SSOT — `TSubagentJobStatus = Exclude<TBackgroundTaskStatus, 'paused'>`, mode alias, and a `Pick`-projection `ISubagentJobState` — with a compile-enforced parity test so a drifting hand copy can no longer exist. `@robota-sdk/agent-session` is minor because the public `ISessionRecord` type is now the typed `IInteractiveSessionRecord` alias (previously a relaxed `unknown[]` mirror): runtime behavior of `SessionStore` is identical, but downstream code that assigned loose payloads to the record's fields may need explicit casts at its own trust boundary (the framework store facade's `as unknown as` cast bridge is deleted). agent-session's duplicate `@robota-sdk/agent-core` deps/devDeps declaration is also removed (STRUCT-04).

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

- 30e5e50: Reject background runner results whose task ID or kind differs from the task being completed, and report the same mismatch as corruption when decoding a persisted session record.
- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- 6085cad: CORE-031: a compaction with nothing to summarise no longer replaces the conversation

  `Session.compact()` guarded on the FULL conversation and then compacted a DIFFERENT array — the same
  history with system messages filtered out. So a conversation consisting only of system messages
  passed the guard, reached the orchestrator empty, took its `return ''` shortcut, and came back as a
  "summary" the caller wrote over the conversation: cleared, and replaced with an empty
  `[Context Summary]` block.

  The guard now tests the messages that will actually be compacted. Nothing to summarise is a no-op,
  not a failure — the conversation is left exactly as found, no hook fires, no `context_compact` event
  is written, and the provider is not called.

  `CompactionOrchestrator.compact()` correspondingly throws `CompactionError` on an empty `history`
  rather than returning `''`, which contradicted the contract two lines above it in its own docblock
  ("always a non-empty string") and was the value that made the overwrite possible. Whether there is
  anything worth compacting is the caller's judgement, made before it commits to replacing anything.

  Reachable from the public SDK surface: `Session.injectMessage` is what `--resume` and `--fork` drive
  on every restore.

- 93d061d: CORE-043: structured output now knows which transport can carry the schema before the first call

  `run(input, { output })` asked every provider for `responseFormat: { type: 'json_schema' }`. A
  provider whose surface cannot express that accepted the option and dropped it — and the schema was
  stated in words only by the RETRY feedback turn, which runs on attempt two. So against such a
  provider, attempt one carried nothing describing the required shape and could only succeed by luck:
  the advertised three attempts were really two, and the first was spent discovering something the
  capability table already knew.

  A `(provider, model)` pair now resolves to a mechanism (`response_schema` / `json_object` / `none`)
  and a provenance (`catalog` / `vendor-default` / `undeclared` / `unverified-endpoint`), and the
  request is shaped to match at the one seam that holds both the resolved provider and the outgoing
  messages. When the wire cannot carry the shape, the schema is stated in the prompt on the FIRST
  attempt. Each structured request emits a `structured_output_transport` event reporting what the
  request actually did.

  - `IAIProvider.endpointIsVendorDefault?()` — a provider configured with a custom `baseURL` reports
    it, so the runtime stops claiming enforcement a gateway may not provide. Separate from
    `capabilityTable?()` on purpose: `@robota-sdk/agent-provider-openai` declares no table (nobody has
    verified one) and must still be able to answer.
  - DeepSeek's capability table declared `json_schema`; DeepSeek guarantees the response PARSES but
    takes no schema parameter. Corrected to `json_object`.
  - A provider that declares nothing is still sent the request unchanged — silence is not a denial.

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

- ebd40a0: Harden on-disk log permissions against CWE-377 (SEC-003, CodeQL `js/insecure-temporary-file`).

  Session logs, externalized session payloads, and OpenAI request/response payload logs all carry
  conversation and prompt content, but were created with the process umask (typically `0644`) inside a
  caller-supplied directory that may be shared or world-writable. They are now created owner-only
  (`0600`), and the directories that hold them are created `0700`.

  This is a permissions change only — file locations, names, formats, and APIs are unchanged. Anything
  that read these logs as a _different_ OS user will no longer be able to; the owning user is
  unaffected.

- Updated dependencies [9c19c50]
- Updated dependencies [7b6234c]
- Updated dependencies [5307f8a]
- Updated dependencies [b462ee7]
- Updated dependencies [37b4bd7]
- Updated dependencies [4eea54b]
- Updated dependencies [1698be4]
- Updated dependencies [d4189b9]
- Updated dependencies [9edae52]
- Updated dependencies [4078a72]
- Updated dependencies [4c73a0b]
- Updated dependencies [196a900]
- Updated dependencies [f336838]
- Updated dependencies [34e50f0]
- Updated dependencies [722e88a]
- Updated dependencies [d23c848]
- Updated dependencies [fec722f]
- Updated dependencies [2d3b2c0]
- Updated dependencies [4772067]
- Updated dependencies [9fbab1b]
- Updated dependencies [a009f5b]
- Updated dependencies [4f3c075]
- Updated dependencies [475e085]
- Updated dependencies [e477440]
- Updated dependencies [9dcb5da]
- Updated dependencies [a95ca85]
- Updated dependencies [b6d14ce]
- Updated dependencies [0382a51]
- Updated dependencies [93d061d]
- Updated dependencies [39554a1]
- Updated dependencies [d28430a]
- Updated dependencies [fcb0da3]
- Updated dependencies [07b627f]
- Updated dependencies [d0de5b2]
- Updated dependencies [d6b9404]
- Updated dependencies [9814afc]
  - @robota-sdk/agent-interface-execution@3.0.0-beta.80
  - @robota-sdk/agent-core@3.0.0-beta.80
  - @robota-sdk/agent-interface-session@3.0.0-beta.80
  - @robota-sdk/agent-file-authority@3.0.0-beta.80

## 3.0.0-beta.79

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.79
- @robota-sdk/agent-interface-transport@3.0.0-beta.79

## 3.0.0-beta.78

### Patch Changes

- Updated dependencies [6f308d1]
  - @robota-sdk/agent-core@3.0.0-beta.78
  - @robota-sdk/agent-interface-transport@3.0.0-beta.78

## 3.0.0-beta.77

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.77
  - @robota-sdk/agent-interface-transport@3.0.0-beta.77

## 3.0.0-beta.76

### Patch Changes

- DQ-AUDIT-002 — consolidate duplicated domain data onto single owners: one model-pricing SSOT in agent-core (`MODEL_PRICES`/`lookupModelPrice`/`calculateModelCost`/`estimateBlendedCostPer1000`) consumed by agent-command and agent-plugin (drops two embedded/stale price tables); the `len/4` token estimator replaced by core `CONTEXT_ESTIMATE_CHARS_PER_TOKEN`; TUI `TContextState` derived from core `IContextWindowState`; dead pass-through re-exports removed from agent-session.
- DQ-AUDIT-006 — error/observability hygiene: replace raw `throw new Error()` on core-service and provider hot paths with typed `AgentRuntimeError` subclasses (`ConfigurationError`/`ValidationError`) so error-handling can branch on category/recoverable; surface fire-and-forget hook failures via `logger.warn` instead of silent `.catch(() => {})`; wire the error-handling plugin's `totalRetries`/`successfulRecoveries` stats to real counters.
- 576af62: Fix `ConfigurationError: Agent must be fully initialized before changing model configuration` when running `/preset` (or any live model re-apply) on a fresh interactive session before the first message. The __PRODUCT_DISPLAY_NAME__ agent initialized lazily on the first `run()`, but `setModel` requires full initialization. `Session.applyModelOptions` now awaits the new idempotent `__PRODUCT_DISPLAY_NAME__.ensureReady()` before `setModel`, and the preset live-switch path (`applyPresetToSession` → `executePresetCommand`) is async end-to-end. Adds a real cold-session regression test (no mocked __PRODUCT_DISPLAY_NAME__).
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies [576af62]
  - @robota-sdk/agent-core@3.0.0-beta.76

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

## 3.0.0-beta.74

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.74

## 3.0.0-beta.73

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.73

## 3.0.0-beta.72

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.72

## 3.0.0-beta.71

### Patch Changes

- fix(context): unify token estimation to single SSOT — status bar and /context list now use the same serialized JSON estimate
- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.71

## 3.0.0-beta.70

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.70

## 3.0.0-beta.69

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.69

## 3.0.0-beta.68

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.68

## 3.0.0-beta.67

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.67

## 3.0.0-beta.66

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.66

## 3.0.0-beta.65

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.65

## 3.0.0-beta.64

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.64

## 3.0.0-beta.63

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.63

## 3.0.0-beta.62

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.62

## 3.0.0-beta.61

### Minor Changes

- 18fcc5b: Add provider-neutral sandbox snapshot hydration for interactive sessions. Snapshot-capable sandbox clients now persist `sandboxSnapshotId` on shutdown and restore it before saved message replay on non-fork resume, while the E2B structural adapter supports both `createSnapshot()`-style checkpoints and pause/resume sandbox references.

### Patch Changes

- 1c0d44c: Align context usage estimation across session display, auto-compaction, and core hard-capacity guards so mid-window sessions do not block prematurely.
- 36eb7a9: Add provider-owned native replay payload hooks, replay validation coverage, and a session log validation command.
- d97bdf2: Add provider-owned model catalog metadata, route `/model` suggestions through the active provider, and make `cli:dev` resolve the CLI workspace dependency closure through source export conditions.
- Updated dependencies [1c0d44c]
- Updated dependencies [36eb7a9]
- Updated dependencies [d97bdf2]
  - @robota-sdk/agent-core@3.0.0-beta.61

## 3.0.0-beta.60

### Minor Changes

- 7439391: Add provider-neutral native web search/fetch capability contracts, explicit unsupported handling for OpenAI-compatible/LM Studio profiles, and local WebFetch/WebSearch permission/documentation alignment.

### Patch Changes

- Updated dependencies [7439391]
  - @robota-sdk/agent-core@3.0.0-beta.60

## 3.0.0-beta.59

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.59

## 3.0.0-beta.58

### Patch Changes

- Refresh package docs and __PRODUCT_DISPLAY_NAME__.io content for the beta 57 feature set.
- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.58

## 3.0.0-beta.57

### Minor Changes

- b80e51e: Add SDK-owned automatic project memory capture, approval review, bounded retrieval, and session-log provenance.

### Patch Changes

- 16c3b6f: Persist and render provider-neutral per-turn usage summaries with pre-send context updates in CLI sessions.
- 26a1718: Preserve and render Edit tool diff metadata in persisted CLI tool summaries.
- Updated dependencies [16c3b6f]
- Updated dependencies [f61e2cb]
  - @robota-sdk/agent-core@3.0.0-beta.57

## 3.0.0-beta.56

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.56

## 3.0.0-beta.55

### Patch Changes

- 38a72bf: fix: resolve ESLint tsconfig parsing errors and improve pnpm CI reliability
  - Add tsconfig.eslint.json to all packages for per-package ESLint runs
  - Migrate typecheck from pnpm -r exec tsc to per-package typecheck scripts
  - Add --if-present to all recursive pnpm run scripts
  - Fix React type imports, dynamic imports in tests, Express.Multer types

- Updated dependencies [38a72bf]
  - @robota-sdk/agent-core@3.0.0-beta.55

## 3.0.0-beta.54

### Patch Changes

- fix: resolve all typecheck errors across packages
- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.54

## 3.0.0-beta.53

### Patch Changes

- refactor: monolith decomposition — all agent-\* files under 300 lines
- fix: PR #69 code review — session resume tool messages, type SSOT, fork isolation, settings crash, Notification removal, chat validation
- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.53

## 3.0.0-beta.52

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.52

## 3.0.0-beta.51

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.51

## 3.0.0-beta.50

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.50

## 3.0.0-beta.49

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.49

## 3.0.0-beta.48

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.48

## 3.0.0-beta.47

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.47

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

- @robota-sdk/agent-core@3.0.0-beta.46

## 3.0.0-beta.45

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.45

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

## 2.0.9

### Patch Changes

- Add environment-specific builds and conditional exports for optimal browser compatibility

  This update introduces major build optimizations for better browser performance:

  ## 🚀 Environment-Specific Builds
  - **Node.js builds**: `dist/node/` with full ESM and CJS support
  - **Browser builds**: `dist/browser/` with optimized ESM bundles
  - **Automatic selection**: Bundlers automatically choose the right build

  ## 📦 Bundle Size Optimizations
  - **team package**: 36% smaller browser bundles (37.52KB → 24.12KB)
  - **sessions package**: 48% smaller browser bundles (10.64KB → 5.55KB)
  - **Tree-shaking**: Eliminates Node.js-specific code from browser builds
  - **Production optimizations**: Removes console logs and debug code in browser builds

  ## 🔧 Conditional Exports

  All packages now support conditional exports for seamless environment detection:

  ```json
  {
    "exports": {
      "node": "./dist/node/index.js",
      "browser": "./dist/browser/index.js",
      "default": "./dist/node/index.js"
    }
  }
  ```

  ## 🌐 Enhanced Browser Support
  - **Zero breaking changes**: Existing code continues to work unchanged
  - **Better performance**: Optimized bundles for faster loading
  - **Smaller footprint**: Reduced JavaScript bundle sizes for web applications
  - **Universal API**: Same API works across all environments

  This update completes the browser compatibility optimization phase, making __PRODUCT_DISPLAY_NAME__ SDK production-ready for web applications with optimal performance characteristics.

- Updated dependencies
  - @robota-sdk/agent-core@2.0.9

## 2.0.8

### Patch Changes

- # Model Configuration Refactoring

  ## 🚀 **Breaking Changes**

  ### **Provider Interface Simplification**
  - **OpenAI Provider**: Removed `model`, `temperature`, `maxTokens`, `topP` from provider options
  - **Anthropic Provider**: Removed `model`, `temperature`, `maxTokens` from provider options
  - **Google Provider**: Removed `model`, `temperature`, `maxTokens` from provider options
  - **All Providers**: `client` is now optional, automatically created from `apiKey`

  ### **Centralized Model Configuration**
  - Model configuration is now exclusively handled through `defaultModel` in __PRODUCT_DISPLAY_NAME__ constructor
  - Providers are simplified to handle only connection-related settings
  - Runtime model switching via `setModel()` method is now the recommended approach

  ## ✨ **Improvements**

  ### **Simplified Provider Creation**

  ```typescript
  // Before
  const provider = new OpenAIProvider({
    client: openaiClient,
    model: 'gpt-3.5-turbo',
  });

  // After
  const provider = new OpenAIProvider({
    apiKey: process.env.OPENAI_API_KEY,
  });
  ```

  ### **Enhanced Validation**
  - Added strict validation for required model configuration
  - Removed default model fallbacks to prevent ambiguous behavior
  - Clear error messages when model is not specified

  ### **Documentation Updates**
  - Updated all README files with new usage patterns
  - Regenerated API documentation
  - Updated all example files (11 examples)

  ## 🔧 **Migration Guide**
  1. **Remove model settings from Provider constructors**
  2. **Use `apiKey` instead of `client` injection (recommended)**
  3. **Ensure `defaultModel` is properly configured in __PRODUCT_DISPLAY_NAME__ constructor**
  4. **Update any hardcoded model references to use runtime switching**

  ## 🎯 **Benefits**
  - **Eliminates configuration confusion** - Single source of truth for models
  - **Simplifies provider setup** - Just provide API credentials
  - **Enables better runtime control** - Centralized model management
  - **Improves consistency** - All providers follow same pattern

- Updated dependencies
  - @robota-sdk/agent-core@2.0.8

## 2.0.7

### Patch Changes

- Browser compatibility improvements
  - feat: Implement SimpleLogger system to replace direct console usage for better browser compatibility
  - feat: Centralize SimpleLogger in @robota-sdk/agent-core package and export for other packages
  - feat: Add support for silent and stderr-only logging modes via SilentLogger and StderrLogger
  - refactor: Update all packages (@robota-sdk/agent-provider-openai, @robota-sdk/agent-provider-anthropic, etc.) to use centralized SimpleLogger
  - chore: Add ESLint rules to prevent direct console usage while allowing legitimate cases
  - fix: Remove unused AIProvider import from examples to clean up warnings

  These changes ensure the SDK works properly in browser environments by removing Node.js-specific console behavior while maintaining full backward compatibility.

- Updated dependencies
  - @robota-sdk/agent-core@2.0.7

## 2.0.6

### Patch Changes

- Add browser compatibility by removing Node.js dependencies
  - Replace NodeJS.Timeout with cross-platform TimerId type
  - Remove process.env dependency from logger configuration
  - Replace Node.js crypto module with jsSHA library for webhook signatures
  - Update OpenAI stream handlers to work in browser environments
  - Maintain 100% backward compatibility with existing Node.js applications

  This update enables __PRODUCT_DISPLAY_NAME__ SDK to run seamlessly in both Node.js and browser environments without breaking changes.

- Updated dependencies
  - @robota-sdk/agent-core@2.0.6

## 2.0.5

### Patch Changes

- ## 🎯 TypeScript Declaration File Optimization
- Updated dependencies
  - @robota-sdk/agent-core@2.0.5

## 2.0.4

### Patch Changes

- 9f17ac6: Restore README.md files and prevent deletion during build process
- Updated dependencies [9f17ac6]
  - @robota-sdk/agent-core@2.0.4

## 2.1.0

### Minor Changes

- **Production-Ready Architecture**: Complete refactoring from experimental to production-ready state
  - **Purpose Redefinition**: Focused on managing multiple independent AI agents in isolated workspaces
  - **Removed Message Editing**: Eliminated message editing/deletion functionality to focus on core purpose
  - **Simplified Architecture**: ChatInstance now wraps __PRODUCT_DISPLAY_NAME__ agents with clean delegation
  - **SessionManager Implementation**: Complete multi-session management with workspace isolation
  - **Template Integration**: Integrated with agents package AgentFactory and AgentTemplates
  - **File Cleanup**: Removed duplicate implementations that existed in agents package
  - **Type System Simplification**: Streamlined interfaces and removed complex EnhancedConversationHistory
  - **Comprehensive Testing**: Added full test coverage and working examples
  - **Documentation Overhaul**: Complete README rewrite with architecture diagrams and API reference

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@2.1.0

## 2.0.3

### Patch Changes

- @robota-sdk/agent-core@2.0.3

## 2.0.2

### Patch Changes

- Fix npm package documentation by ensuring README.md files are included
- Updated dependencies
  - @robota-sdk/agent-core@2.0.2

## 2.0.1

### Patch Changes

- Remove unused dependencies from agents and sessions packages
- Updated dependencies
  - @robota-sdk/agent-core@2.0.1

## 2.0.0

### Major Changes

- a3a464c: # __PRODUCT_DISPLAY_NAME__ SDK v2.0.0-rc.1 - Unified Architecture

  ## 🚀 Major Changes

  ### New Unified Core
  - **@robota-sdk/agent-core**: New unified core package consolidating all functionality
  - **Zero `any` types**: Complete TypeScript type safety across all packages
  - **Provider-agnostic design**: Seamless switching between OpenAI, Anthropic, and Google

  ### Key Features
  - **Multi-Provider Support**: Dynamic provider switching with type safety
  - **Advanced Function Calling**: Type-safe tool system with Zod validation
  - **Real-time Streaming**: Improved streaming with proper error handling
  - **Task Delegation**: Improved delegated workflow support
  - **Plugin Architecture**: Comprehensive plugin system with facade pattern

  ### Breaking Changes
  - `@robota-sdk/core` functionality moved to `@robota-sdk/agent-core`
  - Redesigned provider interfaces with generic type parameters
  - Updated agent configuration format

  Complete architecture overhaul focused on type safety and developer experience.

### Patch Changes

- Updated dependencies [a3a464c]
  - @robota-sdk/agent-core@2.0.0

## 1.0.5

### Patch Changes

- Simplify team API, update docs, fix lint issues, add task coordinator template
- Updated dependencies
  - @robota-sdk/agent-tools@1.0.5
  - @robota-sdk/core@1.0.5

## 1.0.4

### Patch Changes

- Add task delegation tooling with assignTask MCP tools
- Updated dependencies
  - @robota-sdk/core@1.0.4
  - @robota-sdk/agent-tools@1.0.4

## 1.0.3

### Patch Changes

- Complete examples restructure and enhanced provider architecture
- Updated dependencies
  - @robota-sdk/agent-tools@1.0.3
  - @robota-sdk/core@1.0.3

## 1.0.2

### Patch Changes

- Refactor examples and improve resource management
  - Simplified examples from 18+ files to 4 core examples (basic conversation, tool calling, multi-providers, advanced features)
  - Added proper resource cleanup with `__PRODUCT_DISPLAY_NAME__.close()` method to prevent hanging processes
  - Implemented `ToolProviderManager.close()` for proper tool provider cleanup
  - Added BaseAIProvider abstract class with common functionality for all AI providers
  - Updated package.json scripts and README documentation for better user experience
  - Removed duplicate and redundant example files
  - Added .env.example file for easier setup

- Updated dependencies
  - @robota-sdk/core@1.0.2
  - @robota-sdk/agent-tools@1.0.2

## 1.0.1

### Patch Changes

- Fix facade pattern tests and conversation history message limits
- Updated dependencies
  - @robota-sdk/agent-tools@1.0.1
  - @robota-sdk/core@1.0.1

## 1.0.0

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-tools@1.0.0
  - @robota-sdk/core@1.0.0

## 0.3.7

### Patch Changes

- Major code quality improvements and architectural refactoring:
  - **Facade Pattern Implementation**: Simplified __PRODUCT_DISPLAY_NAME__ class interface with manager-based architecture (ai, system, functions, analytics, tools, limits, conversation)
  - **Deprecated Methods Removal**: Removed 20+ deprecated methods, replaced with clean option-based constructor
  - **File Modularization**: Split large files into focused modules (function.ts → 4 modules, conversation-history refactoring)
  - **State Management Enhancement**: Implemented state machine pattern for sessions with improved error handling
  - **Pure Function Optimization**: Reduced complexity with pure functions and better separation of concerns
  - **TypeScript Improvements**: Fixed all compilation errors and improved type safety
  - **Example Updates**: Updated examples to use new API patterns

  Breaking changes are minimal as the core functionality remains the same, but the internal architecture is significantly cleaner and more maintainable.

- Updated dependencies
  - @robota-sdk/agent-tools@0.3.7
  - @robota-sdk/core@0.3.7

## 0.3.6

### Patch Changes

- Update publishing docs with proper deployment guidelines
- Updated dependencies
  - @robota-sdk/agent-tools@0.3.6
  - @robota-sdk/core@0.3.6

## 0.3.5

### Patch Changes

- Fix workspace dependencies & update README docs for all packages
- Updated dependencies
  - @robota-sdk/agent-tools@0.3.5
  - @robota-sdk/core@0.3.5

## 0.3.4

### Patch Changes

- f77f18e: Add sessions package for multi-session & chat management in workspaces
- Updated dependencies [f77f18e]
  - @robota-sdk/agent-tools@0.3.4
  - @robota-sdk/core@0.3.4
