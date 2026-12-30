# @robota-sdk/agent-roundtable-robota

## 3.5.3
### Patch Changes

- Use the shared participant renderer and delta queue. Recovery records use the same durable append behavior as session journals.
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-core@3.9.0
  - @robota-sdk/agent-roundtable@3.5.0
  - @robota-sdk/agent-session@3.9.0

## 3.5.2
### Patch Changes

- Updated dependencies [de81413]
  - @robota-sdk/agent-core@3.8.0
  - @robota-sdk/agent-session@3.8.1

## 3.5.1
### Patch Changes

- Updated dependencies [2fe675c]
  - @robota-sdk/agent-session@3.8.0

## 3.5.0
### Minor Changes

- 496b355: An SDK package installs the other `@robota-sdk` packages it needs at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.
  
  None of them is left to install as a peer: `agent-interface`, `agent-mcp` and `agent-tools` bring `agent-core`, `agent-roundtable-robota` brings `agent-core` and `agent-session`, and `agent-transport` brings `agent-keyring` and `agent-remote-pairing`.
  
  An application that names several SDK packages itself takes versions that agree on every SDK package they share, as the latest versions of all of them do, and saves them exactly. When the versions are mixed, a second copy of a package is installed, which `npm ls` shows.

### Patch Changes

- Updated dependencies [2b4fc6c]
- Updated dependencies [b8621df]
- Updated dependencies [a2bbe73]
- Updated dependencies [a9002fa]
- Updated dependencies [e68a562]
- Updated dependencies [71498bc]
- Updated dependencies [cee8b0a]
- Updated dependencies [1d1cc45]
- Updated dependencies [f66e8de]
- Updated dependencies [391d531]
- Updated dependencies [496b355]
- Updated dependencies [1f88133]
- Updated dependencies [2fa3f94]
  - @robota-sdk/agent-core@3.7.0
  - @robota-sdk/agent-session@3.7.0

## 3.4.0
### Minor Changes

- 904c8bb: The neutral layers name no model and invent no provider. `ISessionOptions.model` is required (and so is `SessionHostOptions.model` of `agent-roundtable-robota`, which is derived from it): a `Session` built without one throws instead of sending a Claude model name to whichever provider it holds. The settings loader resolves no provider when no profile is current and no model when the profile names none (`IResolvedConfig.provider` and its `model` are optional), and `createSession`, `createQuery` and the runtimes built on them fail by name when neither the `model` option nor the settings name one. `createProgrammaticAgent` and `createInteractiveRuntime` gain a `model` option, and the scripted test harness names its own scripted model.
  
  Short model names in an agent definition are injected, not built in. `createSubagentSession` loses its Anthropic `sonnet`/`haiku`/`opus` table and resolves a definition's model through the new `modelAliases` option, a map keyed by provider name (`TModelAliases`) threaded through session assembly, the agent tool's dependencies and `ISubagentWorkerComposition` of `agent-subagent-runner`. A name the map defines only for other providers is refused by name, and with no map a name is sent as written. `IInProcessSubagentRunnerDeps` gains a required `model`: the model the parent session runs on, which child-process subagents are started with.
- 883d1bd: A settled call's usage is read from the journal's own records: its tokens from the model response and its charge from the call's `model-charge` record, so a recovered attempt reports the same amounts. `settledCallPricing` stores that charge as the call's cost. A response journaled without its charge record settles with no charge, so a cost budget keeps that call's bound counted.

### Patch Changes

- 763c1d1: A host can refuse the boundary a journal record announces by rejecting its model-request or tool-effect-start write with the new `ExecutionRefusedError`; the run ends with that error instead of a persistence failure. Roundtable budget, model-call-limit and unbounded-call rejections now reach the run as refusals that carry their code.
- d8175db: Report the prompt-cache write tokens a model response carries to the usage ledger, beside the cache reads it already received.
- f56a304: Metering reads the usage a journaled response committed, so every count the call stated, cache write tokens included, reaches the ledger, and a response that committed none is reported as unknown.
- b116aa0: Every layer asks the provider's capability statement instead of probing its kind. The SDK packages no longer raise `ManagedRunUnavailableError` or `ManagedHelperProviderError`; they remain exported only for packages still built against published pins. A refusal is the `ExecutionCapabilityError` that names the capability and the use (`modelRequests` for a helper, subagent, fallback model, title, model-backed hook or pre-built session; `compaction`; `reconfiguration`; `requestOptions`). The managed option rules (`assertManagedOptions`, `TManagedOptionRule`, `TManagedOptionTable`) are exported so a host holds its own table. The Session keeps a table over its per-turn run options and refuses by the option's own name (`ephemeralSystemContext`, `peerTurn`, `toolChoice`, `traceContext`) before the core is reached. A provider without compaction gets a tracker with the trigger off, and a numeric auto-compact threshold for it is refused. A provider or model change the provider's reconfiguration does not allow is refused with the reason and the conversation continues, where it used to end the live continuation without a word; `applyModelOptions` refuses effort, temperature and output limits by `requestOptions`. The interactive session closes a provider the Session refused. `getExecutionCapabilities()` joins the command session identity port and `switchProvider(profileName)` joins the command host's session access (`InteractiveSession.switchProvider` is public). `/model` to another profile and `/provider switch|edit` now perform the swap themselves instead of returning a `provider-hot-swap` host action, and write the previous settings back when the Session refuses, so a refused change persists nothing. The roundtable adapter refuses a provider without `requestOptions` as an unmetered caller.
- d0da9a8: A Session holds its own journal. A managed provider is built with `executionJournal` (the conversation's journal and the proof this process may write it) and a Session without one is refused with the reason; `Session.run` then routes a managed turn itself, refuses behind unfinished executions, seals each execution when the turn settles and offers `refreshUnresolvedExecutions` and `abandonUnresolvedExecutions`. Emptying the conversation retires the saved native position and restoring keeps it, `Session.getExecutionProvider` is the one provider accessor and `runRecoverable` refuses a managed provider.
  
  Removed from `@robota-sdk/agent-session`: `runJournaledTurn`, `abandonUnresolvedExecutions` and `revokeSessionManagedRestart` as functions, `IJournaledSessionRunOptions`, `retireRestartPosition`, `sealRestartPosition`, the `helperProvider` and `permissionClassifierFromHelper` session options, `Session.getProvider`, `Session.getHelperProvider`, `Session.holdUnresolvedExecutions` and `Session.releaseUnresolvedExecutions`, and the `managedRestartHost` and `sealManagedCheckpoint` run options. The framework keeps the helper provider, builds the classifier and the title route from it, and hands the Session its journal.
- Updated dependencies [a0779ff]
- Updated dependencies [883d1bd]
  - @robota-sdk/agent-roundtable@3.4.0

## 3.3.0
### Minor Changes

- 1ce4329: A durable file recovery journal in the new `./node` subpath: `createFileRecoveryJournals(root)` returns the `recovery` option for `sessionParticipant`, one append-only owner-only file per conversation and participant under a `recovery-journal` directory it creates inside `root` (the root itself is never changed, so a shared directory is safe to pass), flushed before an append is acknowledged and refusing (never repairing) a torn tail, a gap, an unreadable line or an entry missing the fields its kind is read by. It needs only Node built-ins and agent-core, so it costs no native dependency.
- 5aa99c6: A durable conversation reconciles a stop inside a living process (a run time limit, a caller's signal, `dispose()`, a spent allowance) the way it reconciles a process death. A member that had entered its runtime stays `running` under its own attempt id, its session is discarded, and the next `run()` reconciles it from the participant's journal, so an effect that completed before the stop is not run again; a member that never entered its runtime is dispatched again as before. An interrupted selection in a durable conversation answers its reserved calls as unknown (kept counted until the host reconciles them) and is asked again. A conversation that is not durable behaves as before: a completed effect can run again after a cancel or a timeout.
  
  `sessionParticipant` with a recovery journal seals each attempt's journal: its Session writes nothing from the moment the run is stopped, and once the turn settles or the session is released the attempt refuses appends and effect-call claims with the new `attempt-sealed` participant error, while reads stay open for reconciliation. A turn the Session finished before a stop was observed is journaled and returned instead of being discarded.
- b00bd8f: A roundtable conversation configured with a token or cost `budget` now refuses `sessionParticipant`, `runtimeParticipant` and `runtimeSelector` at construction and at load with `invalid-config`, because these adapters report usage but cannot declare a call's bound before it is dispatched. Conversations without a budget are unaffected.
- 4c10293: The default `renderSharedIncrement` now renders a turn's context summary, quoted line by line like message content, so text a context policy summarized reaches the model's input and a header forged inside it stays data.
- a14d69f: `sessionParticipant`, `runtimeParticipant`, `runtimeSelector` and `meterJournal` accept an `enforcement` declaration (`providerAttempts`, `requestOverheadTokens`, `freeTools`). With it a participant declares `'enforced'` model calls and a budgeted conversation admits it: every call is admitted with a bound taken from the request about to be sent, and a call whose bound cannot be established (no positive output cap, a non-text part, hosted web tools, automatic compaction, an undeclared tool) is refused with `RuntimeParticipantError('unbounded-call')` before it is sent. Without it a participant stays `'metered'`.
- 9fb1001: An `enforcement` declaration accepts `paidTools`, a record from tool name to the most tokens one effect may consume (`0` for a tool that only spends money). A paid tool effect is admitted against the conversation budget before it starts, with the journal's action id as its call id, and a rejection (the budget, or a cost budget with no price for it) keeps the effect from running; a denied approval charges nothing. At the tool result a money-only effect settles as `reported` with zero tokens and a model-backed one as `unknown` and not final, so its bound stays counted until the host reconciles it. A tool declared both free and paid, or a bound that is not a non-negative safe integer, is refused with `invalid-config`.
- cf39fc7: A `sessionParticipant` given a `recovery` journal declares `recovery: 'reconcilable'` and recovers a turn a process stopped midway instead of rerunning it. It keeps its journal per conversation and participant, writes the attempt's binding (session, execution, cwd) before the first record of an execution passes through, and answers the roundtable's reconciliation from it: a turn that never began is refunded and started again, a request that got no response is asked again under a new call id, a journaled response completes with no provider call, a turn whose end was journaled is answered from it, and a tool effect that started without a result parks a `reconciliation` request that the host settles with `{ result }` or `{ error }` and that is never run again. Every call the attempt had admitted is settled with the journal's report, refunded when proven never dispatched, or kept counted. A paid tool effect now takes a fresh call id for each admission, recorded in the journal before it is admitted, instead of one derived from the action id, so a resumed attempt can admit it again after recovery refunded the first admission. A recovery journal that is not durable, automatic compaction, and hooks are refused before the lease and the Session open.
- d840641: A runtime that reaches a provider outside the turn journal is now refused before its first call with `RuntimeParticipantError('unmetered-caller')`: a `Session` permission classifier, a provider that can move a request to another model, a managed-run provider, and a model-backed hook executor. Previously these made provider calls no admission or limit ever saw.

### Patch Changes

- 0ac4866: A durable (`recovery`) `sessionParticipant` now refuses a host-supplied `ask`, `permissionHandler` or `promptForApproval` with `recovery-unsupported` before any lease: such a wait happens outside the conversation and is lost when the process restarts. Approvals reach a durable participant as conversation wait requests.
- Updated dependencies [b00bd8f]
- Updated dependencies [4c10293]
- Updated dependencies [e221ebc]
- Updated dependencies [1b2c8b6]
- Updated dependencies [0252ad0]
- Updated dependencies [8aa2e4b]
- Updated dependencies [5aa99c6]
- Updated dependencies [6dd87cb]
- Updated dependencies [f57874b]
  - @robota-sdk/agent-roundtable@3.3.0

## 3.2.6
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.
- Updated dependencies
  - @robota-sdk/agent-roundtable@3.2.2

## 3.2.5
### Patch Changes

- The previous version of this package was tagged but never published to npm, because `main` moved past its release commit first. This version carries the same consolidated package set from the current `main`, with comment and test-name cleanups and no behavior change.

## 3.2.4
### Patch Changes

- 87449a3: The default tool set is now the Node-only `defaults` subpath of `@robota-sdk/agent-tools`: import `createDefaultTools` from `@robota-sdk/agent-tools/defaults`. It maps `browser: null` like `./node`, and the root and `./node` entries are unchanged. The exported names and signatures are unchanged, and a consumer's install does not grow: the subpath adds no dependency to the package. `@robota-sdk/agent-tool-defaults` no longer receives releases.

## 3.2.3
### Patch Changes

- Drop dangling tracker references (deleted backlog IDs, stage labels and closed issue numbers) from shipped comments, type declarations and runtime messages, so agents reading this package are not sent after tickets that no longer exist. No behavior change.

## 3.2.2
### Patch Changes

- 8d05c9b: Allow compatible SDK dependencies to update independently.

## 3.2.1
### Patch Changes

  - @robota-sdk/agent-roundtable@3.2.1

## 3.2.0
### Patch Changes

  - @robota-sdk/agent-roundtable@3.2.0

## 3.1.2
### Patch Changes

  - @robota-sdk/agent-roundtable@3.1.2

## 3.1.1
### Patch Changes

  - @robota-sdk/agent-roundtable@3.1.1

## 3.1.0
### Minor Changes

- d8cb04f: Make the session package platform-neutral.

  - `@robota-sdk/agent-core` exports `isAbsolutePath`, `resolvePath` and `joinPath` — lexical path helpers that read the platform from the path text (a drive letter or `\\` is a Windows path, anything else POSIX) and never touch the process directory — and `utf8ByteLength`.
  - `@robota-sdk/agent-session`: `NodeSessionStore`, `NodeSessionLogSink`, `NodeSessionLogSource`, `NodeExternalPayloadSource`, `NodeToolResultSpillStore` (with `ToolResultSpillError`, `sweepStaleToolResultSpillDirectories` and its option and code types) and `NodePromptHistoryFile` (with `DEFAULT_PROMPT_HISTORY_BLOCK_BYTES` and `parsePromptHistoryLine`) moved to the new `@robota-sdk/agent-session/node`, which also exports `createNodeWorkspacePathResolver` and `registerProcessExitFlush`. The main entry no longer reaches a Node built-in, a Node global or `@robota-sdk/agent-file-authority`; the sealed-store and migration exports (`StoredSessionRecords`, `StoredLines`, `StoredPayloads`, `sessionSealingOf`, `assertSessionSealing`, the `seal*` converters, `migrateNodeSessionStore`, `migrateSessionLogDirectory`, `compactPromptHistoryFile` and their companions) are on `./node` too. `ISessionLogSink`, `ISessionLogSource`, the external-payload ports, `createSessionLogExternalPayloadReference`, `loadSessionForUpdate` and the sealed-session and claim refusals stay on the main entry.
  - `@robota-sdk/agent-session`: `hookTypeExecutors` is a required option of `Session`, `PermissionEnforcer` and `CompactionOrchestrator`; a missing list throws at construction instead of defaulting to the command and HTTP executors (pass `[new CommandExecutor(), new HttpExecutor()]` from `@robota-sdk/agent-core/node`, or `[]` to run no hook handler).
  - `@robota-sdk/agent-session`: three host pieces became options with no Node default. `homeDirectory` is no longer read from the operating system — absent, the home directory is unknown, so `~` and any home-relative target not provably inside it (`~/..`) are refused, and a path inside it is not expanded. `resolveInWorkspace` replaces the built-in symlink-following resolver — absent, a shell command with a path operand is not judged read-only. `canonicalizePath` replaces `realpathSync` in snapshot, journal and approval checks — absent, directories are compared as written. `FileSessionLogger` takes `registerExitFlush` instead of listening on `process`; it registers once per distinct function.
  - `@robota-sdk/agent-session`: the execution root accepts a Windows drive or UNC root on any host and rejects a drive-less rooted path (`\work`) on a Windows host, where it was accepted before; a payload reference's `relativePath` is always written with `/` (readers accept either separator).
  - `@robota-sdk/agent-roundtable-robota`: `SessionHostOptions` requires `hookTypeExecutors`, as it extends the session options.
  - `@robota-sdk/agent-framework` passes the Node home directory, workspace resolver, `realpathSync` and exit registrar, and the command and HTTP executors, wherever it builds a session, so the CLI behaves as before.

### Patch Changes

- 45c11a2: The peer dependencies on `@robota-sdk/agent-core` and `@robota-sdk/agent-session` accept the release line (`^`) instead of one exact version, so a minor release of the SDK stays a minor instead of becoming a major.
  - @robota-sdk/agent-roundtable@3.1.0

## 3.0.7
### Patch Changes

  - @robota-sdk/agent-core@3.0.7
  - @robota-sdk/agent-roundtable@3.0.7
  - @robota-sdk/agent-session@3.0.7

## 3.0.6
### Patch Changes

- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-session@3.0.6
  - @robota-sdk/agent-core@3.0.6
  - @robota-sdk/agent-roundtable@3.0.6

## 3.0.5
### Patch Changes

  - @robota-sdk/agent-core@3.0.5
  - @robota-sdk/agent-roundtable@3.0.5
  - @robota-sdk/agent-session@3.0.5

## 3.0.4
### Patch Changes

  - @robota-sdk/agent-core@3.0.4
  - @robota-sdk/agent-roundtable@3.0.4
  - @robota-sdk/agent-session@3.0.4

## 3.0.3
### Patch Changes

  - @robota-sdk/agent-core@3.0.3
  - @robota-sdk/agent-roundtable@3.0.3
  - @robota-sdk/agent-session@3.0.3

## 3.0.2
### Patch Changes

  - @robota-sdk/agent-core@3.0.2
  - @robota-sdk/agent-roundtable@3.0.2
  - @robota-sdk/agent-session@3.0.2

## 3.0.1
### Patch Changes

  - @robota-sdk/agent-core@3.0.1
  - @robota-sdk/agent-roundtable@3.0.1
  - @robota-sdk/agent-session@3.0.1

## 3.0.0
### Minor Changes

- 190f78f: `@robota-sdk/agent-roundtable` and `@robota-sdk/agent-roundtable-robota` are published, alongside the
  rest of the fixed group (issue #3273).

  `@robota-sdk/agent-roundtable` coordinates independently constructed agents and people in one shared
  conversation: it selects who speaks next, runs a turn or a parallel group of turns, and publishes
  their messages to a shared transcript in a stable order, while each participant keeps its own runtime
  and private state. It runs no model and imports no provider — a participant can wrap a ConversationAgent
  session, another agent runtime, or plain code — and ships as a platform-neutral build with zero
  runtime dependencies, so it also runs in a browser.

  `@robota-sdk/agent-roundtable-robota` is the ConversationAgent adapter: `sessionParticipant` runs a permission-
  gated `Session` (tools, hooks, approval waits) as a participant, `runtimeParticipant` runs a plain
  `the agent runtime` agent, and `runtimeSelector` asks a ConversationAgent to pick the next speaker through one control
  tool call. Every provider call either wrapper makes is metered and reported through the conversation's
  own usage ledger.

  Both packages were previously developed as private workspace packages under the same version; this
  changeset makes no API change on its own.

### Patch Changes

- 2c612ba: Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- 9b4f63b: Allow explicitly borrowed providers to outlive agent destruction and Session shutdown while keeping
  owned providers as the default. Track replaced and removed provider cleanup, expose current provider
  registrations after swapping, and hold Roundtable resource leases until runtime teardown finishes.
  Borrowing does not permit concurrent provider use across leases.
  Serialize manager lifecycle transitions so reinitialization cannot admit providers during pending teardown.
- Updated dependencies [7b6234c]
- Updated dependencies [5307f8a]
- Updated dependencies [b462ee7]
- Updated dependencies [4eea54b]
- Updated dependencies [30e5e50]
- Updated dependencies [1698be4]
- Updated dependencies [9368d00]
- Updated dependencies [d4189b9]
- Updated dependencies [9edae52]
- Updated dependencies [4078a72]
- Updated dependencies [4c73a0b]
- Updated dependencies [196a900]
- Updated dependencies [f336838]
- Updated dependencies [34e50f0]
- Updated dependencies [722e88a]
- Updated dependencies [a5cc36e]
- Updated dependencies [d23c848]
- Updated dependencies [3038eb7]
- Updated dependencies [02b7452]
- Updated dependencies [e689c8e]
- Updated dependencies [ec5e477]
- Updated dependencies [c7f9203]
- Updated dependencies [18b52cc]
- Updated dependencies [9843fe6]
- Updated dependencies [be0e53c]
- Updated dependencies [8bd5fac]
- Updated dependencies [57280bf]
- Updated dependencies [5033dd9]
- Updated dependencies [18c0d5c]
- Updated dependencies [dbd888d]
- Updated dependencies [1887e54]
- Updated dependencies [190f78f]
- Updated dependencies [9f46375]
- Updated dependencies [9f46375]
- Updated dependencies [41cca13]
- Updated dependencies [ada3841]
- Updated dependencies [5093a30]
- Updated dependencies [94b2c87]
- Updated dependencies [10597b2]
- Updated dependencies [3ab2eca]
- Updated dependencies [2c612ba]
- Updated dependencies [66af868]
- Updated dependencies [e706b43]
- Updated dependencies [60f3965]
- Updated dependencies [04719a9]
- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [6f41c53]
- Updated dependencies [807d161]
- Updated dependencies [fec722f]
- Updated dependencies [b078afa]
- Updated dependencies [b078afa]
- Updated dependencies [2ebff01]
- Updated dependencies [2d3b2c0]
- Updated dependencies [4772067]
- Updated dependencies [64ba748]
- Updated dependencies [9fbab1b]
- Updated dependencies [a009f5b]
- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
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
- Updated dependencies [bad976f]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [df02568]
- Updated dependencies [4b76cfa]
- Updated dependencies [fcb0da3]
- Updated dependencies [07b627f]
- Updated dependencies [d0de5b2]
- Updated dependencies [9c6a8db]
- Updated dependencies [dfb9b15]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [c59acd3]
- Updated dependencies [7911a7d]
- Updated dependencies [ebd40a0]
- Updated dependencies [d6b9404]
- Updated dependencies [62663ae]
- Updated dependencies [23a30cd]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [9814afc]
- Updated dependencies [7d9cc66]
- Updated dependencies [02053ec]
- Updated dependencies [242a644]
  - @robota-sdk/agent-core@3.0.0
  - @robota-sdk/agent-session@3.0.0
  - @robota-sdk/agent-roundtable@3.0.0

## 3.0.0-beta.106
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.106
  - @robota-sdk/agent-roundtable@3.0.0-beta.106
  - @robota-sdk/agent-session@3.0.0-beta.106

## 3.0.0-beta.105
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.105
  - @robota-sdk/agent-roundtable@3.0.0-beta.105
  - @robota-sdk/agent-session@3.0.0-beta.105

## 3.0.0-beta.104
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.104
  - @robota-sdk/agent-roundtable@3.0.0-beta.104
  - @robota-sdk/agent-session@3.0.0-beta.104

## 3.0.0-beta.103
### Patch Changes

- Updated dependencies [6f41c53]
  - @robota-sdk/agent-core@3.0.0-beta.103
  - @robota-sdk/agent-session@3.0.0-beta.103
  - @robota-sdk/agent-roundtable@3.0.0-beta.103

## 3.0.0-beta.102
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.102
  - @robota-sdk/agent-roundtable@3.0.0-beta.102
  - @robota-sdk/agent-session@3.0.0-beta.102

## 3.0.0-beta.101
### Patch Changes

- Updated dependencies [62663ae]
  - @robota-sdk/agent-core@3.0.0-beta.101
  - @robota-sdk/agent-session@3.0.0-beta.101
  - @robota-sdk/agent-roundtable@3.0.0-beta.101

## 3.0.0-beta.100
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.100
  - @robota-sdk/agent-roundtable@3.0.0-beta.100
  - @robota-sdk/agent-session@3.0.0-beta.100

## 3.0.0-beta.99
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.99
  - @robota-sdk/agent-roundtable@3.0.0-beta.99
  - @robota-sdk/agent-session@3.0.0-beta.99

## 3.0.0-beta.98
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.98
  - @robota-sdk/agent-roundtable@3.0.0-beta.98
  - @robota-sdk/agent-session@3.0.0-beta.98

## 3.0.0-beta.97
### Patch Changes

- 9b4f63b: Allow explicitly borrowed providers to outlive agent destruction and Session shutdown while keeping
  owned providers as the default. Track replaced and removed provider cleanup, expose current provider
  registrations after swapping, and hold Roundtable resource leases until runtime teardown finishes.
  Borrowing does not permit concurrent provider use across leases.
  Serialize manager lifecycle transitions so reinitialization cannot admit providers during pending teardown.
- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
- Updated dependencies [c59acd3]
- Updated dependencies [7911a7d]
- Updated dependencies [23a30cd]
  - @robota-sdk/agent-core@3.0.0-beta.97
  - @robota-sdk/agent-session@3.0.0-beta.97
  - @robota-sdk/agent-roundtable@3.0.0-beta.97

## 3.0.0-beta.96
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.96
  - @robota-sdk/agent-roundtable@3.0.0-beta.96
  - @robota-sdk/agent-session@3.0.0-beta.96

## 3.0.0-beta.95
### Patch Changes

- Updated dependencies [60f3965]
- Updated dependencies [04719a9]
- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [02053ec]
  - @robota-sdk/agent-session@3.0.0-beta.95
  - @robota-sdk/agent-core@3.0.0-beta.95
  - @robota-sdk/agent-roundtable@3.0.0-beta.95

## 3.0.0-beta.94
### Patch Changes

- Updated dependencies [e706b43]
  - @robota-sdk/agent-session@3.0.0-beta.94
  - @robota-sdk/agent-core@3.0.0-beta.94
  - @robota-sdk/agent-roundtable@3.0.0-beta.94

## 3.0.0-beta.93
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.93
  - @robota-sdk/agent-session@3.0.0-beta.93
  - @robota-sdk/agent-roundtable@3.0.0-beta.93

## 3.0.0-beta.92
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.92
  - @robota-sdk/agent-session@3.0.0-beta.92
  - @robota-sdk/agent-roundtable@3.0.0-beta.92

## 3.0.0-beta.91
### Patch Changes

- Updated dependencies [bad976f]
  - @robota-sdk/agent-session@3.0.0-beta.91
  - @robota-sdk/agent-core@3.0.0-beta.91
  - @robota-sdk/agent-roundtable@3.0.0-beta.91

## 3.0.0-beta.90
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.90
  - @robota-sdk/agent-roundtable@3.0.0-beta.90
  - @robota-sdk/agent-session@3.0.0-beta.90

## 3.0.0-beta.89
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.89
  - @robota-sdk/agent-roundtable@3.0.0-beta.89
  - @robota-sdk/agent-session@3.0.0-beta.89

## 3.0.0-beta.88

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.88
- @robota-sdk/agent-roundtable@3.0.0-beta.88
- @robota-sdk/agent-session@3.0.0-beta.88

## 3.0.0-beta.87

### Patch Changes

- Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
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
  - @robota-sdk/agent-core@3.0.0-beta.87
  - @robota-sdk/agent-roundtable@3.0.0-beta.87
  - @robota-sdk/agent-session@3.0.0-beta.87

## 3.0.0-beta.86

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.86
- @robota-sdk/agent-roundtable@3.0.0-beta.86
- @robota-sdk/agent-session@3.0.0-beta.86

## 3.0.0-beta.85

### Minor Changes

- 190f78f: `@robota-sdk/agent-roundtable` and `@robota-sdk/agent-roundtable-robota` are published, alongside the
  rest of the fixed group (issue #3273).

  `@robota-sdk/agent-roundtable` coordinates independently constructed agents and people in one shared
  conversation: it selects who speaks next, runs a turn or a parallel group of turns, and publishes
  their messages to a shared transcript in a stable order, while each participant keeps its own runtime
  and private state. It runs no model and imports no provider — a participant can wrap a __PRODUCT_DISPLAY_NAME__
  session, another agent runtime, or plain code — and ships as a platform-neutral build with zero
  runtime dependencies, so it also runs in a browser.

  `@robota-sdk/agent-roundtable-robota` is the __PRODUCT_DISPLAY_NAME__ adapter: `sessionParticipant` runs a permission-
  gated `Session` (tools, hooks, approval waits) as a participant, `runtimeParticipant` runs a plain
  `ConversationAgent` agent, and `runtimeSelector` asks a __PRODUCT_DISPLAY_NAME__ agent to pick the next speaker through one control
  tool call. Every provider call either wrapper makes is metered and reported through the conversation's
  own usage ledger.

  Both packages were previously developed as private workspace packages under the same version; this
  changeset makes no API change on its own.

### Patch Changes

- Updated dependencies [190f78f]
- Updated dependencies [41cca13]
- Updated dependencies [ada3841]
- Updated dependencies [5093a30]
- Updated dependencies [94b2c87]
- Updated dependencies [10597b2]
- Updated dependencies [3ab2eca]
  - @robota-sdk/agent-roundtable@3.0.0-beta.85
  - @robota-sdk/agent-core@3.0.0-beta.85
  - @robota-sdk/agent-session@3.0.0-beta.85

## 3.0.0-beta.84

### Patch Changes

- Updated dependencies [9f46375]
- Updated dependencies [9f46375]
- Updated dependencies [9c6a8db]
  - @robota-sdk/agent-core@3.0.0-beta.84
  - @robota-sdk/agent-session@3.0.0-beta.84
