# @robota-sdk/agent-provider

## 3.3.7
### Patch Changes

- 56e764d: Record charges from the official OpenRouter Chat Completions endpoint once per request, including streamed turns and non-streamed session titles. Provider-call traces and usage exports distinguish reported billing from list-price estimates, including verified zero charges.
- 797fa10: Include automatically generated session titles in session token and cost totals when the provider attests the usage. Report Session title separately with its provider and model. Cost remains unknown when the model has no registered price.
- Updated dependencies [f7ba655]
- Updated dependencies [6e8159d]
- Updated dependencies [56e764d]
- Updated dependencies [b03404f]
  - @robota-sdk/agent-core@3.3.6

## 3.3.6
### Patch Changes

- c9d727e: The Claude 5 family and Opus 4.7/4.8 now carry their context window, output limit and effort levels, and Sonnet 4.6's output limit is corrected.

  Streamed usage now takes the final cumulative input and cache counts from the closing delta, so an endpoint that reports them only there no longer records zero input tokens.
- c9d727e: Model prices now come from a registry that each provider fills for its own models. `MODEL_PRICES` remains a deprecated view of the registry for existing SDK consumers. Claude, OpenAI and Gemini register their list prices when a provider or definition is created. Models without a registered price have no estimated cost. A model with prompt-length pricing (Haiku 5.5) is priced per request. `/cost` leaves its turn unpriced when only turn totals are available.
- c9d727e: Costs now price prompt-cache reads and writes at the rates each provider registers, and a part of the prompt with no declared cache rate bills at the input rate. Usage carries the cache write count beside the read count through the provider call, the session observation and the persisted trace. Gemini usage now counts thinking tokens as output, so those calls are priced instead of rejected, and reports cached prompt tokens as cache reads. These packages ship together.
- Updated dependencies [c9d727e]
- Updated dependencies [b1be823]
- Updated dependencies [b1be823]
- Updated dependencies [daf9fbd]
- Updated dependencies [c9d727e]
  - @robota-sdk/agent-core@3.3.5

## 3.3.5
### Patch Changes

- a149dc9: The Anthropic provider now records prompt-cache usage. The API reports `input_tokens` as the uncached remainder of the prompt and the cache read and cache write beside it, and the adapter dropped both. It now records the whole prompt as the input and the cache read as a subset of it (`cacheReadTokens`), on the streamed, the cut-short and the non-streaming paths, matching the other adapters that report cached tokens. A call that reports no cache fields records exactly what it did before.
- 47f3fa4: The Anthropic provider now asks the API to cache the prompt of an agent loop. A call marks the end of the system prompt (which also covers the tools before it) and the end of the history, so each call of a session reads what the previous one wrote instead of paying full price for the whole prompt again. The markers are sent only to the vendor endpoint, never to a configured `baseURL` gateway, and the text the model is shown does not change. A prefix below the model's minimum silently does not cache. The first call that writes a cache entry costs more than an uncached one, so a one-call run pays slightly more and a multi-call session pays much less.
- Updated dependencies [0da6a59]
  - @robota-sdk/agent-core@3.3.3

## 3.3.4
### Patch Changes

- 3b943bb: The OpenAI-compatible request now carries `response_format: { type: "json_object" }` for a model that declares `json_object` (such as the DeepSeek models), so what the structured-output guard reports as sent is what the request carries.

## 3.3.3
### Patch Changes

- 5b7bb70: The DeepSeek model catalog now lists `json_object` instead of `json_schema` for every model, matching what DeepSeek's JSON Output supports and what the provider's capability table already declared. DeepSeek takes no schema parameter, so the catalog no longer advertises schema enforcement the endpoint does not offer.
- 6bb2baf: `OpenAIProvider`, `DeepSeekProvider`, `QwenProvider` and `GemmaProvider` now throw a `ConfigurationError` when built with no client, apiKey or executor, as `AnthropicProvider` already did, so a host can handle a missing credential once. The message gains the `Configuration Error: ` prefix; it still names the missing client, apiKey or executor.

## 3.3.2
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.
- Updated dependencies
  - @robota-sdk/agent-core@3.3.1

## 3.3.1
### Patch Changes

- The previous version of this package was tagged but never published to npm, because `main` moved past its release commit first. This version carries the same consolidated package set from the current `main`, with comment and test-name cleanups and no behavior change.

## 3.3.0
### Minor Changes

- 589df44: The provider packages are now one package, `@robota-sdk/agent-provider`, with one subpath per vendor: `anthropic`, `openai`, `gemini`, `google`, `bytedance`, `deepseek`, `qwen`, `gemma`, `openai-compatible` and `builtin`. Import the subpath of the vendor you use (`@robota-sdk/agent-provider/anthropic`); the vendor SDKs (`@anthropic-ai/sdk`, `openai`, `@google/genai`) are optional peers, so installing the package adds only the SDK you install yourself, and a bundle that imports one subpath contains no other vendor. The abstract classes, interfaces and helpers you implement to write your own provider are unchanged. `@robota-sdk/agent-provider-anthropic`, `-openai`, `-openai-compatible`, `-gemini`, `-bytedance` and `@robota-sdk/agent-builtin-providers` no longer receive releases. The shipped type comment of the framework package names the new import path.

### Patch Changes

- Updated dependencies [1f900da]
- Updated dependencies [bf901d7]
  - @robota-sdk/agent-core@3.2.3
