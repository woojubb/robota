# @robota-sdk/agent-interface

## 3.9.0
### Minor Changes

- Share session error codes across clients and hosts. Generate safe IDs with `createSessionId` from the session package and reuse its Node record handling.

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.9.0

## 3.8.1
### Patch Changes

- Updated dependencies [de81413]
  - @robota-sdk/agent-core@3.8.0

## 3.8.0
### Minor Changes

- b279f8c: Report the current turn or waiting state of live workspace conversations to drivers. Keep the question private to drivers attached to its session, including those who joined after it opened.

## 3.7.0
### Minor Changes

- 0cd8c5a: The hand-off contract says what a hand-off does with calls in flight: they refuse it with `in-flight-work`, and an offer's `inventory` has no entry for them. The comment on `IHandoffStateItem` said they were classified there like the working directory or running subprocesses. The code already refused them; no type and no behavior changed.
- 496b355: An SDK package installs the other `@robota-sdk` packages it needs at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.
  
  None of them is left to install as a peer: `agent-interface`, `agent-mcp` and `agent-tools` bring `agent-core`, `agent-roundtable-robota` brings `agent-core` and `agent-session`, and `agent-transport` brings `agent-keyring` and `agent-remote-pairing`.
  
  An application that names several SDK packages itself takes versions that agree on every SDK package they share, as the latest versions of all of them do, and saves them exactly. When the versions are mixed, a second copy of a package is installed, which `npm ls` shows.

### Patch Changes

- Updated dependencies [2b4fc6c]
- Updated dependencies [b8621df]
- Updated dependencies [a2bbe73]
- Updated dependencies [e68a562]
- Updated dependencies [71498bc]
- Updated dependencies [cee8b0a]
- Updated dependencies [1d1cc45]
- Updated dependencies [391d531]
- Updated dependencies [1f88133]
- Updated dependencies [2fa3f94]
  - @robota-sdk/agent-core@3.7.0

## 3.6.0
### Minor Changes

- c9c8693: The session store contract states a lease as two holders of one writer marker: the lender holds it, the process given the nonce claims the id by holding it too, and `ISessionLease.end()` lets the lender's hold go without taking the id from a borrower that still runs. No type changed.

## 3.5.1
### Patch Changes

- 9b40ce9: A goal's verification and pull request no longer use git settings the agent changed. git runs programs its settings name, such as a clean filter, and the host runs git outside the sandbox. The settings the repository, and each one inside it, had when the goal started are saved with the goal as digests. When one was added, changed or removed, the goal does not end satisfied, nothing is pushed, and the message names the setting. A goal that is continued later is held to the same settings. Common settings that name neither a program nor a place, such as `user.name` or `pull.rebase`, may change, and so may the person's own settings outside the repository. The host runs no hook of the repository. A goal with requirements now needs git 2.26 or newer. A host with its own `IGoalCheckPort` has to follow its contract: `readSource(signal, settings?)` always returns a reading, without `source` where there is no repository or no commit yet. The reading's own `settings` are the ones it was read with; the `settings` passed in are the ones the goal started with, and `readSource` throws, before git uses them, when the repository's are no longer those.
- 03307e9: An autonomous goal turn counts as progress only when a tool call other than the goal report started. A turn whose calls were all refused (by a permission rule or a hook, unknown tool, invalid arguments or skipped) now counts toward the no-progress limit, so a goal stops with `no-progress` instead of running to its iteration limit. A call that started and then failed (a timeout, a signal, an error it reported or threw, or a body that completed with no result) is still progress. `IToolSummary.outcome` gains `'failed'` for such a call: `'executed'` is a call that succeeded, `'not-executed'` one that never started. Only a report that succeeded can satisfy a goal.

## 3.5.0
### Minor Changes

- afeec4f: A goal can carry requirements: `setGoal(objective, { requirements: { checks, commit } })`. When the agent reports the goal satisfied, the host runs the checks as the session's own shell commands run, on one unchanged source, and only a pass ends the goal; a failure goes back to the agent as the next iteration. The goal state keeps the requirements, the starting source and the latest verification.
  
  Headless goal runs report one result that is a success only for a satisfied goal: an interrupted, refused or failed run no longer hangs or exits 0, JSON output is JSON only and carries the goal state and the last reply, `continueGoal` goes on with an unfinished goal, and `onEnded` lets a product add to the result. A turn left from an earlier goal no longer advances a new one, and how a goal ended stays in the record when its session is resumed.
  
  `buildGoalStartPrompt` takes the goal instead of its objective. The unused `planSelfHostingVerification` and `transitionSelfHostingLoop` are removed.

### Patch Changes

- bd7faba: Require a successful tool execution receipt before a goal completion report can satisfy a goal, including when providers reuse tool call IDs across rounds.

## 3.4.0
### Minor Changes

- be9b990: A delegated run reports its spend to its parent. The agent background-task result gains `spendByModel`, the run's settled provider calls folded by the model that answered with core's fold. The in-process runner and the child-process worker collect their session's calls through `onProviderCall` (now accepted by `createSubagentSession`), and the parent records the child's usage observation with one share per model and the folded cost, so a child's billed calls stay billed and its unpriced calls are counted as calls instead of one unpriced run. The framework exports `createChildSpendCollector` and `createSubagentSession` accepts `onProviderCall`. The session record decoder accepts the new result member.
- 403330d: A context state can say that no window is known. `IContextWindowState.maxTokens`, `usedPercentage` and `remainingPercentage` become optional and are stated together or not at all; `IUsageSnapshot.contextMaxTokens` and `contextUsedPercentage` likewise, and the wire compaction event's `beforeUsedPercentage` and `afterUsedPercentage` are optional. Readers of these members must handle their absence. The session log codec and the personal-usage decoder accept the share all present or all absent and report anything else. A side request and a source-attributed usage summary no longer record a zero maximum, and `/context`, `/compact`, the terminal status bar and usage summary, and the web status control print the used tokens alone when there is no maximum.
- 6421668: A cost and a call's usage are each one value in the record contracts. `TUsageCost` (a status of `billed`, `estimated` or `unknown`, the amount in whole micro-USD, and how many parts were left unpriced) replaces `costStatus` and `costUsd` on `IUsageSnapshot` and `IUsageModelShare`, and `costUsd`, `costStatus`, `costExact` and `unpricedTurns` on the per-source report and the personal-usage totals and dimensions. `IProviderCallTraceEntry` carries `usage` (`TUsageCallUsage`) and `cost` in place of `usageProvenance`, the token counts, `billedCostUsd` and `estimatedCostUsd`. A turn's cost is the fold of its calls' costs: the sum of the priced calls with the number left out, no longer withheld when one call is unpriced, and `billed` when every priced call was billed. The analytics reducers read every stored cost and usage through core's readers, so a malformed stored cost is an unknown one in each of them, and they print the status beside the amount. Provider-call spans carry `agent.cost.status` and the billed or estimated amount, the same live and stored, in place of `agent.cost.provenance`. The personal-usage dashboard no longer shows a sub-cent total as zero. Core's `readCallUsage` never upgrades a stored value that says `partial`.
- 409f7ae: A usage observation is the only stored usage record. A turn, each call a session makes beside its turns (a title, advice, a permission verdict, a compaction) and each child run is one observation, named by its source; the session no longer writes `usage-summary`. `IUsageSource.scope` `side` replaces `tool`, `IUsageSnapshot.source` is removed, `IUsageObservation.turnId` is optional (present for a turn and for a unit that ran inside one), and `IPersonalUsageCoverage.invalidObservations` replaces `legacyObservations`. A stored usage entry that does not decode, or is in a shape the session no longer writes, is counted as invalid and adds nothing; it is never read through a second path. `agent-session-analytics` reads usage through `decodeUsageObservation` and `decodeProviderCallTrace`, takes a turn's observation as the timeline boundary, and no longer matches a turn's observation to a summary by content. `agent-framework` removes `getSessionUsage`, `ISessionUsageRecord` and the session role's `getSessionTokenUsage` (and `agent-session` its `getSessionTokenUsage`), adds `onProviderCall` to the interactive session options for a host that meters, and adds `getFullHistory` to the command host's session access. `/cost` composes the per-source usage reducer over the session's recorded history, so it and the usage report give the same totals, lists a side call under its own source, and says how many parts could not be priced; `agent-product` now depends on `agent-session-analytics`. The terminal prints one usage line per turn from its observation and none for a side call, and the usage dashboard says how many usage records could not be read.
- 62de6ba: The session status snapshot carries `capabilities`, what the session's provider lets the host do, read from the live provider each time. The member is required: the wire decoder refuses a `session_status` frame without it or with it malformed, so a newer client cannot attach to an older daemon.

### Patch Changes

- 0253725: The model list leaves out a model its catalog marks unavailable and carries a preview or deprecated lifecycle on the offered model. The `/model` picker and listing and the web model menus show it as a tag after the label. The profile's own configured model always stays listed.
- 0021fbf: The session store contract gains an optional durable save. It returns only once the record and the place it lives in are flushed, and throws when that cannot be confirmed; stores that cannot flush omit it.

## 3.3.5
### Patch Changes

- 56e764d: Record charges from the official OpenRouter Chat Completions endpoint once per request, including streamed turns and non-streamed session titles. Provider-call traces and usage exports distinguish reported billing from list-price estimates, including verified zero charges.

## 3.3.4
### Patch Changes

- c9d727e: Costs now price prompt-cache reads and writes at the rates each provider registers, and a part of the prompt with no declared cache rate bills at the input rate. Usage carries the cache write count beside the read count through the provider call, the session observation and the persisted trace. Gemini usage now counts thinking tokens as output, so those calls are priced instead of rejected, and reports cached prompt tokens as cache reads. These packages ship together.

## 3.3.3
### Patch Changes

- 816a38c: A session can announce that text in its conversation was redacted in place, so every surface re-reads its transcript.

## 3.3.2
### Patch Changes

- 21d52f7: A session now stores the sections its system prompt was composed from, beside the prompt: each section's id, source and rendered length, in prompt order, plus a digest of the product's own harness text (`none` when a run carries none). `/context prompt` lists them with their sizes and `/context prompt <section-id>` prints one exactly as the model receives it. A prompt a caller supplied whole has no known composition and is reported as such, and a fork inherits its parent's sections with the prompt.
  
  Breaking for code that wires a session by hand: the rebuilder returned from session assembly now returns `{ message, manifest }` instead of a string, `Session.updateSystemMessage` takes the manifest of the message it replaces (omit it and the session reports none), and `ICommandSessionRuntime` gains `getSystemMessage` and `getSystemPromptManifest`. The `careful-reviewer` preset no longer documents a verification loop that never existed; its `selfVerification` is a prompt directive.

## 3.3.1
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.

## 3.3.0
### Minor Changes

- 327999e: The contract packages are now one package, `@robota-sdk/agent-interface`, with one subpath per family: `session` (and `session/testing`), `session-mobility`, `command`, `execution`, `analytics`, `transport` (and `transport/testing`) and `tui`. Import the subpath of the family you use (`@robota-sdk/agent-interface/session`); there is no root export. `@robota-sdk/agent-core` is now an optional peer dependency: `analytics` and `tui` need nothing, and a project that imports another family installs `agent-core` itself (the SDK packages that import those families declare it). The exported names and signatures are unchanged. `@robota-sdk/agent-interface-session`, `-session-mobility`, `-command`, `-execution`, `-analytics`, `-transport` and `-tui` no longer receive releases. The SDK packages that import a contract depend on `@robota-sdk/agent-interface`.
