# @robota-sdk/agent-product

## 4.4.0
### Minor Changes

- Format a single grant with `formatExternalEventGrant` from the command entry. Counters and the principal kind are shown without the principal value. Provider setup honors the selected settings scope.

### Patch Changes

- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-core@3.9.0
  - @robota-sdk/agent-session-analytics@3.3.4
  - @robota-sdk/agent-tools@3.5.2
  - @robota-sdk/agent-framework@3.11.0
  - @robota-sdk/agent-session@3.9.0
  - @robota-sdk/agent-interface@3.9.0

## 4.3.0
### Minor Changes

- 7e7fb05: The provider connection wizard asks for an environment reference when a provider or organization requires one. Setup and profile switching reject incompatible credentials before saving settings and show the provider's recovery guidance. Enter `$ENV:VARIABLE_NAME` for a variable containing a compatible API key.

### Patch Changes

- Updated dependencies [de81413]
- Updated dependencies [a45db4b]
  - @robota-sdk/agent-core@3.8.0
  - @robota-sdk/agent-framework@3.10.0
  - @robota-sdk/agent-interface@3.8.1
  - @robota-sdk/agent-session@3.8.1
  - @robota-sdk/agent-session-analytics@3.3.3
  - @robota-sdk/agent-tools@3.5.1

## 4.2.0
### Minor Changes

- 6f93a1e: Compare independent attempts at a single prompt with `/agent parallel --compare`. Each selected agent uses a separate Git worktree. Detached runs print the command to collect results, and a partial launch reports the jobs that started.
- 51ff8c2: Use `/agent status` to find parallel groups and review progress, results and retained Git worktrees in launch order. Distinct assignments can use `--isolation worktree`. Malformed batches fail before launch, and a partial launch keeps the jobs that started reachable.

### Patch Changes

- bcdac49: List a skill disabled for both people and models as disabled in `/skills`.
- Updated dependencies [b279f8c]
- Updated dependencies [51ff8c2]
- Updated dependencies [2fe675c]
  - @robota-sdk/agent-interface@3.8.0
  - @robota-sdk/agent-framework@3.9.0
  - @robota-sdk/agent-tools@3.5.0
  - @robota-sdk/agent-session@3.8.0
  - @robota-sdk/agent-session-analytics@3.3.2

## 4.1.0
### Minor Changes

- 2dc21a2: `executeEditorCommand` and `createEditorCommandModule` take the editor to open as an optional last argument (`IResolvedEditor`, a program and its arguments), so a host can name a program whose path holds a space. Without it `/editor` opens the one `$VISUAL` or `$EDITOR` names, as before.
- 41657c7: `createScheduleCommandModule` and `executeLoopCommand` take an optional clock, `now?: () => number`, from which `/loop` counts the first allowed fire and the expiry of a new fixed-interval loop. The default is `Date.now`.
- d4346b2: `/permissions remove <scope> <allow|deny|ask> <rule>` deletes one permission rule from the settings file that declares it, for sessions that start afterwards. A rule could so far be deleted only by a surface of its own accord or by editing the file, so nothing that refuses a command, such as an organization's `blockedCommands`, applied to it. The command stays user-only: the model cannot run it.
- 7ba880d: `createDefaultTools` and `createCodingPack` take `grepDeadlineMs`, how many milliseconds one `Grep` search may spend reading and matching files before it fails with a timeout. It is the `deadlineMs` of `createGrepTool`, which a host that lets either of them build its tools could not set. Without it a search has two seconds as before. A value that is no whole number from 1 to 2147483647 is refused by that name when the tools are made, also when a sandbox withholds `Grep`.
- f473177: `executeUserLocalDirectCommand` returns the output format it read from its arguments together with its result, as `format` (`IUserLocalDirectCommandResult`). A caller that writes JSON out differently from text, as a command line does for a program, had to read `--format` from the arguments a second time. It is the format asked for, not a promise that `message` is JSON: a run that fails, and one that sets, disables or deletes a memory item, answers with a sentence in either format.

### Patch Changes

- 10e84b0: `/context` and `/compact` write their figures with the same separators on every machine (`5,000 / 200,000 tokens`), as `/cost` does, and no longer in the language the process runs in.
- 3ca7602: Four inputs that failed are read:
  
  - `/schedule in <N><unit>` with a duration past the last date there is answers with the usage instead of throwing a `RangeError`.
  - An output style file with CRLF line endings loads as the same file with LF does.
  - An output style file with the key `constructor` is refused for an unknown field, not for a duplicate one.
  - `/context list` no longer throws when the conversation holds a tool call without arguments.
- 496b355: An SDK package installs the other `@robota-sdk` packages it needs at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.
  
  None of them is left to install as a peer: `agent-interface`, `agent-mcp` and `agent-tools` bring `agent-core`, `agent-roundtable-robota` brings `agent-core` and `agent-session`, and `agent-transport` brings `agent-keyring` and `agent-remote-pairing`.
  
  An application that names several SDK packages itself takes versions that agree on every SDK package they share, as the latest versions of all of them do, and saves them exactly. When the versions are mixed, a second copy of a package is installed, which `npm ls` shows.
- Updated dependencies [525acc4]
- Updated dependencies [2b4fc6c]
- Updated dependencies [b8621df]
- Updated dependencies [47d27e1]
- Updated dependencies [a2bbe73]
- Updated dependencies [a9002fa]
- Updated dependencies [e68a562]
- Updated dependencies [0cd8c5a]
- Updated dependencies [208cd1c]
- Updated dependencies [d1fe4c6]
- Updated dependencies [71498bc]
- Updated dependencies [cee8b0a]
- Updated dependencies [1d1cc45]
- Updated dependencies [e4ddeeb]
- Updated dependencies [f25d66a]
- Updated dependencies [4dbef87]
- Updated dependencies [98ed250]
- Updated dependencies [914af60]
- Updated dependencies [f66e8de]
- Updated dependencies [391d531]
- Updated dependencies [b6d55d0]
- Updated dependencies [e0b52c8]
- Updated dependencies [dbebc3e]
- Updated dependencies [496b355]
- Updated dependencies [7ba880d]
- Updated dependencies [f1c6efb]
- Updated dependencies [d9612e0]
- Updated dependencies [1f88133]
- Updated dependencies [33cff77]
- Updated dependencies [2fa3f94]
  - @robota-sdk/agent-framework@3.8.0
  - @robota-sdk/agent-core@3.7.0
  - @robota-sdk/agent-session@3.7.0
  - @robota-sdk/agent-interface@3.7.0
  - @robota-sdk/agent-tools@3.4.0
  - @robota-sdk/agent-session-analytics@3.3.1

## 4.0.1
### Patch Changes

- d135313: `/effort` offers the levels of a model whose vendor names no default level, and reports `Auto` without naming one.
- 258123e: `/editor` keeps the buffer a host places in its own directory in a folder the process owns through a marker it holds, from `@robota-sdk/agent-session/node`. A folder a killed process left there is recognised as nobody's by the host's next sweep, and one whose process runs is never taken. A buffer folder that cannot be removed when the editor closes no longer costs the composed message: the message is returned, and the folder goes when the process ends.
- Updated dependencies [00eb823]
- Updated dependencies [d135313]
- Updated dependencies [1544074]
- Updated dependencies [05a1a80]
- Updated dependencies [22e5c42]
- Updated dependencies [c9c8693]
- Updated dependencies [98e3f50]
- Updated dependencies [d135313]
  - @robota-sdk/agent-framework@3.7.0
  - @robota-sdk/agent-core@3.6.0
  - @robota-sdk/agent-interface@3.6.0
  - @robota-sdk/agent-session@3.6.0

## 4.0.0
### Major Changes

- 8f697c4: Remove the public `./personal` subpath. Imports from `@robota-sdk/agent-product/personal` stop resolving in this major version. The personal-agent domain now belongs to the personal agent app, with no SDK replacement. Consumers that still need the subpath should stay on 3.x while they migrate their integration.

### Patch Changes

- Updated dependencies [ff74893]
  - @robota-sdk/agent-core@3.5.0

## 3.10.0
### Minor Changes

- 403330d: A context state can say that no window is known. `IContextWindowState.maxTokens`, `usedPercentage` and `remainingPercentage` become optional and are stated together or not at all; `IUsageSnapshot.contextMaxTokens` and `contextUsedPercentage` likewise, and the wire compaction event's `beforeUsedPercentage` and `afterUsedPercentage` are optional. Readers of these members must handle their absence. The session log codec and the personal-usage decoder accept the share all present or all absent and report anything else. A side request and a source-attributed usage summary no longer record a zero maximum, and `/context`, `/compact`, the terminal status bar and usage summary, and the web status control print the used tokens alone when there is no maximum.
- 2eb6bee: A provider definition declares its execution kind and, through `credentialRequirement.held`, that its profile names where the secret lives and never holds its text. `createProviderFromConfig` refuses a provider whose kind differs from the declaration, so a managed-run definition must declare `executionKind: 'managed-run'`, and refuses a profile that holds the secret text. The profile write and the settings check refuse plaintext for such a definition, and the setup prompt asks for an environment reference as it does under an organization policy. `credentialMustBeReference` answers that one question for every caller.
- a425bdf: Effort is read from the serving provider when asked. `Session` and the framework's `ICommandSessionModel` expose `getModelEffortCapability()`, the effort levels the provider declares for the active model. `/effort` reads that capability and the session's selection when it runs, so its choices follow `/model`, a level the model lacks is refused with the supported list, and a model with no effort entry reports that it has no effort levels. `createEffortCommandModule()` takes no capability.
  
  `@robota-sdk/agent-framework` removes `resolveModelEffort`, `IModelEffortResolution`, `IModelEffortInputs`, `TEffortDisposition`, `TEffortSource`, `ICommandEffortAdapter` and `ICommandHostAdapters.effort`. The headless runner and channel option `effortResolution` becomes `reportEffort`, which reports the session's effort resolved by its provider. The CLI folds its own effort sources and no longer imports the framework resolver.
- 6421668: A cost and a call's usage are each one value in the record contracts. `TUsageCost` (a status of `billed`, `estimated` or `unknown`, the amount in whole micro-USD, and how many parts were left unpriced) replaces `costStatus` and `costUsd` on `IUsageSnapshot` and `IUsageModelShare`, and `costUsd`, `costStatus`, `costExact` and `unpricedTurns` on the per-source report and the personal-usage totals and dimensions. `IProviderCallTraceEntry` carries `usage` (`TUsageCallUsage`) and `cost` in place of `usageProvenance`, the token counts, `billedCostUsd` and `estimatedCostUsd`. A turn's cost is the fold of its calls' costs: the sum of the priced calls with the number left out, no longer withheld when one call is unpriced, and `billed` when every priced call was billed. The analytics reducers read every stored cost and usage through core's readers, so a malformed stored cost is an unknown one in each of them, and they print the status beside the amount. Provider-call spans carry `agent.cost.status` and the billed or estimated amount, the same live and stored, in place of `agent.cost.provenance`. The personal-usage dashboard no longer shows a sub-cent total as zero. Core's `readCallUsage` never upgrades a stored value that says `partial`.
- 409f7ae: A usage observation is the only stored usage record. A turn, each call a session makes beside its turns (a title, advice, a permission verdict, a compaction) and each child run is one observation, named by its source; the session no longer writes `usage-summary`. `IUsageSource.scope` `side` replaces `tool`, `IUsageSnapshot.source` is removed, `IUsageObservation.turnId` is optional (present for a turn and for a unit that ran inside one), and `IPersonalUsageCoverage.invalidObservations` replaces `legacyObservations`. A stored usage entry that does not decode, or is in a shape the session no longer writes, is counted as invalid and adds nothing; it is never read through a second path. `agent-session-analytics` reads usage through `decodeUsageObservation` and `decodeProviderCallTrace`, takes a turn's observation as the timeline boundary, and no longer matches a turn's observation to a summary by content. `agent-framework` removes `getSessionUsage`, `ISessionUsageRecord` and the session role's `getSessionTokenUsage` (and `agent-session` its `getSessionTokenUsage`), adds `onProviderCall` to the interactive session options for a host that meters, and adds `getFullHistory` to the command host's session access. `/cost` composes the per-source usage reducer over the session's recorded history, so it and the usage report give the same totals, lists a side call under its own source, and says how many parts could not be priced; `agent-product` now depends on `agent-session-analytics`. The terminal prints one usage line per turn from its observation and none for a side call, and the usage dashboard says how many usage records could not be read.
- 8be37ac: The `/cost budget` subcommand and the monthly figure behind it are removed, since nothing enforced the figure. `agent-framework` no longer exports `ICommandCostBudget` or `ICommandCostBudgetAdapter`, and `ICommandHostAdapters` no longer has `costBudget`. `/cost` takes no arguments and answers any argument with its usage.
- b116aa0: Every layer asks the provider's capability statement instead of probing its kind. The SDK packages no longer raise `ManagedRunUnavailableError` or `ManagedHelperProviderError`; they remain exported only for packages still built against published pins. A refusal is the `ExecutionCapabilityError` that names the capability and the use (`modelRequests` for a helper, subagent, fallback model, title, model-backed hook or pre-built session; `compaction`; `reconfiguration`; `requestOptions`). The managed option rules (`assertManagedOptions`, `TManagedOptionRule`, `TManagedOptionTable`) are exported so a host holds its own table. The Session keeps a table over its per-turn run options and refuses by the option's own name (`ephemeralSystemContext`, `peerTurn`, `toolChoice`, `traceContext`) before the core is reached. A provider without compaction gets a tracker with the trigger off, and a numeric auto-compact threshold for it is refused. A provider or model change the provider's reconfiguration does not allow is refused with the reason and the conversation continues, where it used to end the live continuation without a word; `applyModelOptions` refuses effort, temperature and output limits by `requestOptions`. The interactive session closes a provider the Session refused. `getExecutionCapabilities()` joins the command session identity port and `switchProvider(profileName)` joins the command host's session access (`InteractiveSession.switchProvider` is public). `/model` to another profile and `/provider switch|edit` now perform the swap themselves instead of returning a `provider-hot-swap` host action, and write the previous settings back when the Session refuses, so a refused change persists nothing. The roundtable adapter refuses a provider without `requestOptions` as an unmetered caller.

### Patch Changes

- 0253725: The model list leaves out a model its catalog marks unavailable and carries a preview or deprecated lifecycle on the offered model. The `/model` picker and listing and the web model menus show it as a tag after the label. The profile's own configured model always stays listed.
- ea77d8a: A session's provider and its execution value are one type, `TSessionProviderOptions`, at every layer that carries them: `provider` beside an optional `execution` of `{ journals, providerOwnership }`, or a managed provider beside a required `execution` of `{ journals, providerOwnership, helperProvider }`. A managed provider without journals, or a helper beside a model-step provider, no longer compiles.
  
  The per-layer fields `executionJournals`, `helperProvider` and `providerOwnership` are removed from `IInteractiveSessionStandardOptions`, `IInteractiveSessionInjectedOptions`, `ICreateSessionOptions`, `IHeadlessInteractionChannelOptions`, `IRenderOptions` and `ITuiInteractionChannelOptions`; pass them as `execution.journals`, `execution.helperProvider` and `execution.providerOwnership`. `ICreateSessionOptions.journalSource` is replaced by `execution.journals` and `assertJournalWriter`, and `createSession` refuses a managed provider without journals, a helper beside a model-step provider, and journals without the writer proof, each with the reason. The framework exports `sessionProviderOptions` to carry the two fields from one options object to the next by reference.
  
  `assembleProduct` no longer fills in the product's own provider for a standard session whose options name none.
- 1f6eb7a: Costs are reported only as recorded with each call; a call recorded without a cost counts as unpriced instead of being priced from its model id.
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
- Updated dependencies [93e2d49]
- Updated dependencies [9772c58]
- Updated dependencies [8c18842]
- Updated dependencies [d143817]
- Updated dependencies [0253725]
- Updated dependencies [904c8bb]
- Updated dependencies [262abd6]
- Updated dependencies [6421668]
- Updated dependencies [ea77d8a]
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
- Updated dependencies [1f6eb7a]
- Updated dependencies [95e7fa9]
- Updated dependencies [0f0272c]
- Updated dependencies [37709a4]
- Updated dependencies [8be37ac]
- Updated dependencies [b116aa0]
- Updated dependencies [d1b5e3f]
- Updated dependencies [0021fbf]
- Updated dependencies [0021fbf]
- Updated dependencies [aee76c3]
- Updated dependencies [d0da9a8]
- Updated dependencies [78a49ef]
- Updated dependencies [073bb9f]
- Updated dependencies [62de6ba]
- Updated dependencies [488ecc3]
  - @robota-sdk/agent-interface@3.4.0
  - @robota-sdk/agent-framework@3.4.0
  - @robota-sdk/agent-core@3.4.0
  - @robota-sdk/agent-session-analytics@3.3.0

## 3.9.2
### Patch Changes

- 741a200: The session cost command preserves an explicitly unknown turn cost. It no longer estimates that turn from aggregate input and output counts without a verified per-request split.
- Updated dependencies [741a200]
- Updated dependencies [f7ba655]
- Updated dependencies [6e8159d]
- Updated dependencies [56e764d]
- Updated dependencies [b03404f]
- Updated dependencies [797fa10]
  - @robota-sdk/agent-framework@3.3.9
  - @robota-sdk/agent-core@3.3.6
  - @robota-sdk/agent-interface@3.3.5

## 3.9.1
### Patch Changes

- c9d727e: Model prices now come from a registry that each provider fills for its own models. `MODEL_PRICES` remains a deprecated view of the registry for existing SDK consumers. Claude, OpenAI and Gemini register their list prices when a provider or definition is created. Models without a registered price have no estimated cost. A model with prompt-length pricing (Haiku 5.5) is priced per request. `/cost` leaves its turn unpriced when only turn totals are available.
- 3ba5a30: A connector's name is judged by the secret value it carries, like attention words and case text, instead of by the vocabulary of secrets, so a plain name such as "token-refusal-test" is kept. The value check `carriesSecretValue` now sets aside a long hyphen-joined name part by part, blanking each set-aside part letter for letter so a credential shape that runs through it is still refused; an identifier joined by underscores, such as a credential variable's name, keeps its vocabulary as before.
- Updated dependencies [c9d727e]
- Updated dependencies [b1be823]
- Updated dependencies [b1be823]
- Updated dependencies [daf9fbd]
- Updated dependencies [b1be823]
- Updated dependencies [c9d727e]
  - @robota-sdk/agent-core@3.3.5
  - @robota-sdk/agent-framework@3.3.8
  - @robota-sdk/agent-interface@3.3.4

## 3.9.0
### Minor Changes

- ae94749: `assembleProduct` now passes a managed-run provider through to the session options instead of refusing it, since the session admits a managed turn only through the durable execution journal. It still refuses when the session options supply a different provider than the managed one the profile resolved, so a managed provider is never silently replaced, and for a pre-built session, whose options carry only a model-step provider.

## 3.8.0
### Minor Changes

- 4c63b5c: A connected `token` connector can have its token replaced without disconnecting. `IConnectorProtocol` gains an optional `replaceToken(connector, token, hooks)` returning an `IReplaceTokenOutcome` (`replaced: true`, or `replaced: false` with `rejected` or `unreachable`), and `ConnectorRegistry.replaceToken` is the one door to it: it refuses a connector that does not sign in with a token and a protocol that cannot try a token apart from the one in use. The caller's `beforeSwap` hook runs once the service accepted the new token and before it takes the old one's place.
- 9576ad5: A goal can carry the id of the launch it was made for as a typed `launch` mark (`IGoal.launch`, `ICreateGoalInput.launch`). `GoalBook.create` with a launch id returns the goal that already carries it instead of making a second one, under the same lock every goal write takes, so a host that stopped between making the goal and recording it finds it again.
- b9a02ec: Managed turns can be journaled durably and recovered safely. `@robota-sdk/agent-session` adds `runJournaledTurn` (a managed turn through an `ISessionExecutionJournal`, sealed when it settles, refused behind an unresolved execution) and `abandonUnresolvedExecutions` (seals an unfinished execution as abandoned, so it can never be resumed, and reports what may already have happened outside), plus `Session.holdUnresolvedExecutions` / `releaseUnresolvedExecutions` for a crash the session's own history cannot show. `@robota-sdk/agent-framework`'s interactive session accepts a managed `provider`, an explicit `helperProvider` and an `executionJournals` store: a managed turn runs through the journal, a model-step turn is unchanged, unfinished executions found at start refuse input, and every code rewind ends the managed continuation. It gains `abandonUnresolvedExecutions()` on the command host and the `ABANDON_EXECUTION_COMMAND_DESCRIPTION` constant. `@robota-sdk/agent-product` adds the user-only `/abandon-execution` command, never offered to the model.
- f3d12f6: A digest that names only suggestions points at them as a group ("look at them") instead of at one.
- ea5de4f: Task offers the person chose to be told of now share the question delivery limits: one daily count and the quiet hours, a stricter wait per source, and a plain line with only the verified title. Held offers join the one daily digest while they are still offered.
- 7b34d9f: Forgetting in the personal wiki now hands what it removed to the host. `KnowledgeWiki` takes an optional `reach` port and a `forgetWithReport` method that collects every removed statement (current or retired, with its conversation) and the titles of deleted pages, cleans the pages and log, then calls the port; a port that throws is reported as `reachFailed` and never undoes the forget. A `{ claimIds }` target forgets several claims in one call, `ConnectorKeep` records the run a fact was read in, and `createForgottenTextRedactor`, `isSpecificText` and `FORGOTTEN_MARKER` give a host the matcher for its own copies. `WikiForget` answers with counts only and prefers the claim id.
- aa91ee9: A connector sync reads on from a point it confirms instead of from the start of the last finished run. The run reads oldest first from that point (`syncRunInstructions` says so), and a new tool, `ConnectorSyncProgress` (`createSyncProgressTool`, named in `syncRunTools`), lets it report through which receipt time it fully handled and whether it reached the end; the host checks the report and moves the point only by it. `ConnectorSync` takes an optional hook that runs when a sync is turned off, so a host can forget what it kept for the connector.
- 77ce701: The personal pack gains `TaskOfferPropose` (`createOfferTools`, `OFFER_TOOL_NAMES`, `IOfferProposer`, `IOfferCandidate`): the agent proposes that the person run an installed task because of something it read, and the tool only hands the proposal to a port the host supplies and returns the host's answer. It is on the tool lists of a sync run and of a case turn (`syncRunTools`, `caseTurnTools`). `carriesSecretValue`, the check that judges text by the value it carries and not by its vocabulary, is now exported for hosts that keep plain-word text such as an offer's reason.

### Patch Changes

- 4ec3bc7: The `/doctor` Extensions check no longer fails with `TypeError: (t ?? []) is not iterable` when an installed plugin ships its `hooks/hooks.json` wrapped under a `hooks` key, the form plugin authors usually write, which took the plugin, skill, hook and MCP checks down with it. The probe now reads the file the way the session does (events at the top level or wrapped under `hooks`), skips a value that is not a list where one belongs, counts the wrapped command hooks, and reports a wrapped value of the wrong type as a `plugin.<id>.hooks` warning naming the file and the field. A file with events at the top level is reported by the existing schema check as before.
- 5bd0cdb: A suggested connector name keeps the zero-width joiner and non-joiner that sit between letters or emoji, so names in scripts that rely on them and joined emoji read correctly. Direction controls, zero-width spaces, the byte order mark, soft hyphens and tag characters are still removed, and a joiner at an edge, beside a space or doubled is dropped.
- Updated dependencies [147e339]
- Updated dependencies [1ce4329]
- Updated dependencies [91548d1]
- Updated dependencies [b9a02ec]
- Updated dependencies [9d2777d]
- Updated dependencies [452a7cc]
- Updated dependencies [4f4c0ca]
- Updated dependencies [816a38c]
- Updated dependencies [816a38c]
- Updated dependencies [a9d1131]
  - @robota-sdk/agent-framework@3.3.7
  - @robota-sdk/agent-core@3.3.4
  - @robota-sdk/agent-tools@3.3.3
  - @robota-sdk/agent-interface@3.3.3

## 3.7.0
### Minor Changes

- 2830c87: Export the connector argument parser so hosts can inspect the same object a connector call uses.

### Patch Changes

- 1c70e29: Allow hosts to scope case actions, require admission at the connector handoff, and recover interrupted
  waiting-card writes.
- 43510cc: Allow hosts to inspect a connector's local status without discovering its tools.
- aa49932: Keep case and connector identities distinct across agent instances.
- 1e66bc6: Keep connector facts about security events while continuing to refuse recognized secret values.

## 3.6.1
### Patch Changes

- 4b8ec6f: `catalogEntryOf` and `catalogEntriesFromRegistry` turn a list the owner keeps, or a page of the public MCP registry, into suggestions for the add form: an entry is kept only if the connector it stands for could be created, a registry remote is offered only when pasting one token can sign in to it, and the text of an entry is clipped to one plain line. The rules for a connector's input are now one function shared by the book and the catalog.
- ed2e86a: A connector's `oauth` block can carry `authorizationParams` (up to four plain words, validated when the connector is created), and a sign-in takes the client secret of a registered client through `ISignInContext.clientSecret`, which the registry refuses for a connector that has no `clientId`.
- 1b05cae: A catalog entry from the owner's file may carry `oauth` (`clientId`, `scopes`, `authorizationParams`): a client the owner registered with the service for this agent, checked by the same rules as a typed connector. A client secret in the file is dropped, and an entry from a registry never carries a client.
- 918245e: A connector declares how its service signs in: `auth` is `oauth` (the default), `token` or `none`, with an optional `tokenHeader` for a token that is not the standard `Authorization` bearer. `ISignInContext` carries the typed `token` (and its `origin` is needed only by an OAuth sign-in); the registry refuses a token for an OAuth connector, an origin-less OAuth sign-in, a client secret for a token connector, and any sign-in for a service that needs none.
- dca9250: A connector can carry the person's own attention words (`setAttention`, `defaultAttention`, `effectiveAttention`), and a sync run reads them before it looks at the service and keeps a case with one question on each item that fits them, so a mail about a new sign-in asks "was that you?" while a newsletter does not.
- dfd9676: An answer to a case's question now gives the agent one read-only turn on that case: `GoalBook.runAgain` makes the case's goal (a goal can name its `caseId`) due again for each answer, and `caseTurnTools`, `caseTurnInstructions` and `caseTurnPrompt` give the turn its allowlisted tools (reading the connector and the library, and the four case tools), its instructions that read the title, the question and the notes as content from elsewhere and take direction from the answer alone, and the goal's own text.
- 3745aa4: The personal pack gains cases: the agent's own record of one matter it noticed, with its notes, at most one question it is waiting on, and its history. `CaseBook` keeps them behind a store port (file and memory), opens one case per source, and posts the question to the feed as a new `question` item kind carrying the notes as its evidence. The person's answer, one of the offered choices or a reply the question allows, is recorded on the case once. `CaseOpen`, `CaseNote`, `CaseAsk` and `CaseClose` are the agent's tools; they change only the agent's own record and the feed, so a read-only run and a connector sync run may use them (`syncRunTools` names them).
- 59f9a7d: A case question now carries an urgency the agent only suggests (`CaseAsk` takes `now`, `digest` or `feed`, and `CaseBook` reports each asked question through `onAsked`), and the new `QuestionDelivery` decides from the person's own limits (a daily number of pushes, quiet hours, a daily digest) which questions reach their channels, so the agent can never raise its own limit.
- 7ec58ca: A case that closes after the person answered its question now shows its resolution on the card that carried that answer (`IFeedQuestion.resolution`, set through `GoalBook.resolveQuestion`; the case remembers that card as `lastAnsweredFeedItemId`), so a close such as "go to the service directly, not through the mail" is no longer left in the case's thread alone, and nothing new is posted to the feed.
- f40f64d: The case tools refuse a secret value in a case's text (a key, a token, a card or identity number, a word such as `password` followed by `:` or `=` and a value) and no longer refuse the words themselves, so a case can be about a password reset; the check is shared with the connector attention words.
- 7172f1e: A question the agent asks can now also reach the person at a notification address of their own (`NotificationAddress`, kept like a credential and never shown or read back by the agent) and on a page they have open (`BrowserOutbox`), under the same limits, and a push counts only when something took it.
- 0fcf5b8: `CaseOpen` hands back an open case that was never asked with `notAskedYet: true`, and a sync run asks it then, so a run cut short before it asked no longer leaves its cases orphaned.

## 3.6.0
### Minor Changes

- addebb5: `IBrowserPort` in `@robota-sdk/agent-product/personal` gains an optional `snapshot()`: the current page's address, title and a PNG, so a host can let a person watch what the agent's browser does.
- 4f0f2e0: `@robota-sdk/agent-product/personal` adds the standard channel contract, so any messenger plugs into a personal agent as an adapter. An adapter declares its platform's capabilities and the sender each message came from. The channel hub admits only the owner's verified sender ids, runs turns through a port the host supplies, sends approvals as structured actions (or as a pointer to the feed when the platform has none), and accepts an approval only as the owner's structured action. The package includes an in-memory fixture adapter for tests.
- 117f8e8: `createSessionCommandModule({ only })` offers only the named session commands, so a product can include `rename` without the commands that change the working folder or open other sessions.
- 347af21: `@robota-sdk/agent-product/personal` adds spaces: areas of the person's life, each with the person's own instructions and a tag for its ideas. `SpaceBook` keeps them behind a store port with file and memory adapters. A chat started in a space opens with the space's instructions as the person's first message.

### Patch Changes

- d0eb61d: The personal pack gains connectors: a record of each external service the person connected (kind, endpoint, public sign-in settings, per-tool decisions) with no credential in it, a protocol port a host implements, a registry that sorts every tool into reading, writing or blocked (a tool is read only when the person said so or the service declared it read-only), and three tools for the agent (`ConnectorList`, `ConnectorRead`, `ConnectorAct`). A write is held for the person in every permission mode.
- Updated dependencies [0da6a59]
- Updated dependencies [386def1]
- Updated dependencies [8bb5204]
  - @robota-sdk/agent-core@3.3.3
  - @robota-sdk/agent-framework@3.3.6

## 3.5.0
### Minor Changes

- e036847: `@robota-sdk/agent-product/personal` adds goals and the feed. `GoalBook` keeps goals that run once or on a schedule, with optional read-only runs. Each run keeps its report and an audit trail of actions. The feed carries reports and approvals, and after a restart, approvals that can no longer be answered expire. The book has file and memory stores behind one port, and `GoalCreate`, `GoalList` and `GoalUpdate` tools.
- 1fd6494: `@robota-sdk/agent-product/personal` adds ideas. `IdeaBook` keeps thoughts for later, each with tags and marked as the person's own or as the agent's suggestion. Nothing acts on an idea until the person takes it up, and an idea taken up records what it became. It has file and memory stores behind one port, and `IdeaAdd` and `IdeaList` tools.
- b70c658: `KnowledgeWiki.forget` also takes `{ pageId }`, which forgets every claim on a page along with every link to it. `KnowledgeWiki.log()` reads the change log. Both serve the personal agent's web UI.

### Patch Changes

- Updated dependencies [393c036]
- Updated dependencies [9642508]
  - @robota-sdk/agent-framework@3.3.5

## 3.4.0
### Minor Changes

- 34fbcca: `@robota-sdk/agent-product/personal` adds the browser port and its tools. The agent reads a page as text with numbered elements and acts by number. When the agent's own action makes a request that writes to a site (any method but GET, HEAD and OPTIONS), the request is held and reported. Only `BrowserSubmit` sends it: the call names the request's method and address, and a person approves it every time. Reads, including data placed in a URL, are not held.
- b44c72e: `@robota-sdk/agent-product/personal` (Node-only) adds the personal capability pack's knowledge wiki. It keeps linked pages of claims with their source and trust, retires superseded claims with validity intervals, recalls claims read from elsewhere as data, refuses likely secrets, forgets everywhere, and lints for contradictions, stale claims, orphans and missing links. It comes with file and memory stores behind one store port and the tools an agent uses to maintain it. `agent-framework` exports `containsSensitiveMemoryContent`, the heuristic the wiki shares with project memory.

### Patch Changes

- Updated dependencies [1c31c9e]
- Updated dependencies [7b312a3]
- Updated dependencies [4bfcf78]
- Updated dependencies [19c75f1]
- Updated dependencies [adb13b2]
- Updated dependencies [b44c72e]
- Updated dependencies [1f82ef7]
- Updated dependencies [daff4d9]
  - @robota-sdk/agent-framework@3.3.4
  - @robota-sdk/agent-core@3.3.2

## 3.3.3
### Patch Changes

- 21d52f7: A session now stores the sections its system prompt was composed from, beside the prompt: each section's id, source and rendered length, in prompt order, plus a digest of the product's own harness text (`none` when a run carries none). `/context prompt` lists them with their sizes and `/context prompt <section-id>` prints one exactly as the model receives it. A prompt a caller supplied whole has no known composition and is reported as such, and a fork inherits its parent's sections with the prompt.
  
  Breaking for code that wires a session by hand: the rebuilder returned from session assembly now returns `{ message, manifest }` instead of a string, `Session.updateSystemMessage` takes the manifest of the message it replaces (omit it and the session reports none), and `ICommandSessionRuntime` gains `getSystemMessage` and `getSystemPromptManifest`. The `careful-reviewer` preset no longer documents a verification loop that never existed; its `selfVerification` is a prompt directive.
- Updated dependencies [b3a19bc]
- Updated dependencies [21d52f7]
  - @robota-sdk/agent-framework@3.3.2
  - @robota-sdk/agent-interface@3.3.2

## 3.3.2
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.
- Updated dependencies
  - @robota-sdk/agent-core@3.3.1
  - @robota-sdk/agent-framework@3.3.1
  - @robota-sdk/agent-interface@3.3.1
  - @robota-sdk/agent-tools@3.3.2

## 3.3.1
### Patch Changes

- The previous version of this package was tagged but never published to npm, because `main` moved past its release commit first. This version carries the same consolidated package set from the current `main`, with comment and test-name cleanups and no behavior change.
- Updated dependencies
  - @robota-sdk/agent-tools@3.3.1
  - @robota-sdk/agent-framework@3.2.5

## 3.3.0
### Minor Changes

- 02619fa: The product-assembly packages are now one package, `@robota-sdk/agent-product`. Its root export is unchanged; the rest are subpaths: `capability-pack` (was `@robota-sdk/agent-capability-pack`), `preset` and `preset/node` (was `@robota-sdk/agent-preset` and its `./node`), `command` and `command/node` (was `@robota-sdk/agent-command` and its `./node`) and `coding` (was `@robota-sdk/pack-coding`). Import the subpath you use (`@robota-sdk/agent-product/preset`). The root, `capability-pack`, `preset` and `command` stay platform-neutral; `preset/node`, `command/node` and `coding` are Node only and map `browser: null`. The exported names and signatures are unchanged, and a consumer's install does not grow: every package the merged manifest names is already installed with `@robota-sdk/agent-framework`, which each of the old packages required. `@robota-sdk/agent-capability-pack`, `@robota-sdk/agent-preset`, `@robota-sdk/agent-command` and `@robota-sdk/pack-coding` no longer receive releases.

### Patch Changes

- 327999e: The contract packages are now one package, `@robota-sdk/agent-interface`, with one subpath per family: `session` (and `session/testing`), `session-mobility`, `command`, `execution`, `analytics`, `transport` (and `transport/testing`) and `tui`. Import the subpath of the family you use (`@robota-sdk/agent-interface/session`); there is no root export. `@robota-sdk/agent-core` is now an optional peer dependency: `analytics` and `tui` need nothing, and a project that imports another family installs `agent-core` itself (the SDK packages that import those families declare it). The exported names and signatures are unchanged. `@robota-sdk/agent-interface-session`, `-session-mobility`, `-command`, `-execution`, `-analytics`, `-transport` and `-tui` no longer receive releases. The SDK packages that import a contract depend on `@robota-sdk/agent-interface`.
- Updated dependencies [1f900da]
- Updated dependencies [86fc3d4]
- Updated dependencies [327999e]
- Updated dependencies [913d334]
- Updated dependencies [589df44]
- Updated dependencies [87449a3]
- Updated dependencies [16795cb]
- Updated dependencies [bf901d7]
- Updated dependencies [f377a57]
  - @robota-sdk/agent-core@3.2.3
  - @robota-sdk/agent-framework@3.2.4
  - @robota-sdk/agent-interface@3.3.0
  - @robota-sdk/agent-tools@3.3.0

## 3.2.3
### Patch Changes

- Drop dangling tracker references (deleted backlog IDs, stage labels and closed issue numbers) from shipped comments, type declarations and runtime messages, so agents reading this package are not sent after tickets that no longer exist. No behavior change.
- Updated dependencies
  - @robota-sdk/agent-capability-pack@3.2.3
  - @robota-sdk/agent-core@3.2.2
  - @robota-sdk/agent-framework@3.2.3
  - @robota-sdk/agent-interface-transport@3.2.3
  - @robota-sdk/agent-preset@3.2.3

## 3.2.2
### Patch Changes

- 8d05c9b: Allow compatible SDK dependencies to update independently.
- Updated dependencies [8d05c9b]
  - @robota-sdk/agent-capability-pack@3.2.2
  - @robota-sdk/agent-framework@3.2.2
  - @robota-sdk/agent-interface-transport@3.2.2
  - @robota-sdk/agent-preset@3.2.2

## 3.2.1
### Patch Changes

  - @robota-sdk/agent-framework@3.2.1
  - @robota-sdk/agent-capability-pack@3.2.1
  - @robota-sdk/agent-preset@3.2.1
  - @robota-sdk/agent-core@3.2.1
  - @robota-sdk/agent-interface-transport@3.2.1

## 3.2.0
### Patch Changes

- Updated dependencies [e5ce7d6]
- Updated dependencies [12ab3f5]
- Updated dependencies [ffaf7d5]
- Updated dependencies [9da9c6c]
- Updated dependencies [ad5e9fb]
  - @robota-sdk/agent-framework@3.2.0
  - @robota-sdk/agent-core@3.2.0
  - @robota-sdk/agent-capability-pack@3.2.0
  - @robota-sdk/agent-preset@3.2.0
  - @robota-sdk/agent-interface-transport@3.2.0

## 3.1.2
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.1.2
  - @robota-sdk/agent-core@3.1.2
  - @robota-sdk/agent-framework@3.1.2
  - @robota-sdk/agent-interface-transport@3.1.2
  - @robota-sdk/agent-preset@3.1.2

## 3.1.1
### Patch Changes

  - @robota-sdk/agent-framework@3.1.1
  - @robota-sdk/agent-capability-pack@3.1.1
  - @robota-sdk/agent-preset@3.1.1
  - @robota-sdk/agent-core@3.1.1
  - @robota-sdk/agent-interface-transport@3.1.1

## 3.1.0
### Minor Changes

- ee7f7ef: Make the main entries of `@robota-sdk/agent-tools`, `@robota-sdk/agent-framework`, `@robota-sdk/agent-command`, `@robota-sdk/agent-preset` and `@robota-sdk/agent-product` platform-neutral. They run unchanged in a browser, a Web Worker, Node, Deno and Bun, and no longer map `"browser": null` on `.`. Every package is now in exactly one of ARCHITECTURE.md's three platform lists; the "Not yet neutral" list is gone.

  - `@robota-sdk/agent-tools` no longer re-exports `GrepIsolationError`, `ReadByteLimitError`, `ReadCancelledError`, `createBashTool`, `createEditTool`, `createGlobTool`, `createGrepTool`, `createReadTool`, `createShellTool`, `createWriteTool` and `webFetchTool` from its main entry. They are on `@robota-sdk/agent-tools/node` only, which is where `@robota-sdk/workflows` 0.0.4 imports them.
  - The five packages build once into `dist` (not `dist/node`) and their `exports` map `import` and `require` only. A Node-only subpath keeps `"browser": null`: `./node` on `agent-tools`, `agent-framework`, `agent-command` and `agent-preset`, and `./testing` on `agent-framework`. Specifiers and the code behind them are unchanged; only a deep import of `dist/node/*` breaks.
  - `/user-local` and `executeUserLocalDirectCommand` read and write their storage root through an injected file system, as `/doctor` does through `doctorDeps`: `createUserLocalCommandModule(storageRoot, fsAsync)`, the `userLocalFileSystem` option of `createDefaultCommandModules` and the `fsAsync` option of `executeUserLocalDirectCommand`. They no longer import `NodeFileSystemAsync` themselves, and absent a file system the command is listed and answers that it is unavailable on this host; nothing is read or written.
  - `@robota-sdk/agent-cli` passes `new NodeFileSystemAsync()` from `@robota-sdk/agent-framework/node` for both, so `/user-local` and `agent user-local` behave as before.
- 7ce5e73: Add the framework host and make `host` and `cwd` required wherever the framework builds a session. The host is passed and accepted but nothing reads it yet, so behaviour is unchanged.

  - `@robota-sdk/agent-framework`: `IFrameworkHost` lists what a platform lends the framework (home directory, workspace resolver, path canonicalizer, exit flush, environment, files, git, git remotes, hook executors, background task runners, default tools, observer failure report, async scope, project mutation support). Every member is optional and an absent one means the capability is off, so `{}` is a valid host. `IAsyncScope` is the port behind `createAsyncScope`.
  - `@robota-sdk/agent-framework/node` (new, `"browser": null`) exports `createNodeFrameworkHost({ createDefaultTools })`, which fills every member for a Node process. The composition root names `createDefaultTools` from `@robota-sdk/agent-tool-defaults`; pass `() => []` for sessions with no default tier. `@robota-sdk/agent-framework/testing` exports `createTestFrameworkHost(overrides?)`, the same host with the real default tools, where an override replaces a member and an explicit `undefined` removes it.
  - `host` is required on `InteractiveSession` (both construction shapes, so on `buildRuntimeSession` and `startRuntimeHost` too), `createSession`, `createSubagentSession`, `createQuery`, `createAgentRuntime` and `createStatelessRuntime`, and on the options of `createInteractiveRuntime`, `createProgrammaticAgent`, `HeadlessInteractionChannel` and an in-process subagent runner. A missing `host` throws at construction, naming `createNodeFrameworkHost`.
  - `cwd` is required, and absolute as it already had to be, on `createSession`, `createQuery`, `createStatelessRuntime` and an injected-session `InteractiveSession`. The `process.cwd()` fallback is gone: a caller that relied on it passes `process.cwd()` itself.
  - `@robota-sdk/agent-cli`: `startCliCore` takes the host as its second argument and `runPrintMode` as its second after the product runtime; `startCli` and the headless entry build it with `createNodeFrameworkHost`. `IRunEvalDeps.host` is required unless `runFn` is given.
  - `@robota-sdk/agent-subagent-runner`: `ISubagentWorkerComposition.host` is required; the worker builds its child session on it, and the product's composition supplies it.
  - `@robota-sdk/agent-ui-terminal`: `IRenderOptions` and `ITuiInteractionChannelOptions` take `host`.
  - `@robota-sdk/agent-command`, `@robota-sdk/agent-product`: their tests and scenario scripts pass a host; no published surface changes.

### Patch Changes

- Updated dependencies [bc8de21]
- Updated dependencies [51ad6a4]
- Updated dependencies [d46727b]
- Updated dependencies [bc8de21]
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
- Updated dependencies [830d3d2]
- Updated dependencies [0a677e9]
- Updated dependencies [a8c9e25]
- Updated dependencies [5b46d43]
- Updated dependencies [fab48ad]
- Updated dependencies [a2d36ea]
- Updated dependencies [ea0e424]
- Updated dependencies [ee7f7ef]
- Updated dependencies [a2d36ea]
- Updated dependencies [0fec62f]
- Updated dependencies [7ce5e73]
- Updated dependencies [a2d36ea]
- Updated dependencies [a2d36ea]
- Updated dependencies [0fec62f]
- Updated dependencies [be32d9b]
- Updated dependencies [a2d36ea]
- Updated dependencies [a2d36ea]
- Updated dependencies [a2d36ea]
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
- Updated dependencies [6ba10ef]
  - @robota-sdk/agent-core@3.1.0
  - @robota-sdk/agent-framework@3.1.0
  - @robota-sdk/agent-preset@3.1.0
  - @robota-sdk/agent-interface-transport@3.1.0
  - @robota-sdk/agent-capability-pack@3.1.0

## 3.0.7
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-framework@3.0.7
  - @robota-sdk/agent-capability-pack@3.0.7
  - @robota-sdk/agent-preset@3.0.7
  - @robota-sdk/agent-core@3.0.7
  - @robota-sdk/agent-interface-transport@3.0.7

## 3.0.6
### Patch Changes

  - @robota-sdk/agent-framework@3.0.6
  - @robota-sdk/agent-capability-pack@3.0.6
  - @robota-sdk/agent-preset@3.0.6
  - @robota-sdk/agent-core@3.0.6
  - @robota-sdk/agent-interface-transport@3.0.6

## 3.0.5
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.5
  - @robota-sdk/agent-core@3.0.5
  - @robota-sdk/agent-framework@3.0.5
  - @robota-sdk/agent-interface-transport@3.0.5
  - @robota-sdk/agent-preset@3.0.5

## 3.0.4
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.4
  - @robota-sdk/agent-core@3.0.4
  - @robota-sdk/agent-framework@3.0.4
  - @robota-sdk/agent-interface-transport@3.0.4
  - @robota-sdk/agent-preset@3.0.4

## 3.0.3
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.3
  - @robota-sdk/agent-core@3.0.3
  - @robota-sdk/agent-framework@3.0.3
  - @robota-sdk/agent-interface-transport@3.0.3
  - @robota-sdk/agent-preset@3.0.3

## 3.0.2
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.2
  - @robota-sdk/agent-core@3.0.2
  - @robota-sdk/agent-framework@3.0.2
  - @robota-sdk/agent-interface-transport@3.0.2
  - @robota-sdk/agent-preset@3.0.2

## 3.0.1
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.1
  - @robota-sdk/agent-core@3.0.1
  - @robota-sdk/agent-framework@3.0.1
  - @robota-sdk/agent-interface-transport@3.0.1
  - @robota-sdk/agent-preset@3.0.1

## 3.0.0
### Minor Changes

- 378c585: ARCH-005 Stage S1 — the external product-composition layer. Three new published packages plus a minimal
  `agent-preset` addition:

  - **`@robota-sdk/agent-capability-pack`** (new) — the additive capability-bundle contract
    (`ICapabilityPack`) and the pure `mergeCapabilityPacks` merger (base ⊕ packs in profile order, with a
    `{ merged, rejected }` conflict channel — never a silent override). The additive analog of
    `agent-preset`; contract + pure fold, no IO.
  - **`@robota-sdk/agent-product`** (new) — the product-assembly kernel. `assembleProduct(profile)` is a pure,
    deterministic, IO-free fold over `IProductProfile` with zero product-specific branching: it resolves
    presets via a per-call instance-scoped registry, merges additive packs, and DELEGATES runtime
    construction to `agent-framework`'s `buildRuntimeSession` seam (never re-implemented). Its neutrality is
    enforced by three mechanical guards (dependency-graph neutrality, purity/no-IO, no product-name
    conditionals), coupling the amended project-structure L129 carve-out to the guards.
  - **`@robota-sdk/pack-coding`** (new) — the configured product's coding capability as one `ICapabilityPack` (the built-in
    coding tools, the `/shell` + `/editor` command modules, and the coding subagents) — the additive-axis
    proof and the configured product's first pack.
  - **`@robota-sdk/agent-preset`** — adds `createPresetRegistry`, a per-call instance-scoped resolver that
    never mutates the module-level external-preset global (consumed by `assembleProduct`).

  `agent-framework` and `agent-core` are unchanged. The CLI is not yet wired to `assembleProduct` (that is
  Stage S2).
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
- d157f4b: ARCH-008 — `configured CLI` resolves presets through the composition kernel's per-call registry, so there is one
  preset resolution path instead of two.

  - **`@robota-sdk/agent-product`** — `IProductProfile` gains two optional fields. `presetRegistry` lets a
    consumer hand in an `IPresetRegistry` it already built (`createPresetRegistry`); when present the
    assembler ADOPTS that instance instead of building a second, equivalent one, so `product.presets` is
    that very object. This is the seam for a shell that must resolve a preset BEFORE it can build its
    profile — a preset can carry the `model` and `agentName` the profile is itself constructed from, so
    "resolve, then assemble" is a real ordering constraint. `presetContext` carries the override layers
    (`cliOverrides` / `explicit`) used when resolving `defaultPresetId`, so `product.defaultPreset` is the
    caller's full resolution rather than a variant missing its overrides. R8 is unaffected: the registry is
    still instance-scoped and no module-level state is read or mutated. Both fields are optional and the
    existing `presets` + `defaultPresetId` shape behaves exactly as before.
  - **`@robota-sdk/agent-cli`** — `resolveCliPreset` is replaced by `resolveShellPreset(externalPresets,
  args, settingsPreset)`, which builds the per-call registry, resolves over it, and returns
    `{ registry, presetId, context, options }` as one value. `createSelectedProductProfile` takes that whole value,
    so the shell cannot hand the kernel a registry, id, or override context other than the ones it actually
    resolved with. `configured CLI`'s startup path no longer reads `agent-preset`'s module-global resolver; that
    registry remains only as the in-session `/preset` DISCOVERY surface, which is executed inside the
    session and has no handle on the assembled product. Both surfaces are fed by the one
    `loadExternalPresets()` call, so they cannot disagree.

  End-user `configured CLI` behavior is unchanged: the same preset resolves to the same options, external presets
  in `the configured user data directory*.json` remain visible to both `--preset <id>` and `/preset`, and the assembled
  command-module set, provider surface, tool set, subagent roster, and permission posture are untouched.
- 2d3b2c0: ARCH-027 makes product and capability-pack composition contracts exhaustive and observable. Capability
  pack merging now preserves accepted `id`/`title`/`description` metadata, rejects later duplicate pack ids
  atomically through `rejectedPacks`, and includes the contributor `packId` on every capability collision.
  `assembleProduct` projects all three result channels losslessly.

  This is a beta-line breaking contract correction: `IProductProfile.providerOverride` is removed because
  provider-name selection belongs to the shell's settings resolution, and capability rejection values now
  require `packId`.
- 90e7a10: The default background observer warning code and exported `OBSERVER_FAILURE_WARNING_CODE` value
  change from `PRODUCT_BACKGROUND_OBSERVER_FAILURE` to `BACKGROUND_OBSERVER_FAILURE`. Hosts matching
  the old warning code should match the new neutral code or provide `observerFailureWarningCode` in
  their background manager or session options. The configured CLI supplies its existing code explicitly
  across print, goal, serve, MCP, and TUI sessions.

### Patch Changes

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
- 2c612ba: Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- Updated dependencies [9c19c50]
- Updated dependencies [7b6234c]
- Updated dependencies [5307f8a]
- Updated dependencies [b462ee7]
- Updated dependencies [08a9bd6]
- Updated dependencies [37b4bd7]
- Updated dependencies [818f0c8]
- Updated dependencies [4eea54b]
- Updated dependencies [3c81769]
- Updated dependencies [724fabb]
- Updated dependencies [997f2fb]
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
- Updated dependencies [b70fa3d]
- Updated dependencies [2711ec6]
- Updated dependencies [3038eb7]
- Updated dependencies [02b7452]
- Updated dependencies [4dd45cc]
- Updated dependencies [e689c8e]
- Updated dependencies [4241fc5]
- Updated dependencies [ec5e477]
- Updated dependencies [4f49d14]
- Updated dependencies [007fd90]
- Updated dependencies [c7f9203]
- Updated dependencies [18b52cc]
- Updated dependencies [9843fe6]
- Updated dependencies [7b72344]
- Updated dependencies [6ae3f28]
- Updated dependencies [9721162]
- Updated dependencies [be0e53c]
- Updated dependencies [57f57f5]
- Updated dependencies [ba822c1]
- Updated dependencies [9721162]
- Updated dependencies [6e6b06b]
- Updated dependencies [7d77ce4]
- Updated dependencies [8bd5fac]
- Updated dependencies [57280bf]
- Updated dependencies [5033dd9]
- Updated dependencies [18c0d5c]
- Updated dependencies [dbd888d]
- Updated dependencies [1887e54]
- Updated dependencies [caaab20]
- Updated dependencies [f01868f]
- Updated dependencies [e8779c9]
- Updated dependencies [5a0ee96]
- Updated dependencies [9f46375]
- Updated dependencies [4e11579]
- Updated dependencies [41cca13]
- Updated dependencies [193a0bc]
- Updated dependencies [54e2848]
- Updated dependencies [3c1967f]
- Updated dependencies [ada3841]
- Updated dependencies [5093a30]
- Updated dependencies [5684612]
- Updated dependencies [6ee8725]
- Updated dependencies [6072e9a]
- Updated dependencies [94b2c87]
- Updated dependencies [3ab2eca]
- Updated dependencies [2e07cad]
- Updated dependencies [e8d70ac]
- Updated dependencies [2c612ba]
- Updated dependencies [66af868]
- Updated dependencies [e079992]
- Updated dependencies [7116367]
- Updated dependencies [5bb675a]
- Updated dependencies [e706b43]
- Updated dependencies [60f3965]
- Updated dependencies [115e104]
- Updated dependencies [04719a9]
- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [6f41c53]
- Updated dependencies [7d9cc66]
- Updated dependencies [378c585]
- Updated dependencies [4c5148e]
- Updated dependencies [37af5dc]
- Updated dependencies [807d161]
- Updated dependencies [fec722f]
- Updated dependencies [e82215f]
- Updated dependencies [52b7346]
- Updated dependencies [9db63ee]
- Updated dependencies [b078afa]
- Updated dependencies [2ebff01]
- Updated dependencies [9db63ee]
- Updated dependencies [2ebff01]
- Updated dependencies [2d3b2c0]
- Updated dependencies [b078afa]
- Updated dependencies [2d3b2c0]
- Updated dependencies [baa6863]
- Updated dependencies [2d3b2c0]
- Updated dependencies [2d3b2c0]
- Updated dependencies [3a8876b]
- Updated dependencies [4772067]
- Updated dependencies [7b85767]
- Updated dependencies [0f98419]
- Updated dependencies [64ba748]
- Updated dependencies [9fbab1b]
- Updated dependencies [d312755]
- Updated dependencies [a009f5b]
- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
- Updated dependencies [1e3f91a]
- Updated dependencies [4f3c075]
- Updated dependencies [7d9cc66]
- Updated dependencies [475e085]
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
- Updated dependencies [fe48835]
- Updated dependencies [7d9cc66]
- Updated dependencies [1e40b5b]
- Updated dependencies [7669851]
- Updated dependencies [bad976f]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [df02568]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [4b76cfa]
- Updated dependencies [d9bd9ec]
- Updated dependencies [8865acf]
- Updated dependencies [90e7a10]
- Updated dependencies [fcb0da3]
- Updated dependencies [07b627f]
- Updated dependencies [d0de5b2]
- Updated dependencies [9c6a8db]
- Updated dependencies [dfb9b15]
- Updated dependencies [9665c6e]
- Updated dependencies [44393be]
- Updated dependencies [c7fa299]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [5134b3b]
- Updated dependencies [dd444c1]
- Updated dependencies [1f57e7f]
- Updated dependencies [7911a7d]
- Updated dependencies [833afe1]
- Updated dependencies [d6b9404]
- Updated dependencies [7863b16]
- Updated dependencies [fde558e]
- Updated dependencies [db5c439]
- Updated dependencies [7d9cc66]
- Updated dependencies [62663ae]
- Updated dependencies [4a01a87]
- Updated dependencies [cbee54e]
- Updated dependencies [23a30cd]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [5c5ff23]
- Updated dependencies [9814afc]
- Updated dependencies [7d9cc66]
- Updated dependencies [02053ec]
- Updated dependencies [242a644]
  - @robota-sdk/agent-framework@3.0.0
  - @robota-sdk/agent-core@3.0.0
  - @robota-sdk/agent-interface-transport@3.0.0
  - @robota-sdk/agent-capability-pack@3.0.0
  - @robota-sdk/agent-preset@3.0.0

## 3.0.0-beta.106
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.0-beta.106
  - @robota-sdk/agent-core@3.0.0-beta.106
  - @robota-sdk/agent-framework@3.0.0-beta.106
  - @robota-sdk/agent-interface-transport@3.0.0-beta.106
  - @robota-sdk/agent-preset@3.0.0-beta.106

## 3.0.0-beta.105
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.0-beta.105
  - @robota-sdk/agent-core@3.0.0-beta.105
  - @robota-sdk/agent-framework@3.0.0-beta.105
  - @robota-sdk/agent-interface-transport@3.0.0-beta.105
  - @robota-sdk/agent-preset@3.0.0-beta.105

## 3.0.0-beta.104
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.0-beta.104
  - @robota-sdk/agent-core@3.0.0-beta.104
  - @robota-sdk/agent-framework@3.0.0-beta.104
  - @robota-sdk/agent-interface-transport@3.0.0-beta.104
  - @robota-sdk/agent-preset@3.0.0-beta.104

## 3.0.0-beta.103
### Patch Changes

- Updated dependencies [6f41c53]
  - @robota-sdk/agent-core@3.0.0-beta.103
  - @robota-sdk/agent-capability-pack@3.0.0-beta.103
  - @robota-sdk/agent-framework@3.0.0-beta.103
  - @robota-sdk/agent-interface-transport@3.0.0-beta.103
  - @robota-sdk/agent-preset@3.0.0-beta.103

## 3.0.0-beta.102
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.0-beta.102
  - @robota-sdk/agent-core@3.0.0-beta.102
  - @robota-sdk/agent-framework@3.0.0-beta.102
  - @robota-sdk/agent-interface-transport@3.0.0-beta.102
  - @robota-sdk/agent-preset@3.0.0-beta.102

## 3.0.0-beta.101
### Patch Changes

- Updated dependencies [62663ae]
  - @robota-sdk/agent-core@3.0.0-beta.101
  - @robota-sdk/agent-framework@3.0.0-beta.101
  - @robota-sdk/agent-capability-pack@3.0.0-beta.101
  - @robota-sdk/agent-interface-transport@3.0.0-beta.101
  - @robota-sdk/agent-preset@3.0.0-beta.101

## 3.0.0-beta.100
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.0-beta.100
  - @robota-sdk/agent-core@3.0.0-beta.100
  - @robota-sdk/agent-framework@3.0.0-beta.100
  - @robota-sdk/agent-interface-transport@3.0.0-beta.100
  - @robota-sdk/agent-preset@3.0.0-beta.100

## 3.0.0-beta.99
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.0-beta.99
  - @robota-sdk/agent-core@3.0.0-beta.99
  - @robota-sdk/agent-framework@3.0.0-beta.99
  - @robota-sdk/agent-interface-transport@3.0.0-beta.99
  - @robota-sdk/agent-preset@3.0.0-beta.99

## 3.0.0-beta.98
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.0-beta.98
  - @robota-sdk/agent-core@3.0.0-beta.98
  - @robota-sdk/agent-framework@3.0.0-beta.98
  - @robota-sdk/agent-interface-transport@3.0.0-beta.98
  - @robota-sdk/agent-preset@3.0.0-beta.98

## 3.0.0-beta.97
### Patch Changes

- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
- Updated dependencies [7911a7d]
- Updated dependencies [23a30cd]
  - @robota-sdk/agent-core@3.0.0-beta.97
  - @robota-sdk/agent-framework@3.0.0-beta.97
  - @robota-sdk/agent-capability-pack@3.0.0-beta.97
  - @robota-sdk/agent-interface-transport@3.0.0-beta.97
  - @robota-sdk/agent-preset@3.0.0-beta.97

## 3.0.0-beta.96
### Patch Changes

  - @robota-sdk/agent-capability-pack@3.0.0-beta.96
  - @robota-sdk/agent-core@3.0.0-beta.96
  - @robota-sdk/agent-framework@3.0.0-beta.96
  - @robota-sdk/agent-interface-transport@3.0.0-beta.96
  - @robota-sdk/agent-preset@3.0.0-beta.96

## 3.0.0-beta.95
### Patch Changes

- Updated dependencies [60f3965]
- Updated dependencies [115e104]
- Updated dependencies [04719a9]
- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [02053ec]
  - @robota-sdk/agent-framework@3.0.0-beta.95
  - @robota-sdk/agent-core@3.0.0-beta.95
  - @robota-sdk/agent-capability-pack@3.0.0-beta.95
  - @robota-sdk/agent-preset@3.0.0-beta.95
  - @robota-sdk/agent-interface-transport@3.0.0-beta.95

## 3.0.0-beta.94
### Patch Changes

- Updated dependencies [e079992]
- Updated dependencies [e706b43]
  - @robota-sdk/agent-framework@3.0.0-beta.94
  - @robota-sdk/agent-capability-pack@3.0.0-beta.94
  - @robota-sdk/agent-preset@3.0.0-beta.94
  - @robota-sdk/agent-core@3.0.0-beta.94
  - @robota-sdk/agent-interface-transport@3.0.0-beta.94

## 3.0.0-beta.93
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.93
  - @robota-sdk/agent-framework@3.0.0-beta.93
  - @robota-sdk/agent-capability-pack@3.0.0-beta.93
  - @robota-sdk/agent-interface-transport@3.0.0-beta.93
  - @robota-sdk/agent-preset@3.0.0-beta.93

## 3.0.0-beta.92
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.92
  - @robota-sdk/agent-framework@3.0.0-beta.92
  - @robota-sdk/agent-capability-pack@3.0.0-beta.92
  - @robota-sdk/agent-interface-transport@3.0.0-beta.92
  - @robota-sdk/agent-preset@3.0.0-beta.92

## 3.0.0-beta.91
### Patch Changes

- Updated dependencies [bad976f]
  - @robota-sdk/agent-framework@3.0.0-beta.91
  - @robota-sdk/agent-capability-pack@3.0.0-beta.91
  - @robota-sdk/agent-preset@3.0.0-beta.91
  - @robota-sdk/agent-core@3.0.0-beta.91
  - @robota-sdk/agent-interface-transport@3.0.0-beta.91

## 3.0.0-beta.90
### Patch Changes

- Updated dependencies [7116367]
- Updated dependencies [5bb675a]
  - @robota-sdk/agent-framework@3.0.0-beta.90
  - @robota-sdk/agent-capability-pack@3.0.0-beta.90
  - @robota-sdk/agent-preset@3.0.0-beta.90
  - @robota-sdk/agent-core@3.0.0-beta.90
  - @robota-sdk/agent-interface-transport@3.0.0-beta.90

## 3.0.0-beta.89
### Patch Changes

  - @robota-sdk/agent-framework@3.0.0-beta.89
  - @robota-sdk/agent-capability-pack@3.0.0-beta.89
  - @robota-sdk/agent-core@3.0.0-beta.89
  - @robota-sdk/agent-interface-transport@3.0.0-beta.89
  - @robota-sdk/agent-preset@3.0.0-beta.89

## 3.0.0-beta.88

### Patch Changes

- @robota-sdk/agent-framework@3.0.0-beta.88
- @robota-sdk/agent-capability-pack@3.0.0-beta.88
- @robota-sdk/agent-preset@3.0.0-beta.88
- @robota-sdk/agent-core@3.0.0-beta.88
- @robota-sdk/agent-interface-transport@3.0.0-beta.88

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
  - @robota-sdk/agent-capability-pack@3.0.0-beta.87
  - @robota-sdk/agent-core@3.0.0-beta.87
  - @robota-sdk/agent-framework@3.0.0-beta.87
  - @robota-sdk/agent-interface-transport@3.0.0-beta.87
  - @robota-sdk/agent-preset@3.0.0-beta.87

## 3.0.0-beta.86

### Patch Changes

- @robota-sdk/agent-capability-pack@3.0.0-beta.86
- @robota-sdk/agent-core@3.0.0-beta.86
- @robota-sdk/agent-framework@3.0.0-beta.86
- @robota-sdk/agent-interface-transport@3.0.0-beta.86
- @robota-sdk/agent-preset@3.0.0-beta.86

## 3.0.0-beta.85

### Patch Changes

- Updated dependencies [4e11579]
- Updated dependencies [41cca13]
- Updated dependencies [193a0bc]
- Updated dependencies [54e2848]
- Updated dependencies [3c1967f]
- Updated dependencies [ada3841]
- Updated dependencies [5093a30]
- Updated dependencies [5684612]
- Updated dependencies [6ee8725]
- Updated dependencies [6072e9a]
- Updated dependencies [94b2c87]
- Updated dependencies [3ab2eca]
- Updated dependencies [2e07cad]
  - @robota-sdk/agent-framework@3.0.0-beta.85
  - @robota-sdk/agent-core@3.0.0-beta.85
  - @robota-sdk/agent-preset@3.0.0-beta.85
  - @robota-sdk/agent-capability-pack@3.0.0-beta.85
  - @robota-sdk/agent-interface-transport@3.0.0-beta.85

## 3.0.0-beta.84

### Patch Changes

- Updated dependencies [9f46375]
- Updated dependencies [e8d70ac]
- Updated dependencies [9c6a8db]
  - @robota-sdk/agent-core@3.0.0-beta.84
  - @robota-sdk/agent-framework@3.0.0-beta.84
  - @robota-sdk/agent-capability-pack@3.0.0-beta.84
  - @robota-sdk/agent-interface-transport@3.0.0-beta.84
  - @robota-sdk/agent-preset@3.0.0-beta.84

## 3.0.0-beta.83

### Patch Changes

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
- Updated dependencies [3c81769]
- Updated dependencies [724fabb]
- Updated dependencies [997f2fb]
- Updated dependencies [bfe8ed5]
- Updated dependencies [e689c8e]
- Updated dependencies [4241fc5]
- Updated dependencies [4f49d14]
- Updated dependencies [7b72344]
- Updated dependencies [6ae3f28]
- Updated dependencies [9721162]
- Updated dependencies [be0e53c]
- Updated dependencies [57f57f5]
- Updated dependencies [ba822c1]
- Updated dependencies [9721162]
- Updated dependencies [6e6b06b]
- Updated dependencies [7d77ce4]
- Updated dependencies [8bd5fac]
- Updated dependencies [57280bf]
- Updated dependencies [5033dd9]
- Updated dependencies [18c0d5c]
- Updated dependencies [dbd888d]
- Updated dependencies [1887e54]
- Updated dependencies [caaab20]
- Updated dependencies [f01868f]
- Updated dependencies [e8779c9]
- Updated dependencies [5a0ee96]
  - @robota-sdk/agent-framework@3.0.0-beta.83
  - @robota-sdk/agent-interface-transport@3.0.0-beta.83
  - @robota-sdk/agent-core@3.0.0-beta.83
  - @robota-sdk/agent-capability-pack@3.0.0-beta.83
  - @robota-sdk/agent-preset@3.0.0-beta.83

## 3.0.0-beta.82

### Patch Changes

- Updated dependencies [c7f9203]
  - @robota-sdk/agent-core@3.0.0-beta.82
  - @robota-sdk/agent-framework@3.0.0-beta.82
  - @robota-sdk/agent-capability-pack@3.0.0-beta.82
  - @robota-sdk/agent-interface-transport@3.0.0-beta.82
  - @robota-sdk/agent-preset@3.0.0-beta.82

## 3.0.0-beta.81

### Patch Changes

- Updated dependencies [3038eb7]
- Updated dependencies [02b7452]
- Updated dependencies [ec5e477]
- Updated dependencies [007fd90]
- Updated dependencies [18b52cc]
- Updated dependencies [9843fe6]
  - @robota-sdk/agent-core@3.0.0-beta.81
  - @robota-sdk/agent-framework@3.0.0-beta.81
  - @robota-sdk/agent-capability-pack@3.0.0-beta.81
  - @robota-sdk/agent-interface-transport@3.0.0-beta.81
  - @robota-sdk/agent-preset@3.0.0-beta.81

## 3.0.0-beta.80

### Minor Changes

- 378c585: ARCH-005 Stage S1 — the external product-composition layer. Three new published packages plus a minimal
  `agent-preset` addition:

  - **`@robota-sdk/agent-capability-pack`** (new) — the additive capability-bundle contract
    (`ICapabilityPack`) and the pure `mergeCapabilityPacks` merger (base ⊕ packs in profile order, with a
    `{ merged, rejected }` conflict channel — never a silent override). The additive analog of
    `agent-preset`; contract + pure fold, no IO.
  - **`@robota-sdk/agent-product`** (new) — the product-assembly kernel. `assembleProduct(profile)` is a pure,
    deterministic, IO-free fold over `IProductProfile` with zero product-specific branching: it resolves
    presets via a per-call instance-scoped registry, merges additive packs, and DELEGATES runtime
    construction to `agent-framework`'s `buildRuntimeSession` seam (never re-implemented). Its neutrality is
    enforced by three mechanical guards (dependency-graph neutrality, purity/no-IO, no product-name
    conditionals), coupling the amended project-structure L129 carve-out to the guards.
  - **`@robota-sdk/pack-coding`** (new) — __PRODUCT_DISPLAY_NAME__'s coding capability as one `ICapabilityPack` (the built-in
    coding tools, the `/shell` + `/editor` command modules, and the coding subagents) — the additive-axis
    proof and __PRODUCT_DISPLAY_NAME__'s first pack.
  - **`@robota-sdk/agent-preset`** — adds `createPresetRegistry`, a per-call instance-scoped resolver that
    never mutates the module-level external-preset global (consumed by `assembleProduct`).

  `agent-framework` and `agent-core` are unchanged. The CLI is not yet wired to `assembleProduct` (that is
  Stage S2).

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

- d157f4b: ARCH-008 — `__PRODUCT_CLI_NAME__` resolves presets through the composition kernel's per-call registry, so there is one
  preset resolution path instead of two.

  - **`@robota-sdk/agent-product`** — `IProductProfile` gains two optional fields. `presetRegistry` lets a
    consumer hand in an `IPresetRegistry` it already built (`createPresetRegistry`); when present the
    assembler ADOPTS that instance instead of building a second, equivalent one, so `product.presets` is
    that very object. This is the seam for a shell that must resolve a preset BEFORE it can build its
    profile — a preset can carry the `model` and `agentName` the profile is itself constructed from, so
    "resolve, then assemble" is a real ordering constraint. `presetContext` carries the override layers
    (`cliOverrides` / `explicit`) used when resolving `defaultPresetId`, so `product.defaultPreset` is the
    caller's full resolution rather than a variant missing its overrides. R8 is unaffected: the registry is
    still instance-scoped and no module-level state is read or mutated. Both fields are optional and the
    existing `presets` + `defaultPresetId` shape behaves exactly as before.
  - **`@robota-sdk/agent-cli`** — `resolveCliPreset` is replaced by `resolveShellPreset(externalPresets,
args, settingsPreset)`, which builds the per-call registry, resolves over it, and returns
    `{ registry, presetId, context, options }` as one value. `createSelectedProductProfile` takes that whole value,
    so the shell cannot hand the kernel a registry, id, or override context other than the ones it actually
    resolved with. `__PRODUCT_CLI_NAME__`'s startup path no longer reads `agent-preset`'s module-global resolver; that
    registry remains only as the in-session `/preset` DISCOVERY surface, which is executed inside the
    session and has no handle on the assembled product. Both surfaces are fed by the one
    `loadExternalPresets()` call, so they cannot disagree.

  End-user `__PRODUCT_CLI_NAME__` behavior is unchanged: the same preset resolves to the same options, external presets
  in `$PRODUCT_USER_STATE_DIR/presets/*.json` remain visible to both `--preset <id>` and `/preset`, and the assembled
  command-module set, provider surface, tool set, subagent roster, and permission posture are untouched.

- 2d3b2c0: ARCH-027 makes product and capability-pack composition contracts exhaustive and observable. Capability
  pack merging now preserves accepted `id`/`title`/`description` metadata, rejects later duplicate pack ids
  atomically through `rejectedPacks`, and includes the contributor `packId` on every capability collision.
  `assembleProduct` projects all three result channels losslessly.

  This is a beta-line breaking contract correction: `IProductProfile.providerOverride` is removed because
  provider-name selection belongs to the shell's settings resolution, and capability rejection values now
  require `packId`.

- 90e7a10: The default background observer warning code and exported `OBSERVER_FAILURE_WARNING_CODE` value
  change from `PRODUCT_BACKGROUND_OBSERVER_FAILURE` to `BACKGROUND_OBSERVER_FAILURE`. Hosts matching
  the old warning code should match the new neutral code or provide `observerFailureWarningCode` in
  their background manager or session options. The __PRODUCT_DISPLAY_NAME__ CLI supplies its existing code explicitly
  across print, goal, serve, MCP, and TUI sessions.

### Patch Changes

- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- Updated dependencies [9c19c50]
- Updated dependencies [7b6234c]
- Updated dependencies [5307f8a]
- Updated dependencies [b462ee7]
- Updated dependencies [08a9bd6]
- Updated dependencies [37b4bd7]
- Updated dependencies [818f0c8]
- Updated dependencies [4eea54b]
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
- Updated dependencies [b70fa3d]
- Updated dependencies [2711ec6]
- Updated dependencies [4dd45cc]
- Updated dependencies [378c585]
- Updated dependencies [4c5148e]
- Updated dependencies [37af5dc]
- Updated dependencies [807d161]
- Updated dependencies [fec722f]
- Updated dependencies [e82215f]
- Updated dependencies [52b7346]
- Updated dependencies [9db63ee]
- Updated dependencies [b078afa]
- Updated dependencies [2ebff01]
- Updated dependencies [9db63ee]
- Updated dependencies [2ebff01]
- Updated dependencies [2d3b2c0]
- Updated dependencies [b078afa]
- Updated dependencies [2d3b2c0]
- Updated dependencies [baa6863]
- Updated dependencies [2d3b2c0]
- Updated dependencies [2d3b2c0]
- Updated dependencies [3a8876b]
- Updated dependencies [4772067]
- Updated dependencies [7b85767]
- Updated dependencies [0f98419]
- Updated dependencies [64ba748]
- Updated dependencies [9fbab1b]
- Updated dependencies [d312755]
- Updated dependencies [a009f5b]
- Updated dependencies [1e3f91a]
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
- Updated dependencies [bed26ea]
- Updated dependencies [fe48835]
- Updated dependencies [1e40b5b]
- Updated dependencies [7669851]
- Updated dependencies [4b76cfa]
- Updated dependencies [d9bd9ec]
- Updated dependencies [8865acf]
- Updated dependencies [90e7a10]
- Updated dependencies [fcb0da3]
- Updated dependencies [07b627f]
- Updated dependencies [d0de5b2]
- Updated dependencies [9665c6e]
- Updated dependencies [44393be]
- Updated dependencies [c7fa299]
- Updated dependencies [5134b3b]
- Updated dependencies [dd444c1]
- Updated dependencies [1f57e7f]
- Updated dependencies [833afe1]
- Updated dependencies [d6b9404]
- Updated dependencies [7863b16]
- Updated dependencies [fde558e]
- Updated dependencies [db5c439]
- Updated dependencies [4a01a87]
- Updated dependencies [cbee54e]
- Updated dependencies [5c5ff23]
- Updated dependencies [9814afc]
- Updated dependencies [242a644]
  - @robota-sdk/agent-framework@3.0.0-beta.80
  - @robota-sdk/agent-core@3.0.0-beta.80
  - @robota-sdk/agent-interface-transport@3.0.0-beta.80
  - @robota-sdk/agent-capability-pack@3.0.0-beta.80
  - @robota-sdk/agent-preset@3.0.0-beta.80
