# @robota-sdk/agent-core

## 3.9.0
### Minor Changes

- Reuse object and environment reference guards, context estimates and abortable streams. Bounded conversations now retain events on prompt changes and honor an empty history request. Node stores can share the owner-only append primitive.

## 3.8.0
### Minor Changes

- de81413: Let providers declare incompatible credential sources and prefixes. Reject mismatches before constructing a provider and return a fixed recovery message without including the credential.

## 3.7.0
### Minor Changes

- 2b4fc6c: `requireTimerLimit(option, ms)` says whether a limit may be handed to a timer: a whole number of milliseconds from 1 to `LONGEST_TIMER_MS` (2147483647). It returns the limit unchanged, or throws a `ConfigurationError` that names the option and the value. A timer fires at once for zero, a negative number, `NaN`, `Infinity` and a number above the longest.
  
  `ChildProcessSubagentRunner` refuses such a `handshakeBudgetMs` when it is made. Zero, a negative number and `NaN` used to stand for thirty seconds, and `Infinity` or a number above the longest gave a worker one millisecond. Leave the option out for thirty seconds.
- b8621df: A provider `timeout` setting means one thing for the idle bound of a model call and for a provider that `createProviderFromConfig` builds, which may hand it to the timer of its own client:
  
  - A number that is not positive, `NaN` or `Infinity` sets no bound. The provider is built without a `timeout`, so its client keeps its own default. Zero or a negative number used to end every request at once where the provider handed it to its client.
  - A number above 2147483647 is read as the longest a timer holds, about 24 days. It used to end every model call after one millisecond.
  - A fraction is rounded up to the next millisecond.
  
  A provider that a host constructs itself gets the number it is given.
  
  An HTTP hook whose `timeout` in seconds did not multiply to a whole number, such as 2.01, no longer fails before its request is sent on Node.js. The time is rounded up to the next millisecond.
- a2bbe73: A command hook that times out reports it once its process has ended or been sent `SIGKILL`, instead of at once. A process that left as soon as its hooks had settled, such as a subagent's, never sent the `SIGKILL` that follows two seconds after the `SIGTERM`, so a hook that ignores `SIGTERM` went on running, also in a worktree that was then removed.
- e68a562: `readBootId` takes an optional second argument that runs `sysctl` on macOS, as `readDarwinStartTime` already takes one for `ps`. Left out, it reads as before, with the same one second bound.
- 71498bc: `@robota-sdk/agent-core/testing` exports `openChildBeacon`: a test learns from a process it did not start itself when that process started, that it still runs, and when it is gone.
- 1d1cc45: A limit that no timer holds is refused where it is taken, by the name of its option: anything but a whole number of milliseconds from 1 to 2147483647. A timer fires at once for zero, a negative number, `NaN`, `Infinity` and a number above that, so a very long limit was no time at all; a fraction is refused too. Among the options:
  
  - `timeout` and `retryDelay` of `LocalExecutor`, when it is made. A `retryDelay` of 0 is no delay. A `timeout` given as `undefined` is its default, where it used to be one millisecond.
  - `timeoutMs` of `fetchWithEgressPolicy` and `postWithEgressPolicy`, before the host is looked up.
  - `timeout` of `execFileInChildSession`, before the program starts, whether or not children have their own session. A `timeout` of 0 is no limit, as for `execFile`.
  - `intervalMs` of `startPeriodicTask`, and `buffer.flushInterval` of `EventEmitterPlugin`, where 0 used to run the task every millisecond.
  
  A command or HTTP hook whose `timeout` in seconds comes to such a number is not started. It reached no verdict, so `PreToolUse` refuses the call as before, and the reason now names the `timeout`. A fraction of a millisecond is rounded up.
  
  A pending provider charge whose `withinMs` is `Infinity` or longer than a timer holds is waited for as long as a timer holds, about 24 days, instead of being given up at once.
- 391d531: `Session.shutdown()` and `whenBackgroundHooksSettled()` wait for every hook fired for the session without being awaited, whichever package fires it: `SubagentStart`, `SubagentStop`, `WorktreeCreate`, `WorktreeRemove`, and the hooks of a subagent or fork that runs in the same process. Before, they knew only the hooks the session fired itself, and the others could still run after the shutdown. `agent-core` exports the owner, `BackgroundHooks`, and `Session` accepts one as `backgroundHooks`. The options of `createWorktreeSubagentRunner` state `trackBackgroundHook`, which hands its hooks to that owner.

### Patch Changes

- cee8b0a: On Windows a path is recognised as inside its root when one of them is written with an 8.3 short name. `Write` and `Edit` accept a file whose path names the working directory another way, through a link or by a short name, as `Read` does; links below the working directory are refused as before.
- 1f88133: What a package declares about a tool with `registerToolPermissionProfile` holds in every copy of `agent-core` loaded in the process. When the tools and the session loaded different copies, the session's copy knew nothing of the tools: a call that cannot be taken back ran without asking under `bypassPermissions`, and a deny rule scoped to an argument asked instead of refusing. A copy of an earlier version still keeps its declarations to itself.
- 2fa3f94: What is over now ends. `Grep` returns its timeout, cancellation or limit even while the system does not answer a file read. `MCPConnectionSupervisor.shutdown()` waits for an idle close in flight and shares its failure, and a session that opens after its start timed out is closed. A command hook that ignores SIGTERM at its timeout is ended with SIGKILL two seconds later.

## 3.6.0
### Minor Changes

- 05a1a80: The process marker port describes a lock its owner holds. `IProcessMarkers` has `acquire`, `join`, `inspect` and `remove`: `join` replaces `takeOver` (and `TProcessMarkerJoinResult` replaces `TProcessMarkerTakeOverResult`), a lend ends when the lender releases its handle, so `endLease` is removed, and no operation answers `busy`. A marker whose holder is alive is never removed, not even by force. `IProcessIdentity` loses `startTime` and `pidNamespace` and states `device`; `IProcessMarkerOperationLock` is removed.
  
  The file implementation moved to `@robota-sdk/agent-os/node-lock`. Removed from `@robota-sdk/agent-core/node`: `createProcessMarkers`, `createProcessMarkersInOpenDirectory`, `createProcessMarkerMemory`, `ProcessMarkerError`, `PROCESS_MARKER_SUFFIX`, `createProcessScopedDirectory`, `inspectProcessScopedDirectories`, `sweepStaleProcessScopedDirectories`, `processScopedDirectoryPrefix`, `PROCESS_OWNER_RECORD_NAME`, `classifyProcessOwner`, `ownerOnThisMachine`, `serializeProcessOwnerRecord`, `readCurrentProcessIdentity`, `readMachineId` and the types that went with them. Removed from `@robota-sdk/agent-core/testing`: `leaveProcessMarker`, `leaveProcessScopedDirectory` and `goneProcessOwner`; `@robota-sdk/agent-os/node-lock/testing` has their successors. `readProcessStartTime`, `readDarwinStartTime`, `readBootId` and `readPidNamespace` stay.

### Patch Changes

- d135313: `IModelLimits` can state `maxInput`, the most input a model accepts, and a run is planned against it where it is less than the context window, so automatic compaction and the capacity stop act before the model refuses a request. A profile's `options.models` entry takes `maxInput` too. `IModelEffortCapability.defaultEffort` is optional: a model whose vendor names no default still applies the effort you choose, and `auto` resolves to `model-default` with no effort named.

## 3.5.1
### Patch Changes

- 70b529b: A quote, a backtick or `$(` in a shell comment no longer hides the commands on the lines after it. `git status # it's`, a line break and `touch ran` is judged by a deny rule on `touch` and by the critical-path check, and the OS sandbox does not take such a line for one command. A comment can only add commands to what a line is judged by, never remove one.
- ce0b15f: A provider call is no longer cut off after 120 seconds while its stream is alive. Every stream event a provider reports through `onProviderNativeRawPayload` counts as activity for the idle timeout, and so does whatever arrives on the connection of an adapter that reports it through the new `onConnectionActivity` chat option. The Anthropic provider does: while a model thinks without showing it, the API sends only `ping` events, which the vendor SDK drops. A provider that withholds both is still judged by its reply and reasoning text.

## 3.5.0
### Minor Changes

- ff74893: A tool is called without the parameters a model left out by writing `null`. A strict provider makes every optional property nullable and has the model write `null` for it, and `FunctionTool` then refused the call against the tool's own schema. Now a `null` for a property that is not required, and that the schema does not let be null, is left out at every depth before the parameters are judged and handed on. `settleAgainstJsonSchema` (new) returns the value as it was meant together with what is wrong with it; `settleWithinSteps` (new) does the same and gives up past a number of steps.

  `validateAgainstJsonSchema` names the choices when a value is not one of them, holds a boolean to its `enum`, says what is wrong with a value of a nullable node without listing the null branch, and no longer takes a name every object has, such as `constructor`, for a declared or given property.

  Discovered MCP tools use the same settlement when they validate and dispatch. An optional field written as `null` no longer blocks the call or reaches the MCP server when its original schema did not allow null.

## 3.4.0
### Minor Changes

- 403330d: A context state can say that no window is known. `IContextWindowState.maxTokens`, `usedPercentage` and `remainingPercentage` become optional and are stated together or not at all; `IUsageSnapshot.contextMaxTokens` and `contextUsedPercentage` likewise, and the wire compaction event's `beforeUsedPercentage` and `afterUsedPercentage` are optional. Readers of these members must handle their absence. The session log codec and the personal-usage decoder accept the share all present or all absent and report anything else. A side request and a source-attributed usage summary no longer record a zero maximum, and `/context`, `/compact`, the terminal status bar and usage summary, and the web status control print the used tokens alone when there is no maximum.
- 31f81c8: A managed-run provider declares its continuation as one value: `continuation` is `{ mode: 'fresh' }`, `{ mode: 'live', release }` or `{ mode: 'restartable', release, position, sealed }`. The host calls `release(connectionId)` once for each connection it ends (a clear, a rewind, a begun turn that ends unattested, a connection a preparation reported as ended, shutdown) and `sealed(binding)` once the host acknowledged saving the position `position(binding)` proved. `isolatesHelperRequests` is a required boolean and `stopWithinMs` and `close()` are required; `restartFromCheckpoint`, `captureRestartPosition`, the optional `continuation: 'live-process'`, `dispose` and the optional `close` are removed. The scripted managed provider takes `continuation: 'fresh' | 'live' | 'restartable'` and reports the connections released and positions sealed.
  
  `Session.invalidateManagedContinuation()` is replaced by `Session.endManagedContinuation(ended)`. A managed turn refused because its conversation's continuation ended now throws `ManagedContinuationEndedError` (code `MANAGED_CONTINUATION_ENDED`) carrying `ended`: `turn-unattested`, `provider-state-gone`, `history-changed`, `tools-changed`, `workspace-rewound` or `restart-unavailable`, in place of an `EXECUTION_RECOVERY_REQUIRED` refusal with only a message.
- 9bb5735: Remove names kept only for compatibility: the `MODEL_PRICES` export (read a price with `lookupModelPrice`), `ITokenUsageWithCacheRead` (use `ITokenUsageWithPromptCache`, which declares both cache counts), the catalog entry's `costPerInputToken` and `costPerOutputToken` (providers contribute rates through `registerModelPrices`), and `IRemoteExecutorConfig`.
- 4e30f66: A round plans against the window the host states with `contextMaxTokens`, else the one the provider declares for the run's model, asked with the run's identity. Without a window the pre-send stop, the tool-result budget and the tool-search share do not run, and the execution checkpoint's `contextLimit` is optional. Core no longer reads the model registry when planning a round.
- 2eb6bee: A provider definition declares its execution kind and, through `credentialRequirement.held`, that its profile names where the secret lives and never holds its text. `createProviderFromConfig` refuses a provider whose kind differs from the declaration, so a managed-run definition must declare `executionKind: 'managed-run'`, and refuses a profile that holds the secret text. The profile write and the settings check refuse plaintext for such a definition, and the setup prompt asks for an environment reference as it does under an organization policy. `credentialMustBeReference` answers that one question for every caller.
- 8d30918: Remove provider-definition fields nothing in the SDK reads: `costPerTokenUsd` and `allowedModels` on `IProviderDefinition`, with the per-provider cost literals. Remove `DEFAULT_ROLE_MODELS` from `@robota-sdk/agent-provider/builtin`; a host that routes subagents by role passes its own map as `roleModels`.
- 1da535b: Remove `LimitsPlugin`, the blended-rate helper `estimateBlendedCostPer1000` and `PluginCategory.LIMITS`. A plugin's hooks are advisory and cannot refuse work, so spend is admitted where a call is recorded in the execution journal instead.
- 837e5b1: The model metadata registry is deleted. A context window is stated by the profile (`options.models`) or declared by the provider that serves the model, and is never guessed or defaulted. Removed from `@robota-sdk/agent-core`: `registerModelMetadata`, `clearRegisteredModelMetadata`, `findModelDefinition`, `getModelContextWindow`, `getModelMaxOutput`, `getModelName`, `DEFAULT_CONTEXT_WINDOW`, `DEFAULT_MAX_OUTPUT` and `IModelDefinition`; `formatTokenCount` stays. `@robota-sdk/agent-provider/anthropic` no longer registers Claude models at import or construction, and `CLAUDE_MODELS` and `registerClaudeModels` are gone; limits come from the provider's own model table.
- a7c7a06: Remove the process-wide model price registry. `registerModelPrices`, `clearRegisteredModelPrices`, `lookupModelPrice`, `calculateModelCost`, `IModelPriceDefinition` and `IPromptCacheUsage` are no longer exported; a provider states its calls' costs from its own price tables. `IModelPrice` and `IModelRates` stay as the price value types.
- bdf4381: A provider states what it lets the host do in one place. `executionCapabilities(provider)` answers `IExecutionCapabilities` (model requests, request options, reply streaming, compaction, reconfiguration, parked approvals, and `continuation`: `history`, `none`, `live` or `restartable`); `isExecutionCapabilities` recognises it after it crosses the wire; `requireCapability` and `modelStepProvider` refuse with the new `ExecutionCapabilityError`, which names the capability and the use. `ManagedProtocolError` and `ManagedTurnRefusedError` join it as execution control errors, so a refusal raised inside a tool body ends the run instead of becoming a tool failure. A managed run refuses each run option, agent setting and default-model setting its provider cannot honour by the option's own name, from option tables that must list every key. `IModelStepProvider` and `TDiscriminatedExecutionProvider` are removed; the provider slot is `TExecutionProvider`. A session no longer hands a managed provider a reply-streaming callback it cannot feed.
- 9ef73d1: The Node entry (`@robota-sdk/agent-core/node`) exports `endProcessGroupOnProcessExit`, which ends a detached child's process group when the registering process ends and returns the function that cancels the registration.
- 8c18842: A managed run is bounded like a model call. The configured provider timeout is the run's idle bound: the host restarts it on a new `activity` event, a usage report or a reasoning delta, and stands it still while a tool batch or approval is in the host's hands. A run still pending `stopWithinMs` after the host's abort is ended as a failure and its port is closed. A configured provider timeout now reaches a managed session instead of being dropped.
- 262abd6: A managed turn ends in one attested outcome and one settlement. `IManagedRunProvider.run` resolves `TManagedTurnOutcome` (a reply, an interruption of the host's own cancel, or a rejection by the model service before any reply or tool activity) as plain data the host reads without running provider code, and rejects only for what it cannot attest; a thrown value becomes a typed provider failure by its data. A rejection is recorded as a provider failure under the host's own sentence, so a 403 reaches the wire classification as an authentication failure, and the host hands the Session one `IManagedTurnSettlement` through `IManagedTurnAdmission.settle`, listing the frames and actions its journal acknowledged, a frame a cancel cut included. `advanceManagedBinding` and `managedFailureRecord` are exported.
  
  Removed from `@robota-sdk/agent-core`: `ManagedTurnInterruptedError` (return `{ kind: 'interrupted' }`), `IManagedTurnHost.settleFailure` and `IManagedTurnFailure` (return `{ kind: 'rejected' }`), `TManagedTurnResult` (return `{ kind: 'completed' }`), and the admission callbacks `onInterrupted` and `onSettledFailure` (implement `settle`). The `managedTurnOutcome` message metadata key is gone; a rejected turn's message carries `providerError`. The Session keeps a live continuation after an interrupted or rejected settlement and ends it for a thrown failure, whatever wraps the error on its way.
- 93e2d49: Every provider call is made through one function. Added: `callProvider`, `ConversationAgent.sideCall(purpose, request)`, and the types `ISideCallRequest`, `TSideCall`, `IProviderCall`, `IProviderCallScope`, `TProviderCallRoute` and `TProviderChat`. A round, the forced summary and a side call each journal, settle and observe through it, so a side call (a title, advice, a verdict, a summary) is observed once, sourced `{ kind: 'side', purpose }`. A side call answers on the provider it is given, a managed-run provider is refused with `ManagedRunUnavailableError`, and the agent's next run waits for the side calls still pending. A side call is bound by the agent's provider timeout as a round is, so one that never answers settles as a failure and releases that run. Removed: the `callJournaledProvider` export and the `IModelJournalContext` type. The forced summary's committed message keeps only the continuation key of the provider's metadata, as a round's does.
- 2603e05: One turn frame hosts both kinds of provider. A managed turn that fails now announces its failure through the error hook and the execution error event like any other turn, a cancelled managed turn resolves as interrupted with its text instead of rejecting, and a live managed tool batch reports its tool events to the turn's observers. The managed host applies its two frame-usage rules to every frame, and the managed-run test harness drives the real turn and exposes the turn's execution ID.
- ae4f3fe: A managed turn is prepared, then admitted in one step, and enters through its own method. `IManagedRunProvider.prepare(input, signal)` replaces `run` and `validateConfig`: it answers `{ kind: 'ready', turn }` (the turn's `run(host)` resolves the attested outcome) or `{ kind: 'refused', reason: 'connection-ended' | 'provider' }`, and changes nothing a refused or cancelled turn would have to undo. `IManagedTurnInput` is now `history`, `prompt`, `tools`, `model`, `binding` and `restart`; the prompt is no longer part of the history it is prepared against, and `options`, `messages`, `restartPosition` and `checkpointNativeRestart` are gone. `IManagedTurnAdmission` is `check`, `assertActive`, `begin` and `settle`; `assertHistory` and `beforeNativeInput` are removed, and `begin` runs in the same synchronous step as, and immediately before, the commit of the turn's user message.
  
  `ConversationAgent.runManagedTurn(input, admission, options)` replaces `IRunOptions.managedTurn`; its options type `IManagedRunOptions` is exactly what the managed option table honours, and `run()` on a managed agent refuses by capability. A preparation that finds its connection ended refuses the turn with `ManagedTurnRefusedError` and reason `connection-ended`. A cancelled turn that kept no partial now commits an empty interrupted assistant message of the host's own, which its settlement names. The scripted managed provider and conformance cases follow the new port (`TManagedRunStep`, a `preparing` option, `started()`), and the managed run harness takes an `admission` override.
  
  The Session retires a saved restart position inside `begin` instead of before the prompt hooks: a Session lost during the hooks restarts from the position, one lost after `begin` is refused. A connection that ended during preparation leaves the saved prefix as the only way to continue.
- 74e7c11: A charge that is not tokens is priced per unit. `IModelPrice` gains `unitRates` (USD per unit, keyed by the adapter's own unit name), and `estimateCallCost` takes the counts of the units a call used: it includes count times rate in the one rounded sum, and a unit counted above zero with no usable rate leaves the cost unknown with the new reason `unit-unpriced` (a count that is not a whole number leaves it unknown with `usage-incomplete`). `TProviderCostUnknownReason` gains `unit-unpriced`, so a consumer that switches over the reasons must handle it. A stated model price (`options.models`) accepts `unitRates`.
- 6171f8e: A provider call that settles is one typed observation, `TProviderCallObservation`, and `readProviderCallObservation` is the one reader of it. The `provider_call_completed` event's data is now that observation: a timed call carries its `source` (round, summary or side), interval, outcome and, for an invoked call, the usage the adapter attested and a cost in whole micro-USD (the adapter's reported charge, else its route estimate, else the registered list price; unknown when the call failed or was interrupted). A managed provider's native requests are observed as `managed-request` with an unknown cost. `buildProviderCallObservation` and `buildManagedRequestObservation` build the value, and `foldCalls` and `foldCallsByModel` fold observations into token and cost totals. The event's flat fields (`round`, `usageProvenance`, `promptTokens`, `completionTokens`, `totalTokens`, `cacheReadTokens`, `cacheWriteTokens`, `billedCostUsd`, `estimatedCostUsd`, `providerRequestId`) are gone from its data.
- 0253725: A provider definition's model catalog is a plain list of models it can name without asking its service, each with an id, a display name and an optional lifecycle. `IProviderModelCatalog`, `TProviderModelCatalogStatus` and the entry fields for aliases, context window, capabilities, verification date and source URL are removed; the model tables keep those facts. The catalog lists every model with its lifecycle, an unavailable one included; a picker leaves out the ones marked unavailable. The OpenAI, OpenRouter, Groq and Vercel AI Gateway definitions declare no catalog and a picker offers the profile's own model.
- f56a304: An adapter states what it knows about a request it answered through one typed port, `IChatOptions.onSettlement`, called once no later than the reply or its stream ends with an `IProviderCallStatement`: the usage as the endpoint counted it, a cost (a final `TProviderCallCost`, or an `IPendingProviderCallCost` with the longest the engine may wait) and the request ID. Core alone decides whether the counts are complete, and nothing a reply carries is read as usage, so a call whose adapter stated nothing has absent usage and an unknown cost. `callProvider` now returns `{ reply, usage, settled }`: a pending cost does not hold the reply, the reply is journaled as `model-response` with the canonical committed usage, the final cost is journaled as a new awaited `model-charge` record before the observation is delivered, also for a call that ends in an error or a cancellation after its reply was journaled (a pending cost that cannot be awaited then is `charge-unavailable`, and the observation carries the same cost as the record), a charge that misses its bound or whose run is cancelled is unknown (`charge-unavailable`), and a run (`execute`), or the next run for a side call, resolves only after the cost of every call it made is final (`ProviderCallJoin`). `IExecutorChatResult.settlement` and `IExecutorStreamTerminalEvent.settlement` carry the statement across an executor, the raw-response surface carries it on its terminal envelope, `LocalExecutor` returns the statement of the attempt that answered, and `AbstractAIProvider` gains a protected `estimatedCost` helper. `withCommittedUsage` and `readCommittedUsage` are the one writer and reader of a reply's committed usage, and the scripted testing provider states through the port. Added: `IProviderCallStatement`, `IPendingProviderCallCost`, `IProviderCallSettlement`, `IProviderCallResult`, `ProviderCallJoin`, `usdToMicroUsd`, `withCommittedUsage`, `readCommittedUsage`; `onSettlement` is excluded from a managed turn's options. Removed: `attestProviderBilledCost`, `attestProviderEstimatedCost`, `verifiedProviderCallUsage`, `IVerifiedProviderCallUsage` and `TProviderUsageProvenance`, the per-call lookup of the model price registry, and the top-level `usage` reader of a message. Journals may now receive and recover a `model-charge` record.
- fef4f94: A managed tool receipt now carries the tool message the host committed instead of the raw tool result. `IManagedToolReceipt.result` is removed; `IManagedToolReceipt.observation` holds the committed message content, its parts (including the source attribution) and whether it reports an error, so a provider reads exactly what the model reads, the omission notice near the context limit included.
- 95e7fa9: A restart position is now claims and state. `IManagedRestartPosition` is `{ claims, state }`: `claims` name what the host checks against its saved conversation (`after` `completed`, `rejected` or `interrupted`, the final `messageId`, and for an interruption the `promptDigest` and `replyDigest` of the saved prompt and partial reply), and `state` (`{ kind, version, value }`) is the provider's own, stored and handed back unread. The native session and message identifiers, the transcript digest and the interruption proof are removed from the host's vocabulary.
  
  agent-core: `assertSettledManagedExecution` is removed. `readManagedExecution(records, { executionId, settledBy? })` replaces it on the same walker `commitManagedToolFrame` uses and returns the frame and action identities, the route and the owner stamps without judging them, so a host changes its stamp without a core edit (`IManagedExecutionRead` is new).
  
  agent-session: the Session checks its own stamp, verifies the claims and decodes the sealed checkpoint by its declared keys. `verifyManagedRestart` (new) replaces the internal loader and returns `{ ok, checkpoint }` or a `TRestartRefusal` reason; `TRestartRefusal` is now the union `no-position`, `unreadable`, `outcome`, `provider`, `provider-version`, `model`, `workspace`, `tools`, `conversation`, `journal` or `claims`, and `ManagedContinuationEndedError.restart` carries it instead of `{ reason }`. `IManagedRestartCheckpoint` has no `version`, its `outcome` is `completed`, `rejected` or `interrupted`, and it carries a `positionDigest`; a checkpoint sealed by an earlier build reads as `unreadable` and is refused. `ISessionExecutionJournal.managedRestart` is replaced by a required `restartPosition` (`current`, `advanceIfNone`, `retireIfCurrent`), `seal` takes and `IExecutionSeal` returns opaque `evidence` in place of `managedCheckpoint`, and `ISessionJournalPort` (new) is a journal with a no-argument `assertWriter`, which `ISessionRecoverableRunOptions.managedRestartHost` now takes. `sealRestartPosition` and `retireRestartPosition` hold the ordering rule: the seal is durable before the position names its execution, and a second position is refused while one is current. `NodeExecutionJournalStore.connectionDirectory` gives a host one private directory per connection, removed with its session.
  
  `TManagedContinuation` documents that `release` is called once for each connection the host ends, since a restart reuses the saved binding's connection id.
- b116aa0: Every layer asks the provider's capability statement instead of probing its kind. The SDK packages no longer raise `ManagedRunUnavailableError` or `ManagedHelperProviderError`; they remain exported only for packages still built against published pins. A refusal is the `ExecutionCapabilityError` that names the capability and the use (`modelRequests` for a helper, subagent, fallback model, title, model-backed hook or pre-built session; `compaction`; `reconfiguration`; `requestOptions`). The managed option rules (`assertManagedOptions`, `TManagedOptionRule`, `TManagedOptionTable`) are exported so a host holds its own table. The Session keeps a table over its per-turn run options and refuses by the option's own name (`ephemeralSystemContext`, `peerTurn`, `toolChoice`, `traceContext`) before the core is reached. A provider without compaction gets a tracker with the trigger off, and a numeric auto-compact threshold for it is refused. A provider or model change the provider's reconfiguration does not allow is refused with the reason and the conversation continues, where it used to end the live continuation without a word; `applyModelOptions` refuses effort, temperature and output limits by `requestOptions`. The interactive session closes a provider the Session refused. `getExecutionCapabilities()` joins the command session identity port and `switchProvider(profileName)` joins the command host's session access (`InteractiveSession.switchProvider` is public). `/model` to another profile and `/provider switch|edit` now perform the swap themselves instead of returning a `provider-hot-swap` host action, and write the previous settings back when the Session refuses, so a refused change persists nothing. The roundtable adapter refuses a provider without `requestOptions` as an unmetered caller.

### Patch Changes

- 763c1d1: A host can refuse the boundary a journal record announces by rejecting its model-request or tool-effect-start write with the new `ExecutionRefusedError`; the run ends with that error instead of a persistence failure. Roundtable budget, model-call-limit and unbounded-call rejections now reach the run as refusals that carry their code.
- d143817: Record each managed-provider request's usage on the message it produced, so a long managed tool turn no longer shows the context as full or blocks the next turn.
- 6421668: A cost and a call's usage are each one value in the record contracts. `TUsageCost` (a status of `billed`, `estimated` or `unknown`, the amount in whole micro-USD, and how many parts were left unpriced) replaces `costStatus` and `costUsd` on `IUsageSnapshot` and `IUsageModelShare`, and `costUsd`, `costStatus`, `costExact` and `unpricedTurns` on the per-source report and the personal-usage totals and dimensions. `IProviderCallTraceEntry` carries `usage` (`TUsageCallUsage`) and `cost` in place of `usageProvenance`, the token counts, `billedCostUsd` and `estimatedCostUsd`. A turn's cost is the fold of its calls' costs: the sum of the priced calls with the number left out, no longer withheld when one call is unpriced, and `billed` when every priced call was billed. The analytics reducers read every stored cost and usage through core's readers, so a malformed stored cost is an unknown one in each of them, and they print the status beside the amount. Provider-call spans carry `agent.cost.status` and the billed or estimated amount, the same live and stored, in place of `agent.cost.provenance`. The personal-usage dashboard no longer shows a sub-cent total as zero. Core's `readCallUsage` never upgrades a stored value that says `partial`.
- f26dadb: An `openai` provider pointed at any endpoint other than OpenAI's states the cost as unknown instead of applying OpenAI's list price, and its effort table and vendor-default answers apply only on OpenAI's endpoint. The structured-output provenance reasons name the endpoint rule.
- 2fb094c: Providers can now state the limits and price of the model a request goes to through an optional facts port, with base-class hooks for adapter tables and for whoever builds a provider to state its own.
- 9b6be09: Preserve a managed conversation after a verified terminal API rejection before tool execution. Save and validate the exact native failure boundary for subsequent continuation.
- 0f0272c: Carry verified route-specific list-price estimates into session cost.
- 37709a4: The testing kit gains a scripted managed-run provider, a managed-run host harness and the managed provider conformance cases.
- d1b5e3f: Resume a saved managed conversation after a verified native interruption that preserved a partial reply and involved no tools.
- 78a49ef: Continue a native conversation after a verified permission or input rejection (HTTP 403 or 422) before any tool work. The host records a fixed failure message with the HTTP status.
- 073bb9f: Core adds the settled-call value kit (`readCallUsage`, `foldCosts`, `estimateCallCost`, the token-count and micro-USD checks, and the telemetry label and ID checks). A provider call whose total or cache counts disagree with its parts is now `partial` wherever core reads its usage, instead of losing its counts on the completion event or silently dropping its cache counts. The framework no longer sums a stored session cost that is negative or not finite.
- 488ecc3: `./vercel-ai-gateway` is the Vercel AI Gateway's own provider and records the charge the gateway states in each reply's usage (bring-your-own-key calls stay unknown). An `openai` provider pointed at the gateway's URL records no charge. Calls are recorded under provider id `vercel-ai-gateway`, and the provider refuses `durableOperations` and native web search. `createDefaultProviderDefinitions()` appends `vercel-ai-gateway`, which names no default model. `IChatOptions.onInferenceComplete` is removed.

## 3.3.6
### Patch Changes

- f7ba655: Allow an opted-in managed provider to attach to a verified saved position under the session's writer claim. Retire the position before later work or a workspace rewind.
- 6e8159d: Allow opted-in managed providers to report a native restart position after the host saves the conversation and settles the tool journal.
- 56e764d: Record charges from the official OpenRouter Chat Completions endpoint once per request, including streamed turns and non-streamed session titles. Provider-call traces and usage exports distinguish reported billing from list-price estimates, including verified zero charges.
- b03404f: Authorize native transcript persistence only for managed turns with a durable writer claim, and carry the verified private transcript fingerprint in the completed checkpoint.

## 3.3.5
### Patch Changes

- c9d727e: Model prices now come from a registry that each provider fills for its own models. `MODEL_PRICES` remains a deprecated view of the registry for existing SDK consumers. Claude, OpenAI and Gemini register their list prices when a provider or definition is created. Models without a registered price have no estimated cost. A model with prompt-length pricing (Haiku 5.5) is priced per request. `/cost` leaves its turn unpriced when only turn totals are available.
- b1be823: Tool approvals during a managed turn are now asked in place and saved as the wait and its answer, instead of failing the turn.
- b1be823: A managed turn the person cancels now keeps the conversation when its provider can stop the turn without ending its native process; the cut-off reply is kept as interrupted.
- daf9fbd: Managed providers can report prompt-cache reads and writes in usage events, and the host keeps the reported counts in the turn's recorded usage.
- c9d727e: Costs now price prompt-cache reads and writes at the rates each provider registers, and a part of the prompt with no declared cache rate bills at the input rate. Usage carries the cache write count beside the read count through the provider call, the session observation and the persisted trace. Gemini usage now counts thinking tokens as output, so those calls are priced instead of rejected, and reports cached prompt tokens as cache reads. These packages ship together.

## 3.3.4
### Patch Changes

- 1ce4329: The journal value codec is public: `encodeJournalValue` and `decodeJournalValue` write a journal record to JSON-safe text and back without losing dates, `undefined`, `-0`, shared references or cycles, and refuse what a journal cannot carry. Every durable journal can now encode execution records the same way.
- 91548d1: A session built on a managed provider isolates the host's helper requests from it. `createSession` accepts a managed execution provider together with an explicit model-step `helperProvider` (a managed one is refused with `ManagedHelperProviderError`; none is ever inferred from environment variables or defaults) and omits the provider timeout the managed run refuses. A managed provider may declare `isolatesHelperRequests`; only then, and only with a classifier built from the helper, does `auto` mode run, and otherwise it is refused with a message naming what to configure. Session naming uses the helper or leaves the session unnamed with one visible notice instead of failing silently. Compaction under a managed provider is refused with a reason and does not end continuation.
- 9d2777d: Managed-run providers are an opt-in, fail-closed execution form. A provider with `kind: 'managed-run'` owns its native loop and submits each complete tool batch to a turn-scoped host port; the host keeps admission, durable journaling and cancellation, and requires a readable journal and a claimed Session. By default only a fresh conversation runs. A provider that declares `continuation: 'live-process'` may continue later turns on the same live native process: `Session` holds an in-memory `IManagedConnectionBinding` (Session id, connection id, committed revision, settled-action frontier and used frame identities), gives it to the provider with each turn, and records the next revision only from acknowledged journal appends so a committed turn is never reported as failed afterwards. A continuation is refused, with a distinct message per cause, when the Session is reconstructed, the process was lost, a turn failed uncommitted, the provider, model, history or tool projection changed, or a frame or native call identity repeats an earlier turn's. It also ends on a provider or model swap, a history replacement and the new `Session.invalidateManagedContinuation()`, which a host calls after a code rewind. Compaction under a managed provider is refused without ending the connection.
- a9d1131: Every tool call of a run now receives the run's session id in its `IToolExecutionContext.sessionId`, including calls in parallel batches and in journaled continuations (`resume`, `resumeToolCalls`, which gain an optional `sessionId`). Before, only plugin hooks saw an id, so a tool that records its source conversation, such as a saved wiki claim, recorded none. A `sessionId` a direct caller sets on the context still wins. A session passes its own id when it resumes a run.

## 3.3.3
### Patch Changes

- 0da6a59: A call to a registered tool the session hides from the model (denied outright, or outside its allowed set) is answered as not allowed in this session, naming the tools it does offer, instead of reaching the permission gate, whose refusal read as the person having declined. A deferred tool the session denies is no longer offered for loading.

## 3.3.2
### Patch Changes

- 19c75f1: A tool can declare a consequential effect (`consequential: true` in its permission profile): one that leaves the machine and cannot be taken back, such as sending a message, spending money or placing a call. Such a call asks a person every time, in every mode including `bypassPermissions`. No allow rule, remembered consent, auto-mode classifier or hook answers it, and `plan` mode refuses it whatever its risk class. Tools that declare nothing are decided exactly as before.

## 3.3.1
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.

## 3.3.0
### Minor Changes

- 8242eff: Serialize each session's checkpoint writer and restore, and claim checkpoint directories atomically so concurrent processes cannot overwrite or reorder pre-images. Custom checkpoint-state hosts and project mutation boundaries must supply writer leases and atomic directory claims. The Node core exposes process markers anchored to an open directory descriptor (the caller supplies its operation lock) and a check that refuses links in an owned directory chain, for host implementations.

### Patch Changes

- 8242eff: Protect subagent log directories, refuse linked prompt-history targets, decode refused tool handoffs, and capture project files whose names start with two dots.

## 3.2.3
### Patch Changes

- 1f900da: A cassette recorded with, or replayed into, a Windows workspace path now replays correctly. The replay used to splice the recorded and the replay path into serialized JSON as plain text: a Windows path made that JSON invalid, and a recorded Windows path was never found, so the tool calls kept their recorded location. Paths are now rewritten string by string, escaped where they sit inside a tool call's JSON arguments, and the staleness hash treats both spellings of a path alike.
- bf901d7: On Windows, a hook, shell tool or background command that ends with a native program's exit code now reports that exit code. PowerShell's `-Command` used to turn every failed native command into exit code 1, so a hook that exited 2 to block a tool was read as an ordinary failure and did not block.

## 3.2.2
### Patch Changes

- Drop dangling tracker references (deleted backlog IDs, stage labels and closed issue numbers) from shipped comments, type declarations and runtime messages, so agents reading this package are not sent after tickets that no longer exist. No behavior change.

## 3.2.1

## 3.2.0
### Patch Changes

- ffaf7d5: Add the runtime half of owner-link admission. Secure mode remains dormant until the product enables it.

  The transport provides the spawner-pair exchange and bounded delivery of queued link frames. The CLI
  uses the exchanged runtime identity to admit owner links, receives read grants without a passphrase,
  locks keys when access ends, and refuses unsecured listener and control paths. The child-session spawn
  paths can be held while a handed-over descriptor is consumed, and the runtime uses that hold during the
  exchange.

## 3.1.2

## 3.1.1

## 3.1.0
### Minor Changes

- bc8de21: `@robota-sdk/agent-core` adds the sealer port that secure conversation seals artifacts through:
  `IArtifactSealer` (with `IArtifactContext`, `TArtifactKind`, an optional `writeGrant()` that hands
  sealing to another process without a secret, and optional `tagAuthorship()`/`verifyAuthorship()` for
  a tag only unlocked keys make — the one proof of who wrote an artifact, since anything sealed to the
  public key opens — with `onUnlock()` to tag what was written while locked), `TArtifactSealing`
  (`{ sealer } | 'plain'`, how every store states its sealing), `ArtifactLockedError` and
  `ArtifactCorruptError` with their guards, the sealed framing checks (`isSealedArtifactBytes`,
  `isSealedArtifactLine`, ...), and `createTestArtifactSealer` and `openTestWriteGrant` in
  `@robota-sdk/agent-core/testing`.
  `@robota-sdk/agent-core/node` adds the process identity readers (`readCurrentProcessIdentity`,
  `readBootId`, `readPidNamespace`, `readProcessStartTime`), and `writeOwnerOnlyFile` now also writes
  bytes and takes `durable`, `createOnly`, `beforeCommit`, `temporaryPath` and `linkFile`; a failure
  after the new content is in place throws `OwnerOnlyWriteUnconfirmedError`. `ensureOwnerOnlyDirectory`
  takes `durable` (flush the parent of every directory it creates) and `syncDirectory`.

  What to do: nothing.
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
- 9bc13f9: Stop sending OpenAI and Gemini the schemas they refuse. Projection now declares `items` on a bare array for both vendors and `properties` on a bare object for OpenAI, on the wire only; local validation keeps the declared schema. Gemini also receives a null type as `nullable` instead of an empty schema, only the `required` names that `properties` declares, and no empty `parameters` or `properties`. Strict OpenAI no longer receives `default` or a schema-valued `additionalProperties`. Dropping `additionalProperties: true` no longer adds a false "constraint not shown" note to a tool's description, and a tool with a cyclic or extremely deep schema is dropped from its request alone rather than failing it.

  Breaking: `hashToolSchema` is removed from `@robota-sdk/agent-core`. Its only use was to tell quarantine log lines apart, and the line itself now does that without walking the refused schema.
- 5b46d43: Add model-native web search to the OpenAI provider (hosted `web_search` on OpenAI's own Responses API) and the Gemini provider (Google Search grounding), enabled with the profile option `nativeWebTools.webSearch`. The CLI's default applies to OpenAI and leaves OpenAI-compatible endpoints alone. Gemini searches only when its profile asks, because Google's terms attach conditions to showing and storing grounded results that a terminal cannot meet.

  Breaking: `IProviderDefinition.nativeWebTools` is now a function of the profile being built and the environment the host passes, since the answer can depend on where a profile connects. The OpenAI definition no longer reads `builtInWebTools`, and it reads `nativeWebTools` strictly. New in `agent-core`: `readNativeWebSearchOption`, and `PROVIDER_CONTINUATION_METADATA_KEY`, opaque text a provider needs back on a later request, which the committed assistant message keeps. Gemini uses it to return signed function calls and server-side tool steps.
- fab48ad: The CLI keeps spilled tool results and the `/editor` buffer in owner-only, per-process directories of its state root instead of the shared operating-system temporary directory. They are removed when the run ends, including on a hangup, interrupt or termination, and the next start removes those a killed run left behind.

  `NodeToolResultSpillStore` and `createNodeToolResultSpillStore` take a `parentDirectory`: an existing owner-only directory the host owns, used as it is. A store there records its owner, is removed when the process ends without `shutdown()`, and can be cleaned up after a kill with the new `sweepStaleToolResultSpillDirectories(parent)`. The process-scoped directory helpers behind this are exported from `@robota-sdk/agent-core/node`.
- ea0e424: Make `agent-core`'s main entry platform-neutral and declare every package's runtime platform.

  - `@robota-sdk/agent-core` no longer reaches Node from its main entry. `runHooks` runs only the executors it is given (pass `new CommandExecutor()` and `new HttpExecutor()` from `@robota-sdk/agent-core/node`); `resolveEnvReference`, `hasUsableSecretReference`, `normalizeProviderConfig`, `resolveMediaProviderConfig`, `createImageProviderFromDefinition` and `createVideoProviderFromDefinition` take a required resolver; `processEnvResolver`, `resolvePlatformShell`, `UnsupportedShellError`, `IPlatformShell`, `IPlatformShellResolutionRequest` and `TShellKind` moved to `@robota-sdk/agent-core/node`.
  - Every export subpath that needs a Node host now maps `"browser": null`, so a browser bundler refuses it by name instead of failing on a Node built-in. `@robota-sdk/agent-tools` no longer ships a separate browser build: its main entry is Node-only until it becomes platform-neutral. ARCHITECTURE.md "Runtime platforms" lists which packages are platform-neutral, browser-only, or Node-only.
- 0fec62f: Add the lexical and byte helpers the platform-neutral framework needs, so a neutral package reaches for no `node:path`, `node:crypto`, `node:util` or `Buffer`.

  - `dirnamePath`, `basenamePath` (with Node's suffix quirk), `relativePath`, `relativeSegments`, `separatorOf` and `isRootedPath` join `resolvePath`, `joinPath` and `isAbsolutePath`. The platform is read from the path text. `relativePath` throws on a path that is not absolute, where `relativeSegments` answers `undefined`, as it does for a target on another root (two shares of one Windows server are two roots).
  - `utf8Decode` decodes UTF-8 and keeps a leading byte-order mark, as `Buffer.toString('utf8')` does; `base64UrlDecode` reads text the way `Buffer.from(text, 'base64url')` does; `isJsonEqual` answers as `isDeepStrictEqual` does for JSON-shaped values.
  - `IFileSystem` and `IFileSystemAsync` take a `TFileEncoding` (`'utf8' | 'utf-8'`) instead of Node's global `BufferEncoding`.
- b7b6cd0: Make the MCP client platform-neutral.

  - `@robota-sdk/agent-core` exports `sha1Hex` (string or bytes), beside `sha256Hex`, for a digest that names something and must stay equal to the one an earlier run wrote.
  - `@robota-sdk/agent-mcp`: the main entry no longer reaches a Node built-in, a Node global or `@robota-sdk/agent-core/node`, and the package moves to the platform-neutral list. `createStdioAdapter` (with `IMCPAdmittedStdioEndpoint`, `IMCPStdioAdapterOptions`, `IMCPStdioAuthority`, `IMCPStdioExecutable` and `IMCPStdioInput`), `createFileOAuthCredentialStore`, `createFileOAuthRefreshLock` (with `IFileOAuthRefreshLockOptions`) and `startOAuthCallbackServer` moved to the new `@robota-sdk/agent-mcp/node`. `MCPStdioError`, `MCPTransportEgressRefusedError` and `isExecutionEnvironmentName` stay on the main entry, so the session and the supervisor still classify a stdio or egress failure on every platform.
  - `@robota-sdk/agent-mcp`: `IMCPHttpTransportDeps` is `{ egress }`, required, instead of `{ policy?, lookup?, fetch? }`; `createStreamableHttpAdapter(deps)` and `admitHttpEndpoint(endpoint, deps)` no longer default it, `IMCPAdmittedHttpEndpoint.egress` is required, and `constructStreamableHttpTransport(admitted)` takes no second argument. `IMCPHttpEgress` judges a destination and opens the carrier every request of an admitted endpoint is sent through. `createNodeHttpEgress({ policy, lookup, fetch })` on `/node` is the egress of before — resolved-address policy, pinned connection, owner/test `fetch`. A browser host passes `{ egress: createWebFetchEgress() }` (web `fetch`, any `http:` or `https:` URL, nothing resolved or classified). A call without an egress does not compile, and one that omits it anyway is refused at admission with `egress-unavailable` before anything is sent.
  - `@robota-sdk/agent-mcp`: cancelling a tool call over Streamable HTTP still withdraws that call's own request on a legacy connection, as before; it is now done by JSON-RPC id and needs nothing from the host. A call's `traceparent` is its own per-request header, and its cancellation repeats it. A refused redirect is reported as one where a browser's `fetch` hides it as an `opaqueredirect` with status 0; it was retried as a transient failure.
  - `@robota-sdk/agent-mcp`: `IMCPOAuthNetwork` is a port (`get` and `post` returning a bounded response or a refusal) instead of `{ policy, lookup, fetch }`; `createNodeOAuthNetwork` on `/node` is the egress-policy implementation. `runMCPOAuthLogin` takes the loopback listener as an optional `callbackListener` (`IMCPOAuthCallbackListener`; `loopbackOAuthCallbackListener` on `/node`); without one a sign-in that needs it fails with `callback-unavailable`. The sign-in `state` is 32 random bytes in hex (it was base64url).
  - `@robota-sdk/agent-mcp`: a `headersHelper.command` is judged absolute by its own text (`C:\tool.exe` is absolute on any host) instead of by the host's `path`. Activation identity, definition fingerprints, security identities, truncated tool names and skill manifest digests keep the bytes they had.
  - `@robota-sdk/agent-cli` composes the Node pieces itself: its MCP composition, OAuth host and login command build the Node egress, OAuth network, credential files and loopback listener from the same options as before, so HTTP servers keep the pinned connection, the private-address refusal and trace propagation.
- 8069d0e: Make the plugin and executor packages platform-neutral.

  - `@robota-sdk/agent-core` exports `sha256Hex` (string or bytes), `hmacSha256Hex`, `randomHex` and `constantTimeEqual`, built on `jssha` and `crypto.getRandomValues`, so neutral packages need no `node:crypto`.
  - `@robota-sdk/agent-plugin`: the `file` strategies of `ConversationHistoryPlugin`, `LoggingPlugin` and `UsagePlugin` write through a `fileStore` option (the new `IPluginTextFileStore` port) and throw a `ConfigurationError` at construction without one; `FileHistoryStorage`, `FileUsageStorage` and `FileLogStorage` take the store as a constructor argument. `NodePluginTextFileStore` is the Node implementation, and `NodeSystemMetricsCollector` moved from the main entry, both on the new `@robota-sdk/agent-plugin/node`. `PerformancePlugin` reads system metrics only through a `metricsCollector` option: memory and CPU monitoring default to on when one is given and off otherwise, and turning monitoring on without one throws a `ConfigurationError` at construction.
  - `@robota-sdk/agent-executor`: `createDefaultBackgroundTaskRunners`, `createManagedShellProcessRunner`, `createScheduledTaskRunner`, `resolveBackgroundTaskShellCommand` and their option types moved to `@robota-sdk/agent-executor/node`; `nextScheduledFireOnOrAfter` stays on the main entry. `reportObserverFailureAsWarning` is replaced by `reportObserverFailureAsProcessWarning` on `/node`; the default observer-failure reporter of `BackgroundTaskManager` now writes a `console.warn` line prefixed with the same code (on Node it still reaches stderr), so a host that wants the process warning passes `onObserverFailure` (`SubagentManager` forwards the new option of that name).
  - `@robota-sdk/agent-executor`: the environment resolver argument of `resolveProfileApiKey`, `createProviderFromProfile` and `createProviderFromExactProfile` is required (pass `processEnvResolver` from `@robota-sdk/agent-core/node`), and `hookTypeExecutors` is a required option of `createWorktreeSubagentRunner` and `WorktreeSubagentRunner`, which no longer default to the command and HTTP hook executors.
- f5e3057: Make the provider packages platform-neutral.

  - The Anthropic, OpenAI, OpenAI-compatible, Gemini and built-in provider packages no longer reach Node: message ids come from the new `randomId()` in `@robota-sdk/agent-core` (the platform's `crypto.randomUUID`, with a `getRandomValues` fallback outside a secure context) instead of `node:crypto`.
  - `FilePayloadLogger` moved from `@robota-sdk/agent-provider-openai/loggers` to `@robota-sdk/agent-provider-openai/node`; `/loggers` keeps the platform-neutral `ConsolePayloadLogger`.
  - `GeminiProvider.canPropagateTraceContext()` reads a base-URL override from the client the SDK built instead of the environment, so it matches where the client sends: a `GOOGLE_VERTEX_BASE_URL` outside Vertex mode, which the SDK ignores, no longer suppresses trace context.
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

- 0a677e9: Make model-native web search a provider construction option. Sessions no longer switch it on (`IAIProvider.configureNativeWebTools` is removed); an Anthropic profile enables it with `options.nativeWebTools.webSearch`, and a provider definition declares the hosted web tools it supports in `nativeWebTools`. The CLI turns native web search on by default for every definition that declares it, unless the profile sets `nativeWebTools` itself.
- 1c19435: Give every process marker publication a fresh generation so a session writer cannot mistake a later marker from the same process for its own when the filesystem reuses an inode. Existing marker records remain readable. All writers sharing a session directory must use the cooperating operation-lock protocol.

## 3.0.7

## 3.0.6

## 3.0.5

## 3.0.4

## 3.0.3

## 3.0.2

## 3.0.1

## 3.0.0
### Major Changes

- 4eea54b: **`@robota-sdk/agent-core` removes `IMCPToolConfig` and `IToolFactory.createMCPTool()` with no compatibility facade.**

  Both were exported with no producer and no consumer. `IToolFactory` had no implementation anywhere in
  this repository — `grep -rn 'IToolFactory' packages/*/src apps/*/src` returned only the declaration
  and its export line — and nothing constructed an `IMCPToolConfig`. An MCP server definition is now
  owned by `@robota-sdk/agent-mcp` (MCP-001), which also absorbs the raw/validated/resolved
  forms, source provenance and shadow metadata, strict foreign `mcpServers` decoding, environment
  templates, whole-entry precedence, reversible disable overlays, redacted management projections and
  activation identity.

  `major` because an exported type and an interface member are gone. An external implementer of
  `IToolFactory` — there is none in this repository — stops compiling until it removes its
  `createMCPTool` member; a caller of the removed type must take the `agent-mcp` definition contract
  instead. No facade is retained deliberately: keeping a deprecated alias would re-create the state
  this change exists to end, two MCP contracts with one of them dead.

  `@robota-sdk/agent-mcp` is the same workspace package previously named `@robota-sdk/agent-tool-mcp`,
  renamed in place. It stays `private`, so the rename publishes nothing; MCP-002 owns its publication
  together with the official MCP TypeScript SDK client and the first product-reachable slice.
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
- 475e085: **BREAKING — CORE-028: the Node-only surface moves from the main barrel to `@robota-sdk/agent-core/node`.**

  `canonicalizePath`, `isPathInside`, `CommandExecutor` and `HttpExecutor` were exported from the main
  barrel. Each one needs `node:fs`, `node:path` or `node:child_process`, so the package's `browser`
  build had those three builtins in its static import graph — a package declaring a `browser` export
  condition while statically importing Node builtins. A bundler resolves that one of two ways: it
  errors, or it aliases the builtin to an empty object and the code fails later at a call site with no
  useful trace. Neither is a build you want to ship.

  The four now live at the `./node` subpath, which makes the dependency legible at the import site
  instead of hiding it inside a barrel. The main barrel's static graph imports zero Node builtins,
  which a test now holds at zero rather than at a list of known remainders.

  **Migration** — change the import path; no signature changed:

  ```ts
  // before
  import {
    canonicalizePath,
    isPathInside,
    CommandExecutor,
    HttpExecutor,
  } from '@robota-sdk/agent-core';

  // after
  import {
    canonicalizePath,
    isPathInside,
    CommandExecutor,
    HttpExecutor,
  } from '@robota-sdk/agent-core/node';
  ```

  `./node` carries `"browser": null`, declaring that the subpath has no browser implementation, so a
  resolver that honours a null target refuses it by name instead of quietly serving the Node build.

  That declaration is worth stating precisely, because it was measured rather than assumed. Bundling
  `import '@robota-sdk/agent-core/node'` under `['browser', 'import', 'default']` with the repo's own
  bundler does NOT stop at the null: through a workspace link it resolves the `source` entry and then
  fails on `node:fs`, `node:path` and `node:child_process`. The build still breaks, and the message
  still names the Node dependency, so the failure is visible either way — but by a different mechanism
  than the null, and only spec-compliant resolvers give the cleaner error. The claim here is the
  declaration, not a guarantee about every bundler.

### Minor Changes

- 1698be4: A child-process subagent can no longer send the parent's provider credential to a different
  endpoint.

  - **Before spawning a child**, the parent compares every environment variable that decides where
    the provider connects or which credential it sends. If the child's environment differs, the job
    is refused before the credential leaves the parent. The error names the variable, never its
    value. The variables compared are:
    - the proxy and TLS variables;
    - the variables the provider's SDK reads, such as `OPENAI_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and
      the Vertex settings;
    - the credential's own variable.
  - **The child** repeats the check before it builds its provider. It builds that provider from the
    parent's effective connection exactly: it no longer fills in a base URL, options or a default
    credential from its own registry, and a credential reference that resolves to nothing is refused.
  - **Where the effective connection comes from:** the parent applies its own definition defaults
    (base URL, options). `profileName` is sent only when it names the connection actually sent.
  - **New contracts:**
    - `IProviderDefinition.destinationEnvironment`, declared by every built-in provider.
    - `createProviderFromExactProfile`, `connectionEnvironmentNames`,
      `findConnectionEnvironmentDivergence`, `sealConnectionEnvironment`,
      `verifyConnectionEnvironment` and `TRANSPORT_ENVIRONMENT`.
    - The start payload's `connectionCheck`.
    - The child-process runner's `providerDefinitions` option, now required: a provider with no
      definition there is refused, because its connection cannot be checked.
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
- 9edae52: Remote MCP servers can authenticate with OAuth: `robota mcp login <name>` signs in, and sessions
  send the stored token.

  - **Declaring it:** `"oauth": { "clientId"?, "callbackPort"?, "authServerMetadataUrl"?, "scopes"? }`
    on a remote server definition, decoded into `IMCPOAuthConfig`.
    - `authServerMetadataUrl` must be `https`. `scopes` wins over the server's metadata and a 401's
      `scope`.
    - A `clientId` needs a `callbackPort`: a pre-registered client's redirect URI is fixed.
    - `clientSecret`, unknown keys and `${}` templates are refused; `oauth` beside `headersHelper`,
      or on a stdio server, is refused.
    - `oauth` is no longer reported as unsupported authentication, and it is part of the definition
      fingerprint.
  - **Signing in** (`runMCPOAuthLogin`; `robota mcp login <name> [--client-secret]`):
    - Discovery is done here, not by the SDK's `discoverOAuthServerInfo`: the protected-resource
      metadata `resource` must be the canonical server URL, the authorization server's `issuer` must
      be the server it was fetched for, the server, authorization, token and registration
      endpoints must be `https`, and the authorization server must advertise PKCE `S256`
      (`pkce-unsupported` otherwise). A 401's `resource_metadata` is never followed to another origin,
      and a server without resource metadata is not guessed at.
      `authServerMetadataUrl` skips resource discovery.
    - Dynamic client registration when there is no `clientId`; PKCE, a random `state` and the
      RFC 8707 resource indicator on the authorization request; the RFC 9207 `iss` checked on the
      redirect when sent, and required when the server promises it.
    - The loopback callback listens on `127.0.0.1`, checks `Host`, answers only `GET /callback` with
      the sign-in's `state` (compared in constant time), once, within 5 minutes, and serves a static
      page that never shows `error_description`.
    - The browser opens by argv (`open`, `xdg-open`, `rundll32 url.dll,FileProtocolHandler`) and only
      for an `https` URL. `--client-secret` asks for the secret without echo (or reads stdin's first
      line) and only for a pre-registered client.
  - **Network:** every OAuth request goes through the egress policy and is capped at 256 KiB.
    `agent-core` adds `postWithEgressPolicy`, which refuses a redirect (`redirect_refused`) instead
    of following it; registration, token and refresh requests use it.
  - **Storage:** `IMCPOAuthCredentialStore` (`get`/`set`/`delete`), keyed by the server's security
    identity and canonical URL together. `createFileOAuthCredentialStore` keeps 0600 files in a 0700
    `the configured user data directory`. The issuer, token endpoint and client (with its secret, if any, and
    the client authentication method dynamic registration returned) are stored with the tokens. A
    sign-in stores its credential under the refresh lock, so a refresh in flight cannot overwrite it.
  - **Sessions** (`createOAuthAuthenticator`, wired for every `oauth` definition):
    - Sends the stored token as `Authorization: Bearer`, refreshing it first when expired — including
      a token cached earlier in the session — and only at the stored token endpoint.
    - One refresh at a time per credential: in a process through `MCPSingleFlightCache`, across
      processes under `createFileOAuthRefreshLock`, re-reading the store once the lock is held. A
      stale lock is taken over, and a lock released, only after it is renamed aside and proven to be
      the one judged — never another process's fresh lock.
    - A 401 rediscovers, then refreshes once and retries; an authorization server that changed clears
      the tokens — compared, under the lock, with what is stored then, so a newer sign-in is kept. `invalid_grant`, or nothing stored, asks the user to run `robota mcp login <name>`. A 403
      `insufficient_scope` fails and names the scope.
    - An `oauth` definition is never connected without the authenticator (`oauth-unavailable`).
  - Failures are `MCPOAuthError` with a fixed reason; no code, verifier, token, secret or
    authorization-server text reaches an error, a notice or a log.
- 4078a72: Model fallback chain. `--fallback-model a,b` (or the `fallbackModel` settings array; the flag wins) names up to three models a turn moves to when its model is overloaded, unavailable or failing on the server. An entry is a provider profile, `profile:model`, a bare model on the primary's provider, or `default`. The move happens only before any output has streamed, lasts for the current turn, and is shown as a system note; entries that cannot be built are passed over and entries outside the organization's `allowedProviders` are dropped with a notice. `FallbackProvider` in agent-framework implements it over the session's provider; `IChatOptions` gains `executionId`, `onModelFallback` and `preserveContextWindow`, `IAIProvider` gains optional `resolveModelRoute`, and the execution loop emits a `provider_fallback` event and attributes requests, call observations, committed replies, the response cache and usage to the model that answered. A turn that ran on more than one model records per-model `modelShares` on its usage observation, which personal usage reports split by model and provider. A `/provider` switch keeps the chain, read again for the new primary.
- 4c73a0b: Provider failures keep the vendor's HTTP status and error type. `ProviderError` gains `status` and `type`, adapters throw `ProviderError` (or `RateLimitError` for a rate limit) instead of a bare `Error`, an Anthropic mid-stream `overloaded_error` event surfaces as a `ProviderError` with that type, and media errors carry `status`. New `classifyProviderFailure` says whether a failure is worth retrying on another model, and `toProviderError` is the shared adapter mapping.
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
- ec5e477: Add a credential store port (`ICredentialStore` in `agent-core`) and keep the CLI's secrets behind it: the OS keychain through the optional `@napi-rs/keyring` binding (macOS Keychain, Windows Credential Manager, Linux Secret Service), else an owner-only file under `the configured user data directory`. The backend is chosen at first use, recorded, and named by `/remote-control status`; a recorded keychain that stops working fails closed instead of degrading to the file.

  The remote-control host identity key moves into the store. The old `the configured user data directory` may have been copied by backups or dotfile sync, so it is not carried over: on the first run after upgrading a new host key is generated, the old file is removed, and the operator is told once that trusted devices must pair again.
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
- be0e53c: A tool instance shared by several sessions sends each call's span to the session that made the call.

  - **Before:** each session set its event service on the shared instance, so the span went to whichever session had set it last.
  - **`agent-core`:** `IToolExecutionContext` gains an optional `instanceEventService`. `FunctionTool` emits its span there when a call carries one.
  - **`agent-session`:** the permission wrapper keeps its session's service and passes it with every call.
- 9f46375: A run can record its model calls and tool effects in a journal the host owns, and continue from it
  later. Pass `executionJournal` in the run options: each model request and response, and each tool
  call's intent, start and result, is written and awaited before the run moves on. If a write fails,
  the run stops with an `ExecutionJournalError`, even when it is also being cancelled; the model never
  sees it as a tool failure it could retry. A journaled run waits for a cancelled model call to
  finish, because its late reply can still carry usage or tool calls that must be recorded.

  With a journal that can also read its records back (`IRecoverableExecutionJournal`), a new `ConversationAgent`
  for the same conversation continues where the old one stopped, without new user input and without
  repeating calls whose results were saved:

  - `ConversationAgent.resumeToolCalls()` runs the latest saved batch of tool calls without calling the model.
  - `ConversationAgent.resume()` continues the whole execution, keeping its remaining round and repeated-input
    limits. It refuses a different provider or model. Turn-level lifecycle hooks do not run again, and
    structured output cannot be recovered. A deferred tool the execution had loaded that is no longer
    registered raises `ExecutionRecoveryError`.

  A tool can ask for an answer before it acts, through `continuation` on its execution context. The
  request is saved and the run ends with `ExecutionSuspendedError`, without a completion or failure.
  Tools already running beside it finish and save their real results; only calls not yet started wait.
  Answering it through `toolResponses` on a later `resume()` continues the same action; an unanswered
  request never lets the tool act. A tool call that may have started without a saved result raises
  `ExecutionRecoveryError` and must be reconciled by the host: it is never run again automatically.
  `isExecutionControlError` recognizes these errors. `callJournaledProvider`, with an
  `IModelJournalContext`, journals a model call made outside a run.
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
- fec722f: Carry a trusted canonical absolute execution root from DAG product composition through worker task
  input and node lifecycle context. Filesystem-capable DAG nodes now use that injected authority instead
  of ambient `process.cwd()`, and authored `cwd` values may only narrow it.

  BREAKING: `ITaskExecutionInput`, `INodeExecutionContext`, worker composition dependencies,
  `LocalDagRuntimeProvider`, and the CLI-local runner now require an execution root at their non-convenience
  boundaries. `createDagFramework()` preserves no-argument construction by validating and capturing its
  current directory at the factory boundary. The filesystem-backed skill node is explicitly Node-only and
  no longer advertises a browser export condition.
- 2d3b2c0: Make shell resolution executable-aware across managed and scheduled background command runners. The core
  resolver now accepts one request with explicit-executable precedence, returns matching argument families
  for sh/bash, PowerShell/pwsh, and cmd, and fails closed with `UnsupportedShellError` for unknown explicit
  executables. Executor exposes one shared request adapter and both concrete runners consume its pair.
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
- 9fbab1b: Provider DIP Stage B (ARCH-PROVIDER-003), part 1: collapse infrastructure. Adds the
  provider-registry-driven `@robota-sdk/dag-node-llm-text` node that supersedes the
  per-vendor LLM nodes + router, relocates the provider config resolver into
  `agent-core`, adds SSOT cost/allowedModels fields, inverts the `llm-text` validator
  tombstone, and wires `createDagFramework({ providers })`. Additive — the per-vendor
  nodes still exist; consumer migration + their removal follow in part 2.
- b6d14ce: Make the universal JSON-schema subset able to express an object, so a nested `z.object()` keeps its
  properties and required fields instead of reaching the model as `{ "type": "object" }`. Tools and
  structured-output schemas with one level of nesting are now advertised in full and enforced on the
  tool-input path; `z.union` / `z.discriminatedUnion` / `z.literal` are supported and map to `anyOf`
  and single-value enums; `.nullable()` keeps its null branch; and Zod's `strip`, `strict` and
  `passthrough` modes stop collapsing into two `additionalProperties` emissions. Fixes the shipped
  `Computer` and `AskUserQuestion` built-ins, whose action and question fields were being dropped
  entirely.

  `agent-core` is **minor**, not patch: `IObjectParameterSchema` is a new export, and
  `IParameterSchema.type` became optional (a union node carries `anyOf` instead of a type), which is a
  consumer-visible type change — two call sites in this repo needed editing to keep compiling.
  `additionalProperties` also widened to `boolean | IParameterSchema`, and `required` and `anyOf` are
  new members. The provider packages are **patch**: each adapts to the widened subset without changing
  its own public surface.

### Patch Changes

- 7b6234c: A tool call whose arguments fail to decode to a JSON object (invalid JSON, or a `null`/scalar/array
  root — including a stream truncated mid-argument) no longer breaks the rest of its batch or the round
  after it. Every other call in the same batch still executes and gets its real result; the malformed
  call gets a clear per-call error instead, naming the tool and call id, and the run continues rather
  than rejecting. The Anthropic and Gemini providers no longer throw when building the next request
  from a conversation that still carries that call's original malformed arguments.
- 8bd5fac: Cached input tokens are no longer dropped (#3209 R3). The OpenAI and OpenAI-compatible adapters read
  `prompt_tokens_details.cached_tokens` (Chat Completions, including the final streamed usage chunk) and
  `input_tokens_details.cached_tokens` (Responses, OpenAI and Qwen) into `cacheReadTokens` on the message
  usage: the part of the prompt served from the provider's prompt cache, present only when reported.
  It reaches the committed assistant message, `readTokenUsageFromMessage()`, and the
  `provider_call_completed` execution event, so a consumer can apply the cache discount.

  New `sumMessagesUsage(messages)` sums the usage on assistant messages (with `cacheReadTokens` when any
  reported it), so one run's usage is `sumMessagesUsage(agent.getHistory().slice(before))` without
  converting through `messageToHistoryEntry` (#3209 S1). `sumHistoryUsage` returns the same triple as before.

  A forced-summary reply now keeps the usage its provider reported the same way a tool round's reply
  does: an endpoint that omits `total_tokens` no longer loses exactly the summary call's usage (#3209 N3). Counts
  the adapter could not attest as a consistent total are recorded with `usageProvenance: 'partial'`.
- 57280bf: Every published package now declares `"engines": { "node": ">=22.12.0" }`. Before, 27 of the 38
  packages declared no floor (`agent-core`, `agent-tools` and every provider among them),
  `agent-session` and `agent-file-authority` declared `>=20.19.0`, and the other nine declared
  `>=22.0.0`, so a consumer on Node 20 saw at most a warning from a transitive dependency.

  Why 22.12: `agent-cli` and `agent-ui-terminal` need Node 22 through `ink` 7, and the CommonJS entries
  of `agent-tools` and its dependents, `agent-transport`/`node` and its dependents, and
  `agent-ui-terminal` `require()` ESM-only dependencies (`p-limit`, `jose`, `chalk`), which Node 22
  supports unflagged only from 22.12. `engines` is advisory unless the consumer enables `engine-strict`.

  No code changes: `tsdown` now reads `node22.12.0` as its build target from the field.
- 5033dd9: When the round cap ends a run on a tool round and the follow-up summary call fails, `run()` and
  `runStream()` now reject with that call's own provider error (for example a `RateLimitError` with
  `recoverable: true`, or the provider's 400 error) instead of a generic
  `[STRICT-POLICY] Failed execution result missing error field` error. The failure is recorded in
  history like a failed round. An aborted summary call now resolves the run as interrupted, like an aborted round, instead of failing.
- 18c0d5c: Every published package now exports `./package.json`, so `require('<package>/package.json')` and
  `import('<package>/package.json', { with: { type: 'json' } })` work instead of failing with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`, and each tarball now ships the package's `CHANGELOG.md`.
- dbd888d: A `run()` or `runStream()` whose signal is already aborted when its turn comes now fails as an abort:
  `name === 'AbortError'`, so `isAbortFailure(err)` holds without the signal. The signal's own reason is
  thrown when it already is an `AbortError` (the default `controller.abort()`); any other reason,
  including an error that only wraps an abort, becomes the `cause` of an abort error whose message says
  `Run aborted before it started`, or `Run aborted while queued behind another run on this instance`
  only when the run actually waited behind another. It still never reaches the provider or the history.
  Previously it was a plain `Error` that always claimed the run had been queued.
- 1887e54: A run's answer now comes from its own turn. A turn run with `allowToolOnlyCompletion` that ends in
  tool calls resolves with `''` instead of throwing a `[STRICT-POLICY]` error, and a later turn that
  produces no text no longer resolves with the previous turn's answer. An aborted run resolves with the
  text it committed before the abort (the same text history keeps, marked `interrupted`) instead of
  `''`, and its result lists the tool calls the turn handled before the abort. `tokensUsed`, which plugins receive
  after each run, counts only that run's provider calls instead of the whole conversation's.
- 41cca13: Fixed `run(input, { allowToolOnlyCompletion: true })` throwing an internal `[STRICT-POLICY]` error
  when a round produced neither a tool call nor any text — for example a tool-calling decision agent
  whose model answered with nothing at all. `allowToolOnlyCompletion` only widens what counts as a
  finished turn (a tool call alone, with no final text); an ordinary text-only reply already completes
  normally and is unaffected, and a turn that ends in tool results still resolves with `''`. A turn
  that ends with neither text nor a tool result now rejects with a new, catchable `EmptyCompletionError`
  (`code: 'EMPTY_COMPLETION'`) instead of the internal invariant message; `resume()` of such an
  execution raises the same error.
- ada3841: Dispatch tool-call plugin hooks around each decoded attempt, including unknown-tool refusals,
  and emit the event emitter plugin's before-execution event. A pre-effect wait resumes the same
  logical call without repeating its before hooks; recovered results do not replay call hooks.

  Pair parallel tool analytics by the logical execution ID, including calls of the same tool.
- 5093a30: A `the agent runtime` run now calls `beforeConversation`, with `beforeExecution`, and `onStreamingChunk` for
  each streamed piece of text, in order; the round waits for those chunk hooks before it goes on,
  whether the provider call returned, failed or was interrupted. `EventEmitterPlugin` therefore emits
  `CONVERSATION_START`.

  The run result's `toolCalls` now carry each executed call's id and `result: null` for one that
  failed, so `EventEmitterPlugin` emits `TOOL_ERROR` instead of `TOOL_SUCCESS` for a failed call, and
  `WebhookPlugin`'s `tool.executed` payload reports it as failed with its call id.

  `EXECUTION_START`, `EXECUTION_COMPLETE` and `EXECUTION_ERROR` are marked deprecated: no run emits
  them; the `AGENT_EXECUTION_*` events are the ones a run emits. `beforeToolCall`,
  `beforeToolExecution` and `afterToolCall` are still not called.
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
- 3ab2eca: - External presets accept every permission mode a session does, `auto` included; `auto` used to fail validation.
  - `createDagFramework({ ports: { costMeta } })` wires cost-metadata management; without it cost operations still report that they are unsupported.
  - `startCli()` runs the subagent worker when a subagent starts the embedder's entry script again, as the product executable already did; an embedded CLI used to start a second CLI there.
  - The provider `executor` option docs no longer import a `RemoteExecutor` that does not exist, and `IRemoteExecutorConfig` is marked deprecated: nothing implements a remote executor.
- 2c612ba: Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- 66af868: Accept Claude-compatible WebFetch domain permission rules during session initialization while preserving hostname boundaries and deny/ask enforcement.
- 6f41c53: Update Zod, OpenAI, and Undici to patched releases so installed Robota artifacts do not carry the
  known production dependency vulnerabilities. The Zod schema bridge now preserves the supported
  object, record, enum, literal, wrapper, and transform contracts on Zod 4, and the OpenAI-compatible
  response parser safely ignores non-function tool-call variants introduced by the current SDK.
- a009f5b: Provider DIP Stage E (ARCH-PROVIDER-006): repo-hygiene + policy cleanup. Codified the
  Family Decomposition Rule in project-structure.md (split driver = consumer/third-party
  opt-in installability / extension-point registration, not dep-weight). Removed dangling
  tracked references to deleted packages (tsconfig project refs, eslint glob, changeset
  config `fixed` + pending changeset files), pruned 37 dead `.changeset/pre.json` entries,
  and removed 24 untracked husk directories. Closes ARL-15 — the provider dependency-
  inversion arc (Stages A–E) is complete.
- c207a31: Keep automatic compaction aligned with the active model and pending input, preserve provider usage when estimating new context, and keep summary text out of the response stream. Display live context changes and successful automatic compaction in the shared app interface.
- 9b4f63b: Allow explicitly borrowed providers to outlive agent destruction and Session shutdown while keeping
  owned providers as the default. Track replaced and removed provider cleanup, expose current provider
  registrations after swapping, and hold Roundtable resource leases until runtime teardown finishes.
  Borrowing does not permit concurrent provider use across leases.
  Serialize manager lifecycle transitions so reinitialization cannot admit providers during pending teardown.
- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- e477440: CORE-033: the abnormal paths now emit the required replay events, and history stays append-only

  `provider_request`, `assistant_message_committed` and `history_mutation` are REQUIRED families, and
  `agent-session` builds its session log from them: replaying every announced append, in order, is
  supposed to reconstruct the conversation. Three engine sites appended without announcing, so the
  reconstruction diverged at exactly the moments a reader goes to the log — the round cap, the
  hard-capacity block, and a provider failure. On a capped run the summary the user actually read was
  absent from every replay, and the provider call that produced it was invisible.

  - The forced-summary call emits `provider_request` (`forcedSummary: true`, carrying the assembled
    messages), then `assistant_message_committed` and `history_mutation` for the summary it commits.
  - The hard-capacity block announces its diagnostic — the only message explaining why the turn stopped.
  - A provider failure announces the `Request failed: …` record it appends.

  The forced-summary call also **rewrote** history: it appended a synthetic round-limit instruction,
  sent it, then removed it with `clear()` + re-add — a non-append mutation this vocabulary has no way
  to describe. The instruction is a per-call prompt artifact, so it no longer enters the conversation
  store at all; it exists only in the outgoing array, the same shape the structured-output transport
  uses for a schema instruction. Nothing is added, so nothing has to be removed, and `mutation` still
  needs no removal member.

  The item also reported that the streaming path emitted no families at all. CORE-042 had already
  fixed that by removing the second engine — `runStream` runs the same `execute()` — and this change
  adds the test that says so rather than leaving it assumed.
- 9dcb5da: CORE-035: the identical-tool-input loop guard throws a named error, and the SPEC now matches it

  The SPEC documented an `AbortError` thrown at the Nth identical call. The code threw a bare `Error`
  at the N+1th. The type difference was behavioral, not cosmetic: `isAbortFailure` resolves an
  `AbortError` as `success: true, interrupted: true`, so a run that detected a pathological loop and
  produced no answer would have been reported as a SUCCESS.

  Resolved toward the code's semantics and the SPEC's intent, which are not the same thing:

  - **Failure, not abort.** A guard trip is the agent giving up, not the user cancelling. `AbortError`
    means the caller asked the turn to stop, and here nobody did.
  - **Named, not bare.** `SameToolInputLoopError` (`code: 'SAME_TOOL_INPUT_LOOP'`, `category: 'system'`,
    `recoverable: true`) carries `toolName`, `callCount` and `maxSameToolInputs`. Naming a type is what
    the SPEC was reaching for: a caller must be able to tell "the agent looped" from "the network died",
    and CORE-027 carries those fields out intact.
  - **`maxSameToolInputs` is a MAXIMUM.** The Nth identical call is allowed; the N+1th trips. The SPEC's
    "N or more times" contradicted its own option name.

  `ErrorUtils` moves to `utils/error-utils.ts`, split from the class taxonomy it operates on — two
  responsibilities in one file, and keeping them together made the taxonomy file impossible to extend.
  Both remain exported from the package entry.
- a95ca85: Apply `config.systemMessage` on the streaming path. `runStream()` built its provider request straight
  from the conversation store and never entered the session initialization that attaches the system
  prompt, so an agent obeyed its persona through `run()` and ignored it through `runStream()` — silently,
  on the default interactive surface. An agent used through both entry points only acquired its prompt
  from the first non-streaming turn onward.

  The streaming path now enters the same `initializeConversationStore` the round path enters, so the
  prompt, the inject-once rule and the conversation restore are owned in one place. Contained under
  CORE-042, which is the duplication itself.
- 0382a51: CORE-041: `z.nativeEnum()` and `z.date()` convert; the rest of the boundary is published, not discovered

  `zodToJsonSchema` threw `Unsupported Zod type: …` on five constructs, so a schema Zod accepts could
  not be turned into a tool or a structured-output spec. Re-running the decision the item reserved,
  those five are two different problems:

  - **`ZodNativeEnum` and `ZodDate` are exactly expressible** and were missing for no reason.
    A native enum becomes an `enum` of its VALUES — for a numeric TypeScript enum the compiler's
    reverse mapping is filtered out, so a field accepting `0` is no longer advertised as accepting
    `"Low"`. A date becomes `{ type: 'string', format: 'date-time' }`, which is not a lossy stand-in:
    JSON has no date type, so a string is what the provider receives either way.
  - **`ZodTuple`, `ZodIntersection` and `ZodLazy` are not expressible**, and still throw. A tuple needs
    positional `items` (the subset models `items` as one schema), an intersection needs `allOf`,
    recursion needs `$ref` — none of which the field-enumerated provider mappers would forward.
    Adopting `zod-to-json-schema` does not dissolve this, as CORE-039 had conceded it might: the
    library emits exactly those constructs. The difficulty was never parsing Zod; the target language
    cannot say these things.

  Mapping them lossily was rejected — a tuple flattened to `array of anyOf[...]` would tell the model
  that any order and any length are acceptable, a contract the author did not write.

  The error now names the construct, says why the subset cannot carry it, and names a Zod expression to
  write instead. `Unsupported Zod type: ZodTuple` told a consumer the name of their own construct and
  nothing they could act on.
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
- 39554a1: CORE-047: the model-configuration API is reachable before the first turn

  `getModel()`, `setModel()` and `swapDefaultProvider()` refused on a freshly constructed agent with
  `Agent must be fully initialized before ...`. So you had to ask the model a question before you could
  ask which model you were using.

  The state they guarded — the provider registry and the current `(provider, model)` pair — turned out
  to be synchronous and derived entirely from config the constructor had already validated. It merely
  lived inside the async initializer, next to work that genuinely is async (modules, plugins, the
  execution service). Both steps now run in the constructor, so an agent knows which model it is
  configured for from the moment it exists, and the readiness guard on those three methods protected
  nothing and is gone.

  A destroyed agent still refuses — and now says so accurately (`AIProviders was disposed`) instead of
  misreporting teardown as missing initialization.

  `ConversationAgent.ensureReady()` is unchanged and remains the way to complete the asynchronous half without
  running a turn. It is no longer a precondition for reading or changing the model.
- d28430a: CORE-048: `resolveStructuredOutputCapability` is exported

  `TStructuredOutputMechanism` and `TStructuredOutputProvenance` were already public while the function
  that produces them was not — a caller could name the answer but not obtain it. Exporting it also lets
  a consumer ask, before spending a call, what will happen to their schema against a given
  `(provider, model)` pair.

  No behaviour changed. This falls out of CORE-048, which asked whether a forced tool call should join
  the mechanism vocabulary and answered no: the transport would need a provider that both lacks a
  schema parameter and has enforceable strict tool arguments, and across this workspace that
  intersection is empty.
- 7d9cc66: Add trusted host scheduling for model tool rounds, with dependencies, bounded independent work,
  and shared-resource reader/writer exclusion. Unknown resources serialize conservatively. Failed
  predecessors or invalid plans produce paired skipped receipts, while settled recovery receipts
  and already running sibling outcomes remain intact.
- 7d9cc66: Retain typed text and image observations alongside structured tool data through runtime settlement, history, and recovery. Deliver tool images as native content in OpenAI Responses and Anthropic requests, retain structured error receipts, include media in bounded result admission, and reject malformed MCP image observations with reconciliation state intact.
- 7d9cc66: Preserve a result for each remaining call when a sequential tool batch stops after failure. Persist skipped calls without dispatch and reject recovery records that claim an executed action was skipped.
- df02568: Local OpenAI-compatible servers can be set up without saving a placeholder API key. Explicit credentials and environment references remain effective for authenticated servers and connection tests. Optional credentials are managed through the user-only provider edit command.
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
- 9c6a8db: Provider adapters now throw the specific typed failure a vendor response describes, instead of a
  generic `ProviderError` carrying only its status. A 401/403 (or a vendor-specific authentication type)
  becomes an `AuthenticationError`; a response naming an unavailable model — by code or, when the vendor
  gives neither (Anthropic's and Gemini's real bodies carry no distinguishing code), by its message —
  becomes a `ModelNotAvailableError`, whose `model` is now optional since a bare HTTP status does not
  always name one; a transport failure becomes a `NetworkError`, which now also carries the provider
  name. A 429's `retry-after` header (a delta or an HTTP-date) is read into `RateLimitError.retryAfter`
  when the vendor sends one.

  Vendor error text is scrubbed of anything that reads like a credential — an `Authorization`/`Bearer`
  value, an API key in a header, query string or JSON body, a bare `sk-`/`AIza…` token — before it is
  kept on any of these typed errors, so a misconfigured self-hosted gateway that echoes a request back
  can no longer leak one into a message or a "Details" disclosure. The new `scrubSecrets` export applies
  the same scrubbing to arbitrary text.
- dfb9b15: Release the integrated provider credential isolation and consumer runtime and interaction composition updates.
- 7d9cc66: Retain typed resource and audio observations alongside structured tool results through history, durable receipts, recovery, size admission, and session persistence. Preserve opaque resource references without fetching them, project embedded text and explicit unsupported binary/audio diagnostics into provider requests and compaction transcripts, and validate persisted observation shapes on reload.
- 7d9cc66: Retain registered tool source attribution in observations and preserve ordered outcome receipts independently of conversation summaries.
- d6b9404: Remove polynomial-ReDoS backtracking (SEC-003, CodeQL `js/polynomial-redos`) from three parsers whose input is not repo-controlled.

  `parseStructuredResponseText` (agent-core) parses raw model output; its fenced-code-block regex used `\s*\n`, and because `\s` also matches a newline the two overlapped, so an unterminated fence containing many blank lines was rejected in O(n^2) — 12.7s for a 400 KB string, now ~1ms. The whitespace run is now restricted to horizontal whitespace, which makes the newline split point unique.

  `/schedule cron` and `/monitor` (agent-command) are declared `modelInvocable: true`, so their argument string is composed by the model. Both matched the trailing instruction with `\s+(.+)$`; since `.` also matches a space the split point was ambiguous and a non-matching argument cost O(n^2) — ~15s for a 200 KB argument, now <1ms. The instruction is now required to start with a non-space character, which pins the split point without changing which inputs are accepted.

  No behaviour change: the set of accepted inputs and the parsed values are identical in every case.
- 62663ae: Harden local file writes, permission denials, monitor access, and one-time external event admission.
- 23a30cd: Preserve paired tool history when the repeated-input guard rejects an ordinary run, recording every blocked batch member as undispatched while retaining the original failure.
- 7d9cc66: Observe scheduler queue intervals separately from pre-dispatch admission, permission and tool work.
  Preserve valid duration totals when live trace detail is bounded, reporting invalid evidence explicitly
  through content-free console and OTLP traces without altering dispatch, recovery or settlement.
- 9814afc: Type-SSOT convergence (TYPE-003; re-audit CONTRACT-002/003/011/012 + RUNTIME-47 + STRUCT-04). Behavior is unchanged — this is a type-level refactor. `ITokenUsage` (agent-core) is confirmed as the usage-triple SSOT: `ISessionUsageTotals` and `IBackgroundTaskUsage` become aliases, and every inline `{ promptTokens; completionTokens; totalTokens }` copy (service/orchestration/executor/remote-client shapes) now references the SSOT (structurally identical → patch). The subagent-job contracts derive from the background-task SSOT — `TSubagentJobStatus = Exclude<TBackgroundTaskStatus, 'paused'>`, mode alias, and a `Pick`-projection `ISubagentJobState` — with a compile-enforced parity test so a drifting hand copy can no longer exist. `@robota-sdk/agent-session` is minor because the public `ISessionRecord` type is now the typed `IInteractiveSessionRecord` alias (previously a relaxed `unknown[]` mirror): runtime behavior of `SessionStore` is identical, but downstream code that assigned loose payloads to the record's fields may need explicit casts at its own trust boundary (the framework store facade's `as unknown as` cast bridge is deleted). agent-session's duplicate `@robota-sdk/agent-core` deps/devDeps declaration is also removed (STRUCT-04).
- 7d9cc66: Retain registered attribution on refused and interrupted call receipts without replacing the source of actual or recovered settlements, and project undispatched registered calls into live and restored presentation history.
- 02053ec: Leave unregistered DeepSeek model costs unknown instead of applying unrelated legacy model prices.

## 3.0.0-beta.106

## 3.0.0-beta.105

## 3.0.0-beta.104

## 3.0.0-beta.103
### Patch Changes

- 6f41c53: Update Zod, OpenAI, and Undici to patched releases so installed Robota artifacts do not carry the
  known production dependency vulnerabilities. The Zod schema bridge now preserves the supported
  object, record, enum, literal, wrapper, and transform contracts on Zod 4, and the OpenAI-compatible
  response parser safely ignores non-function tool-call variants introduced by the current SDK.

## 3.0.0-beta.102

## 3.0.0-beta.101
### Patch Changes

- 62663ae: Harden local file writes, permission denials, monitor access, and one-time external event admission.

## 3.0.0-beta.100

## 3.0.0-beta.99

## 3.0.0-beta.98

## 3.0.0-beta.97
### Patch Changes

- c207a31: Keep automatic compaction aligned with the active model and pending input, preserve provider usage when estimating new context, and keep summary text out of the response stream. Display live context changes and successful automatic compaction in the shared app interface.
- 9b4f63b: Allow explicitly borrowed providers to outlive agent destruction and Session shutdown while keeping
  owned providers as the default. Track replaced and removed provider cleanup, expose current provider
  registrations after swapping, and hold Roundtable resource leases until runtime teardown finishes.
  Borrowing does not permit concurrent provider use across leases.
  Serialize manager lifecycle transitions so reinitialization cannot admit providers during pending teardown.
- 23a30cd: Preserve paired tool history when the repeated-input guard rejects an ordinary run, recording every blocked batch member as undispatched while retaining the original failure.

## 3.0.0-beta.96

## 3.0.0-beta.95
### Minor Changes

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

- 02053ec: Leave unregistered DeepSeek model costs unknown instead of applying unrelated legacy model prices.

## 3.0.0-beta.94

## 3.0.0-beta.93
### Patch Changes

- Release the integrated provider credential isolation and consumer runtime and interaction composition updates.

## 3.0.0-beta.92
### Patch Changes

- Local OpenAI-compatible servers can be set up without saving a placeholder API key. Explicit credentials and environment references remain effective for authenticated servers and connection tests. Optional credentials are managed through the user-only provider edit command.

## 3.0.0-beta.91

## 3.0.0-beta.90

## 3.0.0-beta.89

## 3.0.0-beta.88

## 3.0.0-beta.87

### Patch Changes

- Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- 66af868: Accept Claude-compatible WebFetch domain permission rules during session initialization while preserving hostname boundaries and deny/ask enforcement.
- 7d9cc66: Add trusted host scheduling for model tool rounds, with dependencies, bounded independent work,
  and shared-resource reader/writer exclusion. Unknown resources serialize conservatively. Failed
  predecessors or invalid plans produce paired skipped receipts, while settled recovery receipts
  and already running sibling outcomes remain intact.
- 7d9cc66: Retain typed text and image observations alongside structured tool data through runtime settlement, history, and recovery. Deliver tool images as native content in OpenAI Responses and Anthropic requests, retain structured error receipts, include media in bounded result admission, and reject malformed MCP image observations with reconciliation state intact.
- 7d9cc66: Preserve a result for each remaining call when a sequential tool batch stops after failure. Persist skipped calls without dispatch and reject recovery records that claim an executed action was skipped.
- 7d9cc66: Retain typed resource and audio observations alongside structured tool results through history, durable receipts, recovery, size admission, and session persistence. Preserve opaque resource references without fetching them, project embedded text and explicit unsupported binary/audio diagnostics into provider requests and compaction transcripts, and validate persisted observation shapes on reload.
- 7d9cc66: Retain registered tool source attribution in observations and preserve ordered outcome receipts independently of conversation summaries.
- 7d9cc66: Observe scheduler queue intervals separately from pre-dispatch admission, permission and tool work.
  Preserve valid duration totals when live trace detail is bounded, reporting invalid evidence explicitly
  through content-free console and OTLP traces without altering dispatch, recovery or settlement.
- 7d9cc66: Retain registered attribution on refused and interrupted call receipts without replacing the source of actual or recovered settlements, and project undispatched registered calls into live and restored presentation history.

## 3.0.0-beta.86

## 3.0.0-beta.85

### Patch Changes

- 41cca13: Fixed `run(input, { allowToolOnlyCompletion: true })` throwing an internal `[STRICT-POLICY]` error
  when a round produced neither a tool call nor any text — for example a tool-calling decision agent
  whose model answered with nothing at all. `allowToolOnlyCompletion` only widens what counts as a
  finished turn (a tool call alone, with no final text); an ordinary text-only reply already completes
  normally and is unaffected, and a turn that ends in tool results still resolves with `''`. A turn
  that ends with neither text nor a tool result now rejects with a new, catchable `EmptyCompletionError`
  (`code: 'EMPTY_COMPLETION'`) instead of the internal invariant message; `resume()` of such an
  execution raises the same error.
- ada3841: Dispatch tool-call plugin hooks around each decoded attempt, including unknown-tool refusals,
  and emit the event emitter plugin's before-execution event. A pre-effect wait resumes the same
  logical call without repeating its before hooks; recovered results do not replay call hooks.

  Pair parallel tool analytics by the logical execution ID, including calls of the same tool.

- 5093a30: A `ConversationAgent` run now calls `beforeConversation`, with `beforeExecution`, and `onStreamingChunk` for
  each streamed piece of text, in order; the round waits for those chunk hooks before it goes on,
  whether the provider call returned, failed or was interrupted. `EventEmitterPlugin` therefore emits
  `CONVERSATION_START`.

  The run result's `toolCalls` now carry each executed call's id and `result: null` for one that
  failed, so `EventEmitterPlugin` emits `TOOL_ERROR` instead of `TOOL_SUCCESS` for a failed call, and
  `WebhookPlugin`'s `tool.executed` payload reports it as failed with its call id.

  `EXECUTION_START`, `EXECUTION_COMPLETE` and `EXECUTION_ERROR` are marked deprecated: no run emits
  them; the `AGENT_EXECUTION_*` events are the ones a run emits. `beforeToolCall`,
  `beforeToolExecution` and `afterToolCall` are still not called.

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

- 3ab2eca: - External presets accept every permission mode a session does, `auto` included; `auto` used to fail validation.
  - `createDagFramework({ ports: { costMeta } })` wires cost-metadata management; without it cost operations still report that they are unsupported.
  - `startCli()` runs the subagent worker when a subagent starts the embedder's entry script again, as the `__PRODUCT_CLI_NAME__` executable already did; an embedded CLI used to start a second CLI there.
  - The provider `executor` option docs no longer import a `RemoteExecutor` that does not exist, and `IRemoteExecutorConfig` is marked deprecated: nothing implements a remote executor.

## 3.0.0-beta.84

### Minor Changes

- 9f46375: A run can record its model calls and tool effects in a journal the host owns, and continue from it
  later. Pass `executionJournal` in the run options: each model request and response, and each tool
  call's intent, start and result, is written and awaited before the run moves on. If a write fails,
  the run stops with an `ExecutionJournalError`, even when it is also being cancelled; the model never
  sees it as a tool failure it could retry. A journaled run waits for a cancelled model call to
  finish, because its late reply can still carry usage or tool calls that must be recorded.

  With a journal that can also read its records back (`IRecoverableExecutionJournal`), a new `ConversationAgent`
  for the same conversation continues where the old one stopped, without new user input and without
  repeating calls whose results were saved:

  - `ConversationAgent.resumeToolCalls()` runs the latest saved batch of tool calls without calling the model.
  - `ConversationAgent.resume()` continues the whole execution, keeping its remaining round and repeated-input
    limits. It refuses a different provider or model. Turn-level lifecycle hooks do not run again, and
    structured output cannot be recovered. A deferred tool the execution had loaded that is no longer
    registered raises `ExecutionRecoveryError`.

  A tool can ask for an answer before it acts, through `continuation` on its execution context. The
  request is saved and the run ends with `ExecutionSuspendedError`, without a completion or failure.
  Tools already running beside it finish and save their real results; only calls not yet started wait.
  Answering it through `toolResponses` on a later `resume()` continues the same action; an unanswered
  request never lets the tool act. A tool call that may have started without a saved result raises
  `ExecutionRecoveryError` and must be reconciled by the host: it is never run again automatically.
  `isExecutionControlError` recognizes these errors. `callJournaledProvider`, with an
  `IModelJournalContext`, journals a model call made outside a run.

### Patch Changes

- 9c6a8db: Provider adapters now throw the specific typed failure a vendor response describes, instead of a
  generic `ProviderError` carrying only its status. A 401/403 (or a vendor-specific authentication type)
  becomes an `AuthenticationError`; a response naming an unavailable model — by code or, when the vendor
  gives neither (Anthropic's and Gemini's real bodies carry no distinguishing code), by its message —
  becomes a `ModelNotAvailableError`, whose `model` is now optional since a bare HTTP status does not
  always name one; a transport failure becomes a `NetworkError`, which now also carries the provider
  name. A 429's `retry-after` header (a delta or an HTTP-date) is read into `RateLimitError.retryAfter`
  when the vendor sends one.

  Vendor error text is scrubbed of anything that reads like a credential — an `Authorization`/`Bearer`
  value, an API key in a header, query string or JSON body, a bare `sk-`/`AIza…` token — before it is
  kept on any of these typed errors, so a misconfigured self-hosted gateway that echoes a request back
  can no longer leak one into a message or a "Details" disclosure. The new `scrubSecrets` export applies
  the same scrubbing to arbitrary text.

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

- be0e53c: A tool instance shared by several sessions sends each call's span to the session that made the call.

  - **Before:** each session set its event service on the shared instance, so the span went to whichever session had set it last.
  - **`agent-core`:** `IToolExecutionContext` gains an optional `instanceEventService`. `FunctionTool` emits its span there when a call carries one.
  - **`agent-session`:** the permission wrapper keeps its session's service and passes it with every call.

### Patch Changes

- 8bd5fac: Cached input tokens are no longer dropped (#3209 R3). The OpenAI and OpenAI-compatible adapters read
  `prompt_tokens_details.cached_tokens` (Chat Completions, including the final streamed usage chunk) and
  `input_tokens_details.cached_tokens` (Responses, OpenAI and Qwen) into `cacheReadTokens` on the message
  usage: the part of the prompt served from the provider's prompt cache, present only when reported.
  It reaches the committed assistant message, `readTokenUsageFromMessage()`, and the
  `provider_call_completed` execution event, so a consumer can apply the cache discount.

  New `sumMessagesUsage(messages)` sums the usage on assistant messages (with `cacheReadTokens` when any
  reported it), so one run's usage is `sumMessagesUsage(agent.getHistory().slice(before))` without
  converting through `messageToHistoryEntry` (#3209 S1). `sumHistoryUsage` returns the same triple as before.

  A forced-summary reply now keeps the usage its provider reported the same way a tool round's reply
  does: an endpoint that omits `total_tokens` no longer loses exactly the summary call's usage (#3209 N3). Counts
  the adapter could not attest as a consistent total are recorded with `usageProvenance: 'partial'`.

- 57280bf: Every published package now declares `"engines": { "node": ">=22.12.0" }`. Before, 27 of the 38
  packages declared no floor (`agent-core`, `agent-tools` and every provider among them),
  `agent-session` and `agent-file-authority` declared `>=20.19.0`, and the other nine declared
  `>=22.0.0`, so a consumer on Node 20 saw at most a warning from a transitive dependency.

  Why 22.12: `agent-cli` and `agent-ui-terminal` need Node 22 through `ink` 7, and the CommonJS entries
  of `agent-tools` and its dependents, `agent-transport`/`node` and its dependents, and
  `agent-ui-terminal` `require()` ESM-only dependencies (`p-limit`, `jose`, `chalk`), which Node 22
  supports unflagged only from 22.12. `engines` is advisory unless the consumer enables `engine-strict`.

  No code changes: `tsdown` now reads `node22.12.0` as its build target from the field.

- 5033dd9: When the round cap ends a run on a tool round and the follow-up summary call fails, `run()` and
  `runStream()` now reject with that call's own provider error (for example a `RateLimitError` with
  `recoverable: true`, or the provider's 400 error) instead of a generic
  `[STRICT-POLICY] Failed execution result missing error field` error. The failure is recorded in
  history like a failed round. An aborted summary call now resolves the run as interrupted, like an aborted round, instead of failing.
- 18c0d5c: Every published package now exports `./package.json`, so `require('<package>/package.json')` and
  `import('<package>/package.json', { with: { type: 'json' } })` work instead of failing with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`, and each tarball now ships the package's `CHANGELOG.md`.
- dbd888d: A `run()` or `runStream()` whose signal is already aborted when its turn comes now fails as an abort:
  `name === 'AbortError'`, so `isAbortFailure(err)` holds without the signal. The signal's own reason is
  thrown when it already is an `AbortError` (the default `controller.abort()`); any other reason,
  including an error that only wraps an abort, becomes the `cause` of an abort error whose message says
  `Run aborted before it started`, or `Run aborted while queued behind another run on this instance`
  only when the run actually waited behind another. It still never reaches the provider or the history.
  Previously it was a plain `Error` that always claimed the run had been queued.
- 1887e54: A run's answer now comes from its own turn. A turn run with `allowToolOnlyCompletion` that ends in
  tool calls resolves with `''` instead of throwing a `[STRICT-POLICY]` error, and a later turn that
  produces no text no longer resolves with the previous turn's answer. An aborted run resolves with the
  text it committed before the abort (the same text history keeps, marked `interrupted`) instead of
  `''`, and its result lists the tool calls the turn handled before the abort. `tokensUsed`, which plugins receive
  after each run, counts only that run's provider calls instead of the whole conversation's.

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

- ec5e477: Add a credential store port (`ICredentialStore` in `agent-core`) and keep the CLI's secrets behind it: the OS keychain through the optional `@napi-rs/keyring` binding (macOS Keychain, Windows Credential Manager, Linux Secret Service), else an owner-only file under `$PRODUCT_USER_STATE_DIR/credentials`. The backend is chosen at first use, recorded, and named by `/remote-control status`; a recorded keychain that stops working fails closed instead of degrading to the file.

  The remote-control host identity key moves into the store. The old `$PRODUCT_USER_STATE_DIR/remote-host-identity.json` may have been copied by backups or dotfile sync, so it is not carried over: on the first run after upgrading a new host key is generated, the old file is removed, and the operator is told once that trusted devices must pair again.

## 3.0.0-beta.80

### Major Changes

- 4eea54b: **`@robota-sdk/agent-core` removes `IMCPToolConfig` and `IToolFactory.createMCPTool()` with no compatibility facade.**

  Both were exported with no producer and no consumer. `IToolFactory` had no implementation anywhere in
  this repository — `grep -rn 'IToolFactory' packages/*/src apps/*/src` returned only the declaration
  and its export line — and nothing constructed an `IMCPToolConfig`. An MCP server definition is now
  owned by `@robota-sdk/agent-mcp` (MCP-001), which also absorbs the raw/validated/resolved
  forms, source provenance and shadow metadata, strict foreign `mcpServers` decoding, environment
  templates, whole-entry precedence, reversible disable overlays, redacted management projections and
  activation identity.

  `major` because an exported type and an interface member are gone. An external implementer of
  `IToolFactory` — there is none in this repository — stops compiling until it removes its
  `createMCPTool` member; a caller of the removed type must take the `agent-mcp` definition contract
  instead. No facade is retained deliberately: keeping a deprecated alias would re-create the state
  this change exists to end, two MCP contracts with one of them dead.

  `@robota-sdk/agent-mcp` is the same workspace package previously named `@robota-sdk/agent-tool-mcp`,
  renamed in place. It stays `private`, so the rename publishes nothing; MCP-002 owns its publication
  together with the official MCP TypeScript SDK client and the first product-reachable slice.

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

- 475e085: **BREAKING — CORE-028: the Node-only surface moves from the main barrel to `@robota-sdk/agent-core/node`.**

  `canonicalizePath`, `isPathInside`, `CommandExecutor` and `HttpExecutor` were exported from the main
  barrel. Each one needs `node:fs`, `node:path` or `node:child_process`, so the package's `browser`
  build had those three builtins in its static import graph — a package declaring a `browser` export
  condition while statically importing Node builtins. A bundler resolves that one of two ways: it
  errors, or it aliases the builtin to an empty object and the code fails later at a call site with no
  useful trace. Neither is a build you want to ship.

  The four now live at the `./node` subpath, which makes the dependency legible at the import site
  instead of hiding it inside a barrel. The main barrel's static graph imports zero Node builtins,
  which a test now holds at zero rather than at a list of known remainders.

  **Migration** — change the import path; no signature changed:

  ```ts
  // before
  import {
    canonicalizePath,
    isPathInside,
    CommandExecutor,
    HttpExecutor,
  } from '@robota-sdk/agent-core';

  // after
  import {
    canonicalizePath,
    isPathInside,
    CommandExecutor,
    HttpExecutor,
  } from '@robota-sdk/agent-core/node';
  ```

  `./node` carries `"browser": null`, declaring that the subpath has no browser implementation, so a
  resolver that honours a null target refuses it by name instead of quietly serving the Node build.

  That declaration is worth stating precisely, because it was measured rather than assumed. Bundling
  `import '@robota-sdk/agent-core/node'` under `['browser', 'import', 'default']` with the repo's own
  bundler does NOT stop at the null: through a workspace link it resolves the `source` entry and then
  fails on `node:fs`, `node:path` and `node:child_process`. The build still breaks, and the message
  still names the Node dependency, so the failure is visible either way — but by a different mechanism
  than the null, and only spec-compliant resolvers give the cleaner error. The claim here is the
  declaration, not a guarantee about every bundler.

### Minor Changes

- 1698be4: A child-process subagent can no longer send the parent's provider credential to a different
  endpoint.

  - **Before spawning a child**, the parent compares every environment variable that decides where
    the provider connects or which credential it sends. If the child's environment differs, the job
    is refused before the credential leaves the parent. The error names the variable, never its
    value. The variables compared are:
    - the proxy and TLS variables;
    - the variables the provider's SDK reads, such as `OPENAI_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and
      the Vertex settings;
    - the credential's own variable.
  - **The child** repeats the check before it builds its provider. It builds that provider from the
    parent's effective connection exactly: it no longer fills in a base URL, options or a default
    credential from its own registry, and a credential reference that resolves to nothing is refused.
  - **Where the effective connection comes from:** the parent applies its own definition defaults
    (base URL, options). `profileName` is sent only when it names the connection actually sent.
  - **New contracts:**
    - `IProviderDefinition.destinationEnvironment`, declared by every built-in provider.
    - `createProviderFromExactProfile`, `connectionEnvironmentNames`,
      `findConnectionEnvironmentDivergence`, `sealConnectionEnvironment`,
      `verifyConnectionEnvironment` and `TRANSPORT_ENVIRONMENT`.
    - The start payload's `connectionCheck`.
    - The child-process runner's `providerDefinitions` option, now required: a provider with no
      definition there is refused, because its connection cannot be checked.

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

- 9edae52: Remote MCP servers can authenticate with OAuth: `__PRODUCT_CLI_NAME__ mcp login <name>` signs in, and sessions
  send the stored token.

  - **Declaring it:** `"oauth": { "clientId"?, "callbackPort"?, "authServerMetadataUrl"?, "scopes"? }`
    on a remote server definition, decoded into `IMCPOAuthConfig`.
    - `authServerMetadataUrl` must be `https`. `scopes` wins over the server's metadata and a 401's
      `scope`.
    - A `clientId` needs a `callbackPort`: a pre-registered client's redirect URI is fixed.
    - `clientSecret`, unknown keys and `${}` templates are refused; `oauth` beside `headersHelper`,
      or on a stdio server, is refused.
    - `oauth` is no longer reported as unsupported authentication, and it is part of the definition
      fingerprint.
  - **Signing in** (`runMCPOAuthLogin`; `__PRODUCT_CLI_NAME__ mcp login <name> [--client-secret]`):
    - Discovery is done here, not by the SDK's `discoverOAuthServerInfo`: the protected-resource
      metadata `resource` must be the canonical server URL, the authorization server's `issuer` must
      be the server it was fetched for, the server, authorization, token and registration
      endpoints must be `https`, and the authorization server must advertise PKCE `S256`
      (`pkce-unsupported` otherwise). A 401's `resource_metadata` is never followed to another origin,
      and a server without resource metadata is not guessed at.
      `authServerMetadataUrl` skips resource discovery.
    - Dynamic client registration when there is no `clientId`; PKCE, a random `state` and the
      RFC 8707 resource indicator on the authorization request; the RFC 9207 `iss` checked on the
      redirect when sent, and required when the server promises it.
    - The loopback callback listens on `127.0.0.1`, checks `Host`, answers only `GET /callback` with
      the sign-in's `state` (compared in constant time), once, within 5 minutes, and serves a static
      page that never shows `error_description`.
    - The browser opens by argv (`open`, `xdg-open`, `rundll32 url.dll,FileProtocolHandler`) and only
      for an `https` URL. `--client-secret` asks for the secret without echo (or reads stdin's first
      line) and only for a pre-registered client.
  - **Network:** every OAuth request goes through the egress policy and is capped at 256 KiB.
    `agent-core` adds `postWithEgressPolicy`, which refuses a redirect (`redirect_refused`) instead
    of following it; registration, token and refresh requests use it.
  - **Storage:** `IMCPOAuthCredentialStore` (`get`/`set`/`delete`), keyed by the server's security
    identity and canonical URL together. `createFileOAuthCredentialStore` keeps 0600 files in a 0700
    `$PRODUCT_USER_STATE_DIR/mcp-credentials/`. The issuer, token endpoint and client (with its secret, if any, and
    the client authentication method dynamic registration returned) are stored with the tokens. A
    sign-in stores its credential under the refresh lock, so a refresh in flight cannot overwrite it.
  - **Sessions** (`createOAuthAuthenticator`, wired for every `oauth` definition):
    - Sends the stored token as `Authorization: Bearer`, refreshing it first when expired — including
      a token cached earlier in the session — and only at the stored token endpoint.
    - One refresh at a time per credential: in a process through `MCPSingleFlightCache`, across
      processes under `createFileOAuthRefreshLock`, re-reading the store once the lock is held. A
      stale lock is taken over, and a lock released, only after it is renamed aside and proven to be
      the one judged — never another process's fresh lock.
    - A 401 rediscovers, then refreshes once and retries; an authorization server that changed clears
      the tokens — compared, under the lock, with what is stored then, so a newer sign-in is kept. `invalid_grant`, or nothing stored, asks the user to run `__PRODUCT_CLI_NAME__ mcp login <name>`. A 403
      `insufficient_scope` fails and names the scope.
    - An `oauth` definition is never connected without the authenticator (`oauth-unavailable`).
  - Failures are `MCPOAuthError` with a fixed reason; no code, verifier, token, secret or
    authorization-server text reaches an error, a notice or a log.

- 4078a72: Model fallback chain. `--fallback-model a,b` (or the `fallbackModel` settings array; the flag wins) names up to three models a turn moves to when its model is overloaded, unavailable or failing on the server. An entry is a provider profile, `profile:model`, a bare model on the primary's provider, or `default`. The move happens only before any output has streamed, lasts for the current turn, and is shown as a system note; entries that cannot be built are passed over and entries outside the organization's `allowedProviders` are dropped with a notice. `FallbackProvider` in agent-framework implements it over the session's provider; `IChatOptions` gains `executionId`, `onModelFallback` and `preserveContextWindow`, `IAIProvider` gains optional `resolveModelRoute`, and the execution loop emits a `provider_fallback` event and attributes requests, call observations, committed replies, the response cache and usage to the model that answered. A turn that ran on more than one model records per-model `modelShares` on its usage observation, which personal usage reports split by model and provider. A `/provider` switch keeps the chain, read again for the new primary.
- 4c73a0b: Provider failures keep the vendor's HTTP status and error type. `ProviderError` gains `status` and `type`, adapters throw `ProviderError` (or `RateLimitError` for a rate limit) instead of a bare `Error`, an Anthropic mid-stream `overloaded_error` event surfaces as a `ProviderError` with that type, and media errors carry `status`. New `classifyProviderFailure` says whether a failure is worth retrying on another model, and `toProviderError` is the shared adapter mapping.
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

- fec722f: Carry a trusted canonical absolute execution root from DAG product composition through worker task
  input and node lifecycle context. Filesystem-capable DAG nodes now use that injected authority instead
  of ambient `process.cwd()`, and authored `cwd` values may only narrow it.

  BREAKING: `ITaskExecutionInput`, `INodeExecutionContext`, worker composition dependencies,
  `LocalDagRuntimeProvider`, and the CLI-local runner now require an execution root at their non-convenience
  boundaries. `createDagFramework()` preserves no-argument construction by validating and capturing its
  current directory at the factory boundary. The filesystem-backed skill node is explicitly Node-only and
  no longer advertises a browser export condition.

- 2d3b2c0: Make shell resolution executable-aware across managed and scheduled background command runners. The core
  resolver now accepts one request with explicit-executable precedence, returns matching argument families
  for sh/bash, PowerShell/pwsh, and cmd, and fails closed with `UnsupportedShellError` for unknown explicit
  executables. Executor exposes one shared request adapter and both concrete runners consume its pair.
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

- 9fbab1b: Provider DIP Stage B (ARCH-PROVIDER-003), part 1: collapse infrastructure. Adds the
  provider-registry-driven `@robota-sdk/dag-node-llm-text` node that supersedes the
  per-vendor LLM nodes + router, relocates the provider config resolver into
  `agent-core`, adds SSOT cost/allowedModels fields, inverts the `llm-text` validator
  tombstone, and wires `createDagFramework({ providers })`. Additive — the per-vendor
  nodes still exist; consumer migration + their removal follow in part 2.
- b6d14ce: Make the universal JSON-schema subset able to express an object, so a nested `z.object()` keeps its
  properties and required fields instead of reaching the model as `{ "type": "object" }`. Tools and
  structured-output schemas with one level of nesting are now advertised in full and enforced on the
  tool-input path; `z.union` / `z.discriminatedUnion` / `z.literal` are supported and map to `anyOf`
  and single-value enums; `.nullable()` keeps its null branch; and Zod's `strip`, `strict` and
  `passthrough` modes stop collapsing into two `additionalProperties` emissions. Fixes the shipped
  `Computer` and `AskUserQuestion` built-ins, whose action and question fields were being dropped
  entirely.

  `agent-core` is **minor**, not patch: `IObjectParameterSchema` is a new export, and
  `IParameterSchema.type` became optional (a union node carries `anyOf` instead of a type), which is a
  consumer-visible type change — two call sites in this repo needed editing to keep compiling.
  `additionalProperties` also widened to `boolean | IParameterSchema`, and `required` and `anyOf` are
  new members. The provider packages are **patch**: each adapts to the widened subset without changing
  its own public surface.

### Patch Changes

- 7b6234c: A tool call whose arguments fail to decode to a JSON object (invalid JSON, or a `null`/scalar/array
  root — including a stream truncated mid-argument) no longer breaks the rest of its batch or the round
  after it. Every other call in the same batch still executes and gets its real result; the malformed
  call gets a clear per-call error instead, naming the tool and call id, and the run continues rather
  than rejecting. The Anthropic and Gemini providers no longer throw when building the next request
  from a conversation that still carries that call's original malformed arguments.
- a009f5b: Provider DIP Stage E (ARCH-PROVIDER-006): repo-hygiene + policy cleanup. Codified the
  Family Decomposition Rule in project-structure.md (split driver = consumer/third-party
  opt-in installability / extension-point registration, not dep-weight). Removed dangling
  tracked references to deleted packages (tsconfig project refs, eslint glob, changeset
  config `fixed` + pending changeset files), pruned 37 dead `.changeset/pre.json` entries,
  and removed 24 untracked husk directories. Closes ARL-15 — the provider dependency-
  inversion arc (Stages A–E) is complete.
- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- e477440: CORE-033: the abnormal paths now emit the required replay events, and history stays append-only

  `provider_request`, `assistant_message_committed` and `history_mutation` are REQUIRED families, and
  `agent-session` builds its session log from them: replaying every announced append, in order, is
  supposed to reconstruct the conversation. Three engine sites appended without announcing, so the
  reconstruction diverged at exactly the moments a reader goes to the log — the round cap, the
  hard-capacity block, and a provider failure. On a capped run the summary the user actually read was
  absent from every replay, and the provider call that produced it was invisible.

  - The forced-summary call emits `provider_request` (`forcedSummary: true`, carrying the assembled
    messages), then `assistant_message_committed` and `history_mutation` for the summary it commits.
  - The hard-capacity block announces its diagnostic — the only message explaining why the turn stopped.
  - A provider failure announces the `Request failed: …` record it appends.

  The forced-summary call also **rewrote** history: it appended a synthetic round-limit instruction,
  sent it, then removed it with `clear()` + re-add — a non-append mutation this vocabulary has no way
  to describe. The instruction is a per-call prompt artifact, so it no longer enters the conversation
  store at all; it exists only in the outgoing array, the same shape the structured-output transport
  uses for a schema instruction. Nothing is added, so nothing has to be removed, and `mutation` still
  needs no removal member.

  The item also reported that the streaming path emitted no families at all. CORE-042 had already
  fixed that by removing the second engine — `runStream` runs the same `execute()` — and this change
  adds the test that says so rather than leaving it assumed.

- 9dcb5da: CORE-035: the identical-tool-input loop guard throws a named error, and the SPEC now matches it

  The SPEC documented an `AbortError` thrown at the Nth identical call. The code threw a bare `Error`
  at the N+1th. The type difference was behavioral, not cosmetic: `isAbortFailure` resolves an
  `AbortError` as `success: true, interrupted: true`, so a run that detected a pathological loop and
  produced no answer would have been reported as a SUCCESS.

  Resolved toward the code's semantics and the SPEC's intent, which are not the same thing:

  - **Failure, not abort.** A guard trip is the agent giving up, not the user cancelling. `AbortError`
    means the caller asked the turn to stop, and here nobody did.
  - **Named, not bare.** `SameToolInputLoopError` (`code: 'SAME_TOOL_INPUT_LOOP'`, `category: 'system'`,
    `recoverable: true`) carries `toolName`, `callCount` and `maxSameToolInputs`. Naming a type is what
    the SPEC was reaching for: a caller must be able to tell "the agent looped" from "the network died",
    and CORE-027 carries those fields out intact.
  - **`maxSameToolInputs` is a MAXIMUM.** The Nth identical call is allowed; the N+1th trips. The SPEC's
    "N or more times" contradicted its own option name.

  `ErrorUtils` moves to `utils/error-utils.ts`, split from the class taxonomy it operates on — two
  responsibilities in one file, and keeping them together made the taxonomy file impossible to extend.
  Both remain exported from the package entry.

- a95ca85: Apply `config.systemMessage` on the streaming path. `runStream()` built its provider request straight
  from the conversation store and never entered the session initialization that attaches the system
  prompt, so an agent obeyed its persona through `run()` and ignored it through `runStream()` — silently,
  on the default interactive surface. An agent used through both entry points only acquired its prompt
  from the first non-streaming turn onward.

  The streaming path now enters the same `initializeConversationStore` the round path enters, so the
  prompt, the inject-once rule and the conversation restore are owned in one place. Contained under
  CORE-042, which is the duplication itself.

- 0382a51: CORE-041: `z.nativeEnum()` and `z.date()` convert; the rest of the boundary is published, not discovered

  `zodToJsonSchema` threw `Unsupported Zod type: …` on five constructs, so a schema Zod accepts could
  not be turned into a tool or a structured-output spec. Re-running the decision the item reserved,
  those five are two different problems:

  - **`ZodNativeEnum` and `ZodDate` are exactly expressible** and were missing for no reason.
    A native enum becomes an `enum` of its VALUES — for a numeric TypeScript enum the compiler's
    reverse mapping is filtered out, so a field accepting `0` is no longer advertised as accepting
    `"Low"`. A date becomes `{ type: 'string', format: 'date-time' }`, which is not a lossy stand-in:
    JSON has no date type, so a string is what the provider receives either way.
  - **`ZodTuple`, `ZodIntersection` and `ZodLazy` are not expressible**, and still throw. A tuple needs
    positional `items` (the subset models `items` as one schema), an intersection needs `allOf`,
    recursion needs `$ref` — none of which the field-enumerated provider mappers would forward.
    Adopting `zod-to-json-schema` does not dissolve this, as CORE-039 had conceded it might: the
    library emits exactly those constructs. The difficulty was never parsing Zod; the target language
    cannot say these things.

  Mapping them lossily was rejected — a tuple flattened to `array of anyOf[...]` would tell the model
  that any order and any length are acceptable, a contract the author did not write.

  The error now names the construct, says why the subset cannot carry it, and names a Zod expression to
  write instead. `Unsupported Zod type: ZodTuple` told a consumer the name of their own construct and
  nothing they could act on.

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

- 39554a1: CORE-047: the model-configuration API is reachable before the first turn

  `getModel()`, `setModel()` and `swapDefaultProvider()` refused on a freshly constructed agent with
  `Agent must be fully initialized before ...`. So you had to ask the model a question before you could
  ask which model you were using.

  The state they guarded — the provider registry and the current `(provider, model)` pair — turned out
  to be synchronous and derived entirely from config the constructor had already validated. It merely
  lived inside the async initializer, next to work that genuinely is async (modules, plugins, the
  execution service). Both steps now run in the constructor, so an agent knows which model it is
  configured for from the moment it exists, and the readiness guard on those three methods protected
  nothing and is gone.

  A destroyed agent still refuses — and now says so accurately (`AIProviders was disposed`) instead of
  misreporting teardown as missing initialization.

  `__PRODUCT_DISPLAY_NAME__.ensureReady()` is unchanged and remains the way to complete the asynchronous half without
  running a turn. It is no longer a precondition for reading or changing the model.

- d28430a: CORE-048: `resolveStructuredOutputCapability` is exported

  `TStructuredOutputMechanism` and `TStructuredOutputProvenance` were already public while the function
  that produces them was not — a caller could name the answer but not obtain it. Exporting it also lets
  a consumer ask, before spending a call, what will happen to their schema against a given
  `(provider, model)` pair.

  No behaviour changed. This falls out of CORE-048, which asked whether a forced tool call should join
  the mechanism vocabulary and answered no: the transport would need a provider that both lacks a
  schema parameter and has enforceable strict tool arguments, and across this workspace that
  intersection is empty.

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

- d6b9404: Remove polynomial-ReDoS backtracking (SEC-003, CodeQL `js/polynomial-redos`) from three parsers whose input is not repo-controlled.

  `parseStructuredResponseText` (agent-core) parses raw model output; its fenced-code-block regex used `\s*\n`, and because `\s` also matches a newline the two overlapped, so an unterminated fence containing many blank lines was rejected in O(n^2) — 12.7s for a 400 KB string, now ~1ms. The whitespace run is now restricted to horizontal whitespace, which makes the newline split point unique.

  `/schedule cron` and `/monitor` (agent-command) are declared `modelInvocable: true`, so their argument string is composed by the model. Both matched the trailing instruction with `\s+(.+)$`; since `.` also matches a space the split point was ambiguous and a non-matching argument cost O(n^2) — ~15s for a 200 KB argument, now <1ms. The instruction is now required to start with a non-space character, which pins the split point without changing which inputs are accepted.

  No behaviour change: the set of accepted inputs and the parsed values are identical in every case.

- 9814afc: Type-SSOT convergence (TYPE-003; re-audit CONTRACT-002/003/011/012 + RUNTIME-47 + STRUCT-04). Behavior is unchanged — this is a type-level refactor. `ITokenUsage` (agent-core) is confirmed as the usage-triple SSOT: `ISessionUsageTotals` and `IBackgroundTaskUsage` become aliases, and every inline `{ promptTokens; completionTokens; totalTokens }` copy (service/orchestration/executor/remote-client shapes) now references the SSOT (structurally identical → patch). The subagent-job contracts derive from the background-task SSOT — `TSubagentJobStatus = Exclude<TBackgroundTaskStatus, 'paused'>`, mode alias, and a `Pick`-projection `ISubagentJobState` — with a compile-enforced parity test so a drifting hand copy can no longer exist. `@robota-sdk/agent-session` is minor because the public `ISessionRecord` type is now the typed `IInteractiveSessionRecord` alias (previously a relaxed `unknown[]` mirror): runtime behavior of `SessionStore` is identical, but downstream code that assigned loose payloads to the record's fields may need explicit casts at its own trust boundary (the framework store facade's `as unknown as` cast bridge is deleted). agent-session's duplicate `@robota-sdk/agent-core` deps/devDeps declaration is also removed (STRUCT-04).

## 3.0.0-beta.79

## 3.0.0-beta.78

### Patch Changes

- 6f308d1: fix(streaming): expose token usage on the streaming execution path (BEHAVIOR-005)

  Token usage was silently dropped on streaming turns, so `readTokenUsageFromMessage` and __PRODUCT_DISPLAY_NAME__'s usage analytics returned empty/0 for every `run()`/`runStream()` (which always stream). OpenAI-compatible streaming requests now send `stream_options: { include_usage: true }`, the stream assembler and the `runStream` commit path attach the same top-level `usage` shape the non-streaming path already emits, and both `run()` and `runStream()` now expose usage. New opt-out `IOpenAIProviderOptions.includeStreamUsage` (default `true`) for OpenAI-compatible servers that reject `stream_options`.

## 3.0.0-beta.77

### Patch Changes

- Coordinated beta.77 release. Runtime hardening across the session/execution/subagent stack
  (CORE-019..024: compaction-failure contract, strict execution error propagation, plugin/timer
  disposal, process-tree kill via the new `@robota-sdk/agent-process`, scheduler & IPC integrity),
  TUI shutdown/channel hygiene (CLI-075: listener unwiring, permission-queue drain, timeout-bounded
  graceful shutdown, second-signal force-quit), and agent-cli decoupled from the unpublished
  DAG/workflow chain so the published CLI installs cleanly (CLI-077). First publish of
  `@robota-sdk/agent-process`.

## 3.0.0-beta.76

### Patch Changes

- DQ-AUDIT-002 — consolidate duplicated domain data onto single owners: one model-pricing SSOT in agent-core (`MODEL_PRICES`/`lookupModelPrice`/`calculateModelCost`/`estimateBlendedCostPer1000`) consumed by agent-command and agent-plugin (drops two embedded/stale price tables); the `len/4` token estimator replaced by core `CONTEXT_ESTIMATE_CHARS_PER_TOKEN`; TUI `TContextState` derived from core `IContextWindowState`; dead pass-through re-exports removed from agent-session.
- DQ-AUDIT-006 — error/observability hygiene: replace raw `throw new Error()` on core-service and provider hot paths with typed `AgentRuntimeError` subclasses (`ConfigurationError`/`ValidationError`) so error-handling can branch on category/recoverable; surface fire-and-forget hook failures via `logger.warn` instead of silent `.catch(() => {})`; wire the error-handling plugin's `totalRetries`/`successfulRecoveries` stats to real counters.
- DQ-AUDIT-007 — remove the silent `model || 'gpt-4o-mini'` default in the OpenAI streaming handler (a missing model now throws `ConfigurationError` instead of substituting a vendor default); document `IAIProvider`'s universal (`chat`) vs raw (`generateResponse`) dual surface as intentional in the agent-core SPEC.
- 576af62: Fix `ConfigurationError: Agent must be fully initialized before changing model configuration` when running `/preset` (or any live model re-apply) on a fresh interactive session before the first message. The __PRODUCT_DISPLAY_NAME__ agent initialized lazily on the first `run()`, but `setModel` requires full initialization. `Session.applyModelOptions` now awaits the new idempotent `__PRODUCT_DISPLAY_NAME__.ensureReady()` before `setModel`, and the preset live-switch path (`applyPresetToSession` → `executePresetCommand`) is async end-to-end. Adds a real cold-session regression test (no mocked __PRODUCT_DISPLAY_NAME__).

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

## 3.0.0-beta.74

## 3.0.0-beta.73

## 3.0.0-beta.72

## 3.0.0-beta.71

### Patch Changes

- fix(context): unify token estimation to single SSOT — status bar and /context list now use the same serialized JSON estimate

## 3.0.0-beta.70

## 3.0.0-beta.69

## 3.0.0-beta.68

## 3.0.0-beta.67

## 3.0.0-beta.66

## 3.0.0-beta.65

## 3.0.0-beta.64

## 3.0.0-beta.63

## 3.0.0-beta.62

### Patch Changes

- Add CLI second-screen browser monitor (PLG-002)
  - New `@robota-sdk/agent-web` package: WebSocket client, `useWsSession` hook, `SessionMonitor` component with Markdown rendering
  - `--web` flag on `agent-cli`: starts WebSocket sidecar server and auto-opens browser monitor
  - `--no-open` flag and `PRODUCT_NO_OPEN` env var to suppress browser launch
  - `user_message` event added to `IInteractiveSessionEvents` so user prompts stream to browser in real-time
  - `TServerMessage` protocol extended with `user_message` type

## 3.0.0-beta.61

### Patch Changes

- 1c0d44c: Align context usage estimation across session display, auto-compaction, and core hard-capacity guards so mid-window sessions do not block prematurely.
- 36eb7a9: Add provider-owned native replay payload hooks, replay validation coverage, and a session log validation command.
- d97bdf2: Add provider-owned model catalog metadata, route `/model` suggestions through the active provider, and make `cli:dev` resolve the CLI workspace dependency closure through source export conditions.

## 3.0.0-beta.60

### Minor Changes

- 7439391: Add provider-neutral native web search/fetch capability contracts, explicit unsupported handling for OpenAI-compatible/LM Studio profiles, and local WebFetch/WebSearch permission/documentation alignment.

## 3.0.0-beta.59

## 3.0.0-beta.58

### Patch Changes

- Refresh package docs and __PRODUCT_DISPLAY_NAME__.io content for the beta 57 feature set.

## 3.0.0-beta.57

### Minor Changes

- f61e2cb: Add Qwen provider-owned Responses API support for built-in web search/fetch tools and pass provider-owned profile options through generic CLI/runtime configuration.

### Patch Changes

- 16c3b6f: Persist and render provider-neutral per-turn usage summaries with pre-send context updates in CLI sessions.

## 3.0.0-beta.56

### Patch Changes

- Prepare a coordinated beta release for batch npm publishing.

## 3.0.0-beta.55

### Patch Changes

- 38a72bf: fix: resolve ESLint tsconfig parsing errors and improve pnpm CI reliability
  - Add tsconfig.eslint.json to all packages for per-package ESLint runs
  - Migrate typecheck from pnpm -r exec tsc to per-package typecheck scripts
  - Add --if-present to all recursive pnpm run scripts
  - Fix React type imports, dynamic imports in tests, Express.Multer types

## 3.0.0-beta.54

### Patch Changes

- fix: resolve all typecheck errors across packages

## 3.0.0-beta.53

### Patch Changes

- refactor: monolith decomposition — all agent-\* files under 300 lines
- fix: PR #69 code review — session resume tool messages, type SSOT, fork isolation, settings crash, Notification removal, chat validation

## 3.0.0-beta.52

## 3.0.0-beta.51

## 3.0.0-beta.50

## 3.0.0-beta.49

## 3.0.0-beta.48

## 3.0.0-beta.47

## 3.0.0-beta.46

## 3.0.0-beta.45

## 3.0.0-beta.44

### Patch Changes

- feat: IHistoryEntry universal history architecture + test quality cleanup
  - IHistoryEntry as universal history type across all 4 packages (core → sessions → sdk → cli)
  - Tool summary stored as event entry in history (category: 'event', type: 'tool-summary')
  - TuiStateManager pure TypeScript class for CLI rendering state
  - MessageList renders IHistoryEntry[] with Tool:/System:/You:/__PRODUCT_DISPLAY_NAME__: labels
  - Display order fixed: Tool → __PRODUCT_DISPLAY_NAME__ (both streaming and abort)
  - Remove 25 tautological, duplicate, and hardcoded tests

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

## 2.0.6

### Patch Changes

- Add browser compatibility by removing Node.js dependencies
  - Replace NodeJS.Timeout with cross-platform TimerId type
  - Remove process.env dependency from logger configuration
  - Replace Node.js crypto module with jsSHA library for webhook signatures
  - Update OpenAI stream handlers to work in browser environments
  - Maintain 100% backward compatibility with existing Node.js applications

  This update enables __PRODUCT_DISPLAY_NAME__ SDK to run seamlessly in both Node.js and browser environments without breaking changes.

## 2.0.5

### Patch Changes

- ## 🎯 TypeScript Declaration File Optimization

## 2.0.4

### Patch Changes

- 9f17ac6: Restore README.md files and prevent deletion during build process

## 2.0.3

## 2.0.2

### Patch Changes

- Fix npm package documentation by ensuring README.md files are included

## 2.0.1

### Patch Changes

- Remove unused dependencies from agents and sessions packages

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
