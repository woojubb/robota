# @robota-sdk/agent-roundtable

## 3.5.0
### Minor Changes

- Use the participant entry for shared turn rendering, quoting and ordered deltas independently of the scheduler. Test stores with simulated process interruption through the testing entry.

## 3.4.1
### Patch Changes

- ddf842e: `FileConversationStore` no longer removes scratch files (`.tmp-…`) when it opens a conversation. It took a scratch file for abandoned when no process with the id in its name ran, which is also how a live writer in another container of the host looks, and that writer's commit or claim then failed. A scratch file a killed writer left now stays beside the records; it is never read.

## 3.4.0
### Minor Changes

- a0779ff: Money is counted in micros: `micros` replaces `minorUnits`, an integer count of millionths of one unit of a named currency. The usage summary counts calls a pricing policy could not price in `unpricedCalls`, and its `cost` excludes them. Conversations saved by an earlier build stop loading.
- 883d1bd: A usage report can carry `charge`, the amount its reporter attests the call was charged. It is stored on the settled record and validated on load, and `PricePolicy.cost` decides whether it is the call's stored cost.

## 3.3.0
### Minor Changes

- b00bd8f: A roundtable can carry a token or cost `budget` that covers the whole conversation and is saved with it. A call is admitted only while the `bound` it declares (`{ inputTokens, maxOutputTokens }`) fits beside what is already spent or reserved, a call that was never fully reported keeps its bound counted, and a spent budget ends the run `limited` with reason `'budget'` and rejects admission with the new `budget-limit` error. A host settles such a call with `reconcileUsage`, which a participant cannot reach. Every agent factory and the selector must declare `modelCalls` as `'none'` or the new `'enforced'`; an `estimated` budget takes an `estimator` for calls that declare no bound. The stored conversation schema gains the budget and each usage record's reservation, so conversations saved by earlier versions cannot be loaded.
- 4c10293: A host can pass a `contextPolicy` to a roundtable to defer messages or consume them into a summary instead of offering every unseen message, and the policy's reference is saved with the conversation, so `loadRoundtable` resolves it through the new `registry.resolveContextPolicy` and refuses a missing or different one before any session opens.
- e221ebc: `recovery: 'durable'` is now supported. It requires a store that declares `durability: 'durable'`, agent factories that declare `recovery: 'reconcilable'` with `reconcile`, continuation and checkpoint versions, and a reconcilable selector with a version reference; the built-in round-robin selector is both reconcilable and `idempotentDecision`. All of this is checked in `invalid-config` before the store, the registry or any session is touched, and a saved durable conversation is refused by `loadRoundtable` with a store that is not durable. After a restart the first `run()` reconciles under the claim in one commit: each interrupted member's factory answers with `AttemptRecovery` (`not-started`, `resume`, `settled` or `uncertain`) and a `CallSettlement` for every reserved call. A call proven never dispatched is refunded exactly, an effect started without a result parks a `reconciliation` request and is never attempted again until the host settles it, and an unusable answer rejects with `recovery-required` and commits nothing. A resumed attempt keeps its attempt id under the new member status `recovering`.
- 1b2c8b6: `@robota-sdk/agent-roundtable/testing` adds `runDurableConversationStoreConformance`, which runs the conversation store conformance cases and then checks across restarts that a store declaring `durability: 'durable'` keeps committed envelopes, operation receipts and fences, and leaves no trace of rejected writes.
- 0252ad0: Add `@robota-sdk/agent-roundtable/node` with `FileConversationStore`, a durable `ConversationStore` over a local directory for one host. Each commit is an immutable revision file published create-only, claims are numbered generations published the same way (the highest wins, so no lock is needed), every file read is validated, and a damaged file throws `FileStoreCorruptionError` instead of being repaired. It passes both the backend and the durable conformance suites and is checked against real process kills. The package root stays platform-neutral and dependency-free.
- 8aa2e4b: A usage record can now be stored with the outcome `not-dispatched`, written only by recovery for a call it proved never reached the provider: it charges nothing, so exactly what admission set aside is released, while the call still counts against call limits. `CallSettlement` (`not-dispatched`, `settled` with the journal's final report, or `uncertain`, which keeps the bound counted) is applied once per reserved call, for the principal and attempt it belongs to; an answer naming a call that is already settled, by recovery or by a report, is refused with the new `call-settled` error. `UsageSummary` gains `notDispatchedCalls`, and `UsageRecord.outcome` is typed `StoredUsageOutcome`; a participant still cannot report `not-dispatched`.
- 5aa99c6: A durable conversation reconciles a stop inside a living process (a run time limit, a caller's signal, `dispose()`, a spent allowance) the way it reconciles a process death. A member that had entered its runtime stays `running` under its own attempt id, its session is discarded, and the next `run()` reconciles it from the participant's journal, so an effect that completed before the stop is not run again; a member that never entered its runtime is dispatched again as before. An interrupted selection in a durable conversation answers its reserved calls as unknown (kept counted until the host reconciles them) and is asked again. A conversation that is not durable behaves as before: a completed effect can run again after a cancel or a timeout.
  
  `sessionParticipant` with a recovery journal seals each attempt's journal: its Session writes nothing from the moment the run is stopped, and once the turn settles or the session is released the attempt refuses appends and effect-call claims with the new `attempt-sealed` participant error, while reads stay open for reconciliation. A turn the Session finished before a stop was observed is journaled and returned instead of being discarded.
- 6dd87cb: `TurnServices` gains `admitToolEffect({ callId, toolName, tokens })`, so a participant can declare a paid tool effect before it starts and have it admitted against the conversation budget. A tool effect is recorded as a ledger record of `kind: 'tool-effect'` (provider `'tool'`, the tool name as the model, a bound with no output), is settled and reconciled like a model call, and never counts against a model-call limit. Every `UsageRecord` now carries a `kind`; `PricePolicy.bound` and `UsageEstimator.estimate` receive it, and `UsageSummary` gains `toolEffects` while its call counters count model calls only. Custom `TurnServices` implementations must add `admitToolEffect`.

### Patch Changes

- f57874b: A restart no longer refuses a conversation whose host already answered a reconciliation request. When recovery finds the effect still without a journaled result and the request already answered, the member continues with the committed response instead of parking the same request again, which the conversation rejected as already used.

## 3.2.2
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.

## 3.2.1

## 3.2.0

## 3.1.2

## 3.1.1

## 3.1.0

## 3.0.7

## 3.0.6

## 3.0.5

## 3.0.4

## 3.0.3

## 3.0.2

## 3.0.1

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
- c59acd3: Export a runner-independent ConversationStore conformance helper from the separate testing entry for backend authors.

## 3.0.0-beta.106

## 3.0.0-beta.105

## 3.0.0-beta.104

## 3.0.0-beta.103

## 3.0.0-beta.102

## 3.0.0-beta.101

## 3.0.0-beta.100

## 3.0.0-beta.99

## 3.0.0-beta.98

## 3.0.0-beta.97
### Patch Changes

- c59acd3: Export a runner-independent ConversationStore conformance helper from the separate testing entry for backend authors.

## 3.0.0-beta.96

## 3.0.0-beta.95

## 3.0.0-beta.94

## 3.0.0-beta.93

## 3.0.0-beta.92

## 3.0.0-beta.91

## 3.0.0-beta.90

## 3.0.0-beta.89

## 3.0.0-beta.88

## 3.0.0-beta.87

### Patch Changes

- Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.

## 3.0.0-beta.86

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
