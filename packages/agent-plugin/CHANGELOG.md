# @robota-sdk/agent-plugin

## 3.5.0
### Minor Changes

- Performance and usage stores now retain exactly one record at capacity one. Supply a positive safe integer for `maxEntries`. Invalid capacities now raise a configuration error. Preserve false and zero in event data.

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.9.0

## 3.4.1
### Patch Changes

- Updated dependencies [de81413]
  - @robota-sdk/agent-core@3.8.0

## 3.4.0
### Minor Changes

- dc13157: `ExecutionAnalyticsPlugin` takes an optional clock, `now?: () => number`, from which it reads the start, the end and the duration of every run, provider call and tool call. The default is `Date.now`.
- e82464e: These limits of the plugins are refused, with a `ConfigurationError` that names the option, when the plugin is made and they are not a whole number of milliseconds from 1 to 2147483647: `timeout` of a webhook endpoint and `batching.flushInterval` with batching on, `flushInterval` of `LoggingPlugin`, `flushInterval` and `aggregationInterval` of `UsagePlugin`, `saveInterval` of `ConversationHistoryPlugin`, and `retryDelay` of `ErrorHandlingPlugin`. `Infinity` or a number above the longest used to end a webhook request at once and to run a periodic save or flush every millisecond.
  
  `RemoteLogStorage` and `RemoteUsageStorage` refuse such a request timeout, and `RemoteUsageStorage` such a flush interval. A request timeout of zero is still no limit; a negative number and `NaN` no longer are. `WebhookHttpClient.sendRequest` rejects for such an endpoint `timeout` before it sends anything.
  
  The delay of an exponential backoff stops doubling at 2147483647 milliseconds. A longer one retried at once.

### Patch Changes

- 496b355: An SDK package installs the other `@robota-sdk` packages it needs at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.
  
  None of them is left to install as a peer: `agent-interface`, `agent-mcp` and `agent-tools` bring `agent-core`, `agent-roundtable-robota` brings `agent-core` and `agent-session`, and `agent-transport` brings `agent-keyring` and `agent-remote-pairing`.
  
  An application that names several SDK packages itself takes versions that agree on every SDK package they share, as the latest versions of all of them do, and saves them exactly. When the versions are mixed, a second copy of a package is installed, which `npm ls` shows.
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

## 3.3.0
### Minor Changes

- 1da535b: Remove `LimitsPlugin`, the blended-rate helper `estimateBlendedCostPer1000` and `PluginCategory.LIMITS`. A plugin's hooks are advisory and cannot refuse work, so spend is admitted where a call is recorded in the execution journal instead.

### Patch Changes

- 2ff8802: The execution analytics plugin closes every operation still open when a turn fails, not only the first one, so a provider or tool call that the error cut short is recorded as failed instead of staying active.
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
- Updated dependencies [262abd6]
- Updated dependencies [6421668]
- Updated dependencies [93e2d49]
- Updated dependencies [2603e05]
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
- Updated dependencies [78a49ef]
- Updated dependencies [073bb9f]
- Updated dependencies [488ecc3]
  - @robota-sdk/agent-core@3.4.0

## 3.2.4
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.
- Updated dependencies
  - @robota-sdk/agent-core@3.3.1

## 3.2.3
### Patch Changes

- Drop dangling tracker references (deleted backlog IDs, stage labels and closed issue numbers) from shipped comments, type declarations and runtime messages, so agents reading this package are not sent after tickets that no longer exist. No behavior change.
- Updated dependencies
  - @robota-sdk/agent-core@3.2.2

## 3.2.2
### Patch Changes

- 8d05c9b: Allow compatible SDK dependencies to update independently.

## 3.2.1
### Patch Changes

  - @robota-sdk/agent-core@3.2.1

## 3.2.0
### Patch Changes

- Updated dependencies [ffaf7d5]
  - @robota-sdk/agent-core@3.2.0

## 3.1.2
### Patch Changes

  - @robota-sdk/agent-core@3.1.2

## 3.1.1
### Patch Changes

  - @robota-sdk/agent-core@3.1.1

## 3.1.0
### Minor Changes

- 8069d0e: Make the plugin and executor packages platform-neutral.

  - `@robota-sdk/agent-core` exports `sha256Hex` (string or bytes), `hmacSha256Hex`, `randomHex` and `constantTimeEqual`, built on `jssha` and `crypto.getRandomValues`, so neutral packages need no `node:crypto`.
  - `@robota-sdk/agent-plugin`: the `file` strategies of `ConversationHistoryPlugin`, `LoggingPlugin` and `UsagePlugin` write through a `fileStore` option (the new `IPluginTextFileStore` port) and throw a `ConfigurationError` at construction without one; `FileHistoryStorage`, `FileUsageStorage` and `FileLogStorage` take the store as a constructor argument. `NodePluginTextFileStore` is the Node implementation, and `NodeSystemMetricsCollector` moved from the main entry, both on the new `@robota-sdk/agent-plugin/node`. `PerformancePlugin` reads system metrics only through a `metricsCollector` option: memory and CPU monitoring default to on when one is given and off otherwise, and turning monitoring on without one throws a `ConfigurationError` at construction.
  - `@robota-sdk/agent-executor`: `createDefaultBackgroundTaskRunners`, `createManagedShellProcessRunner`, `createScheduledTaskRunner`, `resolveBackgroundTaskShellCommand` and their option types moved to `@robota-sdk/agent-executor/node`; `nextScheduledFireOnOrAfter` stays on the main entry. `reportObserverFailureAsWarning` is replaced by `reportObserverFailureAsProcessWarning` on `/node`; the default observer-failure reporter of `BackgroundTaskManager` now writes a `console.warn` line prefixed with the same code (on Node it still reaches stderr), so a host that wants the process warning passes `onObserverFailure` (`SubagentManager` forwards the new option of that name).
  - `@robota-sdk/agent-executor`: the environment resolver argument of `resolveProfileApiKey`, `createProviderFromProfile` and `createProviderFromExactProfile` is required (pass `processEnvResolver` from `@robota-sdk/agent-core/node`), and `hookTypeExecutors` is a required option of `createWorktreeSubagentRunner` and `WorktreeSubagentRunner`, which no longer default to the command and HTTP hook executors.
- b56b5a9: Ship one build per package. The platform-neutral entries moved from `dist/node` to `dist`, and the second
  `dist/browser` build of `@robota-sdk/agent-core`, `@robota-sdk/agent-transport`,
  `@robota-sdk/agent-ui-web` and `@robota-sdk/agent-transport-webrtc-web` is gone: a neutral entry runs
  unchanged in every runtime, so a subpath's `exports` map `import` and `require` to the same files and no
  longer a `node` or `browser` condition (a Node-only subpath keeps `"browser": null`). Import specifiers
  and the code behind them are unchanged; only a deep import of `dist/node/*` or `dist/browser/*` breaks.
  `@robota-sdk/agent-transport/client` also ships a CommonJS build now.

### Patch Changes

- Updated dependencies [bc8de21]
- Updated dependencies [51ad6a4]
- Updated dependencies [bc8de21]
- Updated dependencies [82663df]
- Updated dependencies [bc8de21]
- Updated dependencies [04c3233]
- Updated dependencies [9bc13f9]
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
  - @robota-sdk/agent-core@3.1.0

## 3.0.7
### Patch Changes

  - @robota-sdk/agent-core@3.0.7

## 3.0.6
### Patch Changes

  - @robota-sdk/agent-core@3.0.6

## 3.0.5
### Patch Changes

  - @robota-sdk/agent-core@3.0.5

## 3.0.4
### Patch Changes

  - @robota-sdk/agent-core@3.0.4

## 3.0.3
### Patch Changes

  - @robota-sdk/agent-core@3.0.3

## 3.0.2
### Patch Changes

  - @robota-sdk/agent-core@3.0.2

## 3.0.1
### Patch Changes

  - @robota-sdk/agent-core@3.0.1

## 3.0.0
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
- 2c612ba: Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- Updated dependencies [7b6234c]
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
- Updated dependencies [be0e53c]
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
- Updated dependencies [2c612ba]
- Updated dependencies [66af868]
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
- Updated dependencies [07b627f]
- Updated dependencies [d0de5b2]
- Updated dependencies [9c6a8db]
- Updated dependencies [dfb9b15]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [d6b9404]
- Updated dependencies [62663ae]
- Updated dependencies [23a30cd]
- Updated dependencies [7d9cc66]
- Updated dependencies [9814afc]
- Updated dependencies [7d9cc66]
- Updated dependencies [02053ec]
  - @robota-sdk/agent-core@3.0.0

## 3.0.0-beta.106
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.106

## 3.0.0-beta.105
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.105

## 3.0.0-beta.104
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.104

## 3.0.0-beta.103
### Patch Changes

- Updated dependencies [6f41c53]
  - @robota-sdk/agent-core@3.0.0-beta.103

## 3.0.0-beta.102
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.102

## 3.0.0-beta.101
### Patch Changes

- Updated dependencies [62663ae]
  - @robota-sdk/agent-core@3.0.0-beta.101

## 3.0.0-beta.100
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.100

## 3.0.0-beta.99
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.99

## 3.0.0-beta.98
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.98

## 3.0.0-beta.97
### Patch Changes

- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
- Updated dependencies [23a30cd]
  - @robota-sdk/agent-core@3.0.0-beta.97

## 3.0.0-beta.96
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.96

## 3.0.0-beta.95
### Patch Changes

- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [02053ec]
  - @robota-sdk/agent-core@3.0.0-beta.95

## 3.0.0-beta.94
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.94

## 3.0.0-beta.93
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.93

## 3.0.0-beta.92
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.92

## 3.0.0-beta.91
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.91

## 3.0.0-beta.90
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.90

## 3.0.0-beta.89
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.89

## 3.0.0-beta.88

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.88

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
  - @robota-sdk/agent-core@3.0.0-beta.87

## 3.0.0-beta.86

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.86

## 3.0.0-beta.85

### Patch Changes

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

- Updated dependencies [41cca13]
- Updated dependencies [ada3841]
- Updated dependencies [5093a30]
- Updated dependencies [94b2c87]
- Updated dependencies [3ab2eca]
  - @robota-sdk/agent-core@3.0.0-beta.85

## 3.0.0-beta.84

### Patch Changes

- Updated dependencies [9f46375]
- Updated dependencies [9c6a8db]
  - @robota-sdk/agent-core@3.0.0-beta.84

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
- Updated dependencies [e689c8e]
- Updated dependencies [be0e53c]
- Updated dependencies [8bd5fac]
- Updated dependencies [57280bf]
- Updated dependencies [5033dd9]
- Updated dependencies [18c0d5c]
- Updated dependencies [dbd888d]
- Updated dependencies [1887e54]
  - @robota-sdk/agent-core@3.0.0-beta.83

## 3.0.0-beta.82

### Patch Changes

- Updated dependencies [c7f9203]
  - @robota-sdk/agent-core@3.0.0-beta.82

## 3.0.0-beta.81

### Patch Changes

- Updated dependencies [3038eb7]
- Updated dependencies [02b7452]
- Updated dependencies [ec5e477]
  - @robota-sdk/agent-core@3.0.0-beta.81

## 3.0.0-beta.80

### Patch Changes

- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- Updated dependencies [7b6234c]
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
- Updated dependencies [07b627f]
- Updated dependencies [d0de5b2]
- Updated dependencies [d6b9404]
- Updated dependencies [9814afc]
  - @robota-sdk/agent-core@3.0.0-beta.80

## 3.0.0-beta.79

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.79

## 3.0.0-beta.78

### Patch Changes

- Updated dependencies [6f308d1]
  - @robota-sdk/agent-core@3.0.0-beta.78

## 3.0.0-beta.77

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.77

## 3.0.0-beta.76

### Patch Changes

- DQ-AUDIT-002 — consolidate duplicated domain data onto single owners: one model-pricing SSOT in agent-core (`MODEL_PRICES`/`lookupModelPrice`/`calculateModelCost`/`estimateBlendedCostPer1000`) consumed by agent-command and agent-plugin (drops two embedded/stale price tables); the `len/4` token estimator replaced by core `CONTEXT_ESTIMATE_CHARS_PER_TOKEN`; TUI `TContextState` derived from core `IContextWindowState`; dead pass-through re-exports removed from agent-session.
- DQ-AUDIT-006 — error/observability hygiene: replace raw `throw new Error()` on core-service and provider hot paths with typed `AgentRuntimeError` subclasses (`ConfigurationError`/`ValidationError`) so error-handling can branch on category/recoverable; surface fire-and-forget hook failures via `logger.warn` instead of silent `.catch(() => {})`; wire the error-handling plugin's `totalRetries`/`successfulRecoveries` stats to real counters.
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies [576af62]
  - @robota-sdk/agent-core@3.0.0-beta.76

## 3.0.0-beta.75

### Patch Changes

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
