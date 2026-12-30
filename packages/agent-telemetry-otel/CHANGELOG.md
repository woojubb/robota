# @robota-sdk/agent-telemetry-otel

## 3.3.4
### Patch Changes

- Use common field and trace identity checks when reading session usage and projecting telemetry.
- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-core@3.9.0
  - @robota-sdk/agent-interface@3.9.0

## 3.3.3
### Patch Changes

- Updated dependencies [de81413]
  - @robota-sdk/agent-core@3.8.0
  - @robota-sdk/agent-interface@3.8.1

## 3.3.2
### Patch Changes

- Updated dependencies [b279f8c]
  - @robota-sdk/agent-interface@3.8.0

## 3.3.1
### Patch Changes

- 496b355: An SDK package installs the other `@robota-sdk` packages it needs at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.
  
  None of them is left to install as a peer: `agent-interface`, `agent-mcp` and `agent-tools` bring `agent-core`, `agent-roundtable-robota` brings `agent-core` and `agent-session`, and `agent-transport` brings `agent-keyring` and `agent-remote-pairing`.
  
  An application that names several SDK packages itself takes versions that agree on every SDK package they share, as the latest versions of all of them do, and saves them exactly. When the versions are mixed, a second copy of a package is installed, which `npm ls` shows.
- Updated dependencies [2b4fc6c]
- Updated dependencies [b8621df]
- Updated dependencies [a2bbe73]
- Updated dependencies [e68a562]
- Updated dependencies [0cd8c5a]
- Updated dependencies [71498bc]
- Updated dependencies [cee8b0a]
- Updated dependencies [1d1cc45]
- Updated dependencies [391d531]
- Updated dependencies [496b355]
- Updated dependencies [1f88133]
- Updated dependencies [2fa3f94]
  - @robota-sdk/agent-core@3.7.0
  - @robota-sdk/agent-interface@3.7.0

## 3.3.0
### Minor Changes

- 6421668: A cost and a call's usage are each one value in the record contracts. `TUsageCost` (a status of `billed`, `estimated` or `unknown`, the amount in whole micro-USD, and how many parts were left unpriced) replaces `costStatus` and `costUsd` on `IUsageSnapshot` and `IUsageModelShare`, and `costUsd`, `costStatus`, `costExact` and `unpricedTurns` on the per-source report and the personal-usage totals and dimensions. `IProviderCallTraceEntry` carries `usage` (`TUsageCallUsage`) and `cost` in place of `usageProvenance`, the token counts, `billedCostUsd` and `estimatedCostUsd`. A turn's cost is the fold of its calls' costs: the sum of the priced calls with the number left out, no longer withheld when one call is unpriced, and `billed` when every priced call was billed. The analytics reducers read every stored cost and usage through core's readers, so a malformed stored cost is an unknown one in each of them, and they print the status beside the amount. Provider-call spans carry `agent.cost.status` and the billed or estimated amount, the same live and stored, in place of `agent.cost.provenance`. The personal-usage dashboard no longer shows a sub-cent total as zero. Core's `readCallUsage` never upgrades a stored value that says `partial`.

### Patch Changes

- 6171f8e: The run observer reads the provider call through agent-core's `readProviderCallObservation`, so a billed call recorded through `createOtelTracing` carries `agent.provider.cost.usd.billed` and `agent.cost.provenance`.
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

## 3.2.6
### Patch Changes

- 56e764d: Record charges from the official OpenRouter Chat Completions endpoint once per request, including streamed turns and non-streamed session titles. Provider-call traces and usage exports distinguish reported billing from list-price estimates, including verified zero charges.
- Updated dependencies [f7ba655]
- Updated dependencies [6e8159d]
- Updated dependencies [56e764d]
- Updated dependencies [b03404f]
  - @robota-sdk/agent-core@3.3.6
  - @robota-sdk/agent-interface@3.3.5

## 3.2.5
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.
- Updated dependencies
  - @robota-sdk/agent-core@3.3.1
  - @robota-sdk/agent-interface@3.3.1

## 3.2.4
### Patch Changes

- The previous version of this package was tagged but never published to npm, because `main` moved past its release commit first. This version carries the same consolidated package set from the current `main`, with comment and test-name cleanups and no behavior change.

## 3.2.3
### Patch Changes

- 327999e: The contract packages are now one package, `@robota-sdk/agent-interface`, with one subpath per family: `session` (and `session/testing`), `session-mobility`, `command`, `execution`, `analytics`, `transport` (and `transport/testing`) and `tui`. Import the subpath of the family you use (`@robota-sdk/agent-interface/session`); there is no root export. `@robota-sdk/agent-core` is now an optional peer dependency: `analytics` and `tui` need nothing, and a project that imports another family installs `agent-core` itself (the SDK packages that import those families declare it). The exported names and signatures are unchanged. `@robota-sdk/agent-interface-session`, `-session-mobility`, `-command`, `-execution`, `-analytics`, `-transport` and `-tui` no longer receive releases. The SDK packages that import a contract depend on `@robota-sdk/agent-interface`.
- Updated dependencies [1f900da]
- Updated dependencies [327999e]
- Updated dependencies [bf901d7]
  - @robota-sdk/agent-core@3.2.3
  - @robota-sdk/agent-interface@3.3.0

## 3.2.2
### Patch Changes

- 8d05c9b: Allow compatible SDK dependencies to update independently.

## 3.2.1
### Patch Changes

  - @robota-sdk/agent-core@3.2.1
  - @robota-sdk/agent-interface-analytics@3.2.1

## 3.2.0
### Patch Changes

- Updated dependencies [ffaf7d5]
  - @robota-sdk/agent-core@3.2.0
  - @robota-sdk/agent-interface-analytics@3.2.0

## 3.1.2
### Patch Changes

  - @robota-sdk/agent-core@3.1.2
  - @robota-sdk/agent-interface-analytics@3.1.2

## 3.1.1
### Patch Changes

  - @robota-sdk/agent-core@3.1.1
  - @robota-sdk/agent-interface-analytics@3.1.1

## 3.1.0
### Minor Changes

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
  - @robota-sdk/agent-interface-analytics@3.1.0

## 3.0.7
### Patch Changes

  - @robota-sdk/agent-core@3.0.7
  - @robota-sdk/agent-interface-analytics@3.0.7

## 3.0.6
### Patch Changes

  - @robota-sdk/agent-core@3.0.6
  - @robota-sdk/agent-interface-analytics@3.0.6

## 3.0.5
### Patch Changes

  - @robota-sdk/agent-core@3.0.5
  - @robota-sdk/agent-interface-analytics@3.0.5

## 3.0.4
### Patch Changes

  - @robota-sdk/agent-core@3.0.4
  - @robota-sdk/agent-interface-analytics@3.0.4

## 3.0.3
### Patch Changes

  - @robota-sdk/agent-core@3.0.3
  - @robota-sdk/agent-interface-analytics@3.0.3

## 3.0.2
### Patch Changes

  - @robota-sdk/agent-core@3.0.2
  - @robota-sdk/agent-interface-analytics@3.0.2

## 3.0.1
### Patch Changes

  - @robota-sdk/agent-core@3.0.1
  - @robota-sdk/agent-interface-analytics@3.0.1

## 3.0.0
### Minor Changes

- ccf4194: `createOtelTracing({ tracer, mode, idGenerator })` records an agent run's provider calls and tool bodies
  as OpenTelemetry spans on the host's tracer, under the host's span, named as `projectLivePromptTrace`
  names them. Register its `plugin` once on the agent, and pass each run the `traceContext` and
  `onExecutionEvent` from `startRun(parentSpanContext, { allowedOrigins, subprocessClasses })`.
  `createStructuralIdGenerator()` is an `IdGenerator` for the host's `TracerProvider` so each span is
  recorded under the span ID Robota sent in `traceparent`. `@opentelemetry/api` is a peer dependency.
- fef3a50: New package `@robota-sdk/agent-telemetry-otel`. `projectLivePromptTrace(batch, { mode, agentName })`
  maps one live prompt trace batch onto content-free OpenTelemetry span shapes without depending on an
  OpenTelemetry SDK. `mode: 'agent'` keeps Robota's `agent.*` span and attribute names; `mode: 'gen_ai'`
  uses the OpenTelemetry GenAI semantic conventions (`invoke_agent`, `chat`, `execute_tool`, `gen_ai.*`
  attributes, `GEN_AI_SCHEMA_URL`) and keeps Robota-only facts such as timing and outcome as `agent.*`;
  `mode: 'gen_ai/dup'` emits both attribute sets under GenAI span names for a gradual migration.

  `IToolBodyTraceEntry` gains an optional live-only `toolName`, which the GenAI projection uses for the
  `execute_tool` span name and `gen_ai.tool.name`.
- ccff111: Live telemetry can name its metrics with the OpenTelemetry GenAI semantic conventions. With
  `PRODUCT_TELEMETRY_SEMCONV` set to `gen_ai`, the metrics export the `gen_ai.client.inference.*`
  duration, token-usage and per-call token histograms, `gen_ai.execute_tool.duration` and
  `gen_ai.invoke_agent.*` duration and call counts, and drop only `agent.provider.input_tokens` and
  `agent.provider.output_tokens`, which the GenAI usage counters replace exactly. `gen_ai/dup` exports
  every `agent.*` metric and the GenAI ones. The default, `agent`, exports exactly the metrics it did
  before. Provider- and tool-derived GenAI metrics are exported only when no such child was omitted, and
  usage that was not received is recorded as 0 under the `unknown` modality, as the conventions specify.
  The GenAI metrics carry the requested model as those conventions require, and their inference points
  also take the `agent.provider.id` and `agent.model.id` labels under the same
  `PRODUCT_TELEMETRY_METRIC_ATTRIBUTES` opt-ins as the `agent.*` metrics (the model only in `gen_ai/dup`),
  so a provider split of token totals survives the dropped counters. `PRODUCT_TELEMETRY_SEMCONV` now applies to
  traces and metrics, and is refused only when neither is exported over otlp or console. Console metrics
  print the same projection.

  `@robota-sdk/agent-telemetry-otel` adds `projectLivePromptMetricSamples`, which maps a live prompt trace
  batch onto those GenAI metrics as plain, SDK-free samples with the recommended bucket boundaries, so
  every host names and measures the same facts the same way. Its inference samples keep the label-safe
  `agent.provider.id`, and `agent.model.id` in `gen_ai/dup`, as the provider span does.

### Patch Changes

- Updated dependencies [7b6234c]
- Updated dependencies [4eea54b]
- Updated dependencies [3c81769]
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
- Updated dependencies [fef3a50]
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
  - @robota-sdk/agent-interface-analytics@3.0.0

## 3.0.0-beta.106
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.106
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.106

## 3.0.0-beta.105
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.105
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.105

## 3.0.0-beta.104
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.104
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.104

## 3.0.0-beta.103
### Patch Changes

- Updated dependencies [6f41c53]
  - @robota-sdk/agent-core@3.0.0-beta.103
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.103

## 3.0.0-beta.102
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.102
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.102

## 3.0.0-beta.101
### Patch Changes

- Updated dependencies [62663ae]
  - @robota-sdk/agent-core@3.0.0-beta.101
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.101

## 3.0.0-beta.100
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.100
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.100

## 3.0.0-beta.99
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.99
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.99

## 3.0.0-beta.98
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.98
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.98

## 3.0.0-beta.97
### Patch Changes

- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
- Updated dependencies [23a30cd]
  - @robota-sdk/agent-core@3.0.0-beta.97
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.97

## 3.0.0-beta.96
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.96
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.96

## 3.0.0-beta.95
### Patch Changes

- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [02053ec]
  - @robota-sdk/agent-core@3.0.0-beta.95
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.95

## 3.0.0-beta.94
### Minor Changes

- ccf4194: `createOtelTracing({ tracer, mode, idGenerator })` records an agent run's provider calls and tool bodies
  as OpenTelemetry spans on the host's tracer, under the host's span, named as `projectLivePromptTrace`
  names them. Register its `plugin` once on the agent, and pass each run the `traceContext` and
  `onExecutionEvent` from `startRun(parentSpanContext, { allowedOrigins, subprocessClasses })`.
  `createStructuralIdGenerator()` is an `IdGenerator` for the host's `TracerProvider` so each span is
  recorded under the span ID Robota sent in `traceparent`. `@opentelemetry/api` is a peer dependency.
- fef3a50: New package `@robota-sdk/agent-telemetry-otel`. `projectLivePromptTrace(batch, { mode, agentName })`
  maps one live prompt trace batch onto content-free OpenTelemetry span shapes without depending on an
  OpenTelemetry SDK. `mode: 'agent'` keeps Robota's `agent.*` span and attribute names; `mode: 'gen_ai'`
  uses the OpenTelemetry GenAI semantic conventions (`invoke_agent`, `chat`, `execute_tool`, `gen_ai.*`
  attributes, `GEN_AI_SCHEMA_URL`) and keeps Robota-only facts such as timing and outcome as `agent.*`;
  `mode: 'gen_ai/dup'` emits both attribute sets under GenAI span names for a gradual migration.

  `IToolBodyTraceEntry` gains an optional live-only `toolName`, which the GenAI projection uses for the
  `execute_tool` span name and `gen_ai.tool.name`.
- ccff111: Live telemetry can name its metrics with the OpenTelemetry GenAI semantic conventions. With
  `PRODUCT_TELEMETRY_SEMCONV` set to `gen_ai`, the metrics export the `gen_ai.client.inference.*`
  duration, token-usage and per-call token histograms, `gen_ai.execute_tool.duration` and
  `gen_ai.invoke_agent.*` duration and call counts, and drop only `agent.provider.input_tokens` and
  `agent.provider.output_tokens`, which the GenAI usage counters replace exactly. `gen_ai/dup` exports
  every `agent.*` metric and the GenAI ones. The default, `agent`, exports exactly the metrics it did
  before. Provider- and tool-derived GenAI metrics are exported only when no such child was omitted, and
  usage that was not received is recorded as 0 under the `unknown` modality, as the conventions specify.
  The GenAI metrics carry the requested model as those conventions require, and their inference points
  also take the `agent.provider.id` and `agent.model.id` labels under the same
  `PRODUCT_TELEMETRY_METRIC_ATTRIBUTES` opt-ins as the `agent.*` metrics (the model only in `gen_ai/dup`),
  so a provider split of token totals survives the dropped counters. `PRODUCT_TELEMETRY_SEMCONV` now applies to
  traces and metrics, and is refused only when neither is exported over otlp or console. Console metrics
  print the same projection.

  `@robota-sdk/agent-telemetry-otel` adds `projectLivePromptMetricSamples`, which maps a live prompt trace
  batch onto those GenAI metrics as plain, SDK-free samples with the recommended bucket boundaries, so
  every host names and measures the same facts the same way. Its inference samples keep the label-safe
  `agent.provider.id`, and `agent.model.id` in `gen_ai/dup`, as the provider span does.

### Patch Changes

- Updated dependencies [fef3a50]
  - @robota-sdk/agent-interface-analytics@3.0.0-beta.94
  - @robota-sdk/agent-core@3.0.0-beta.94
