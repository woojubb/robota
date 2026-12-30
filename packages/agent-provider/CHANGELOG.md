# @robota-sdk/agent-provider

## 3.8.0
### Minor Changes

- Share client configuration and request projection hooks across providers. Close interrupted streams without replacing the original failure, and preserve text around partial tool calls.

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.9.0

## 3.7.0
### Minor Changes

- 09e9f69: The Anthropic provider rejects subscription tokens supplied as API keys before sending a request. Use a Console API key for the provider or sign in directly with Claude Code for subscription use. Hosts can check the same credential requirement through `@robota-sdk/agent-provider/anthropic/credentials` without loading the optional vendor SDK.

### Patch Changes

- Updated dependencies [de81413]
  - @robota-sdk/agent-core@3.8.0

## 3.6.0
### Minor Changes

- e2cb6b9: `BytedanceProvider` refuses a `timeoutMs` that is not a whole number of milliseconds from 1 to 2147483647, with a `ConfigurationError`, when it is made. Zero, a negative number, `NaN`, `Infinity` and a number above the longest used to end every request at once. Leave the option out for 60000.
- 28bf559: A provider that is made with a `timeout` refuses one that is not a whole number of milliseconds from 1 to 2147483647, with a `ConfigurationError` that names it, also when it is given a client or an executor: `AnthropicProvider`, `OpenAIProvider`, `createManagedOpenAIProvider`, and `OpenAICompatibleProvider` with the providers on it (DeepSeek, Gemma, Groq, OpenRouter, Qwen, Vercel AI Gateway). A negative number, `Infinity` and a number above the longest used to end every request at once, and zero and `NaN` did on all but `AnthropicProvider` and `OpenAIProvider`. Leave the option out for the client's own default.
  
  A `timeout` that a person wrote in the settings is not refused: `createProviderFromConfig` reads it before the provider is built.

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

## 3.5.2
### Patch Changes

- d135313: The OpenAI provider knows the vendor's current text models, from `gpt-6.3-astra` to `gpt-5.2`, each with its context window, the most input it accepts, output limit, standard price with the rates for a long prompt, and reasoning effort values, as the vendor's pages state them. A conversation on one of them is now compacted automatically, its calls have an estimated cost, and an effort you choose is applied. Input tokens written to the prompt cache on the Responses API are counted as cache writes and priced at their own rate, while on Chat Completions they are still priced as input; a request that asks for a longer cache lifetime has no estimate.
- Updated dependencies [05a1a80]
- Updated dependencies [d135313]
  - @robota-sdk/agent-core@3.6.0

## 3.5.1
### Patch Changes

- ce0b15f: A provider call is no longer cut off after 120 seconds while its stream is alive. Every stream event a provider reports through `onProviderNativeRawPayload` counts as activity for the idle timeout, and so does whatever arrives on the connection of an adapter that reports it through the new `onConnectionActivity` chat option. The Anthropic provider does: while a model thinks without showing it, the API sends only `ping` events, which the vendor SDK drops. A provider that withholds both is still judged by its reply and reasoning text.
- Updated dependencies [70b529b]
- Updated dependencies [ce0b15f]
  - @robota-sdk/agent-core@3.5.1

## 3.5.0
### Minor Changes

- e050496: `VercelAIGatewayProvider` and its provider definition take `routing`: `only` lists the companies a call may be sent to, with no fallback to another, and `zeroDataRetention` asks for ones that keep nothing of it. Without it the service chooses, as before.

### Patch Changes

- Updated dependencies [ff74893]
  - @robota-sdk/agent-core@3.5.0

## 3.4.0
### Minor Changes

- a3c0812: Anthropic's model facts come from one dated table. An Anthropic provider answers limits and price per model, and prices only on the vendor endpoint; `options.models` states facts for other models. An unlisted model with no `maxTokens` is refused before any request instead of sending a fixed default. An environment-redirected base URL, an executor or an injected client with no readable base URL counts as a non-vendor endpoint: no cache breakpoints and non-vendor structured-output provenance. Removed from `@robota-sdk/agent-provider/anthropic`: the `ANTHROPIC_MODEL_LAST_VERIFIED_AT` and `ANTHROPIC_MODEL_SOURCE_URL` exports.
- 9b556d7: DeepSeek and Qwen model facts come from one dated table each, and their providers answer limits per model; `options.models` states facts for other models. DeepSeek's default model becomes `deepseek-flash` (the vendor retired `deepseek-v4-flash`, which it still serves with `deepseek-flash`), and the discontinued `deepseek-chat` and `deepseek-reasoner` are no longer offered. Qwen offers context windows for its three models. The local (gemma) definition offers no model catalog and answers only the limits and prices its options state. Removed from `@robota-sdk/agent-provider/deepseek`: the `DEEPSEEK_DEPRECATED_ALIAS_RETIREMENT_DATE`, `DEEPSEEK_MODEL_CATALOG_SOURCE_URL`, `DEEPSEEK_MODEL_LAST_VERIFIED_AT` and `DEEPSEEK_MODEL_LIST_SOURCE_URL` exports. Removed from `@robota-sdk/agent-provider/qwen`: the `QWEN_MODEL_SOURCE_URL` and `QWEN_MODEL_LAST_VERIFIED_AT` exports.
- 8d30918: Remove provider-definition fields nothing in the SDK reads: `costPerTokenUsd` and `allowedModels` on `IProviderDefinition`, with the per-provider cost literals. Remove `DEFAULT_ROLE_MODELS` from `@robota-sdk/agent-provider/builtin`; a host that routes subagents by role passes its own map as `roleModels`.
- 837e5b1: The model metadata registry is deleted. A context window is stated by the profile (`options.models`) or declared by the provider that serves the model, and is never guessed or defaulted. Removed from `@robota-sdk/agent-core`: `registerModelMetadata`, `clearRegisteredModelMetadata`, `findModelDefinition`, `getModelContextWindow`, `getModelMaxOutput`, `getModelName`, `DEFAULT_CONTEXT_WINDOW`, `DEFAULT_MAX_OUTPUT` and `IModelDefinition`; `formatTokenCount` stays. `@robota-sdk/agent-provider/anthropic` no longer registers Claude models at import or construction, and `CLAUDE_MODELS` and `registerClaudeModels` are gone; limits come from the provider's own model table.
- a7c7a06: Stop registering model prices at construction: `registerAnthropicModelPrices`, `registerOpenAIModelPrices` and `registerGeminiModelPrices` are removed, and creating a provider or a provider definition no longer shares prices with other instances. Each adapter prices from its own table or the rows its profile states.
- 718f858: `./groq` is Groq's own provider, with its on-demand list price for `openai/gpt-oss-20b` verified in a dated table and estimated by core's estimate function. An `openai` provider pointed at Groq's URL no longer estimates, vetoes or normalizes stream usage. Another Groq model is unknown but its nested stream usage is still counted. `createDefaultProviderDefinitions()` appends `groq`, which names no default model.
- 07ee16f: The OpenAI-compatible base exports `TOpenAICompatibleExtraBody`, `TOpenAICompatibleExtraBodyValue` and `parseExtraBody`, and providers built on it accept `extraBody` and `parallelToolCalls`. `TOpenAIExtraBody` and `TOpenAIExtraBodyValue` are removed from `./openai`; use the base types.
- f26dadb: An `openai` provider pointed at any endpoint other than OpenAI's states the cost as unknown instead of applying OpenAI's list price, and its effort table and vendor-default answers apply only on OpenAI's endpoint. The structured-output provenance reasons name the endpoint rule.
- 6198e54: OpenAI's and Gemini's model facts each come from one dated table. These providers answer limits and price per model, prices only on the vendor endpoint (and for OpenAI not when a non-default service tier is selected through the extra request body); `options.models` states facts for other models. OpenAI model snapshots answer with their model's row. A Gemini provider off its verified endpoint, or behind an executor, no longer applies its effort table to a direct call: effort resolves as not applied. Gemini 3.1 Pro Preview gains its list price with the long-prompt tier. Removed from `@robota-sdk/agent-provider/gemini`: the `GEMINI_MODEL_LAST_VERIFIED_AT` and `GEMINI_MODEL_SOURCE_URL` exports.
- 045a116: `./openrouter` is OpenRouter's own provider and reads its charge. An `openai` provider pointed at OpenRouter's URL no longer reads a charge. OpenRouter calls are recorded under provider id `openrouter`, and the provider refuses `durableOperations` and native web search. DeepSeek on a custom base URL, and a test client with no readable base URL, states unknown cost. `createOpenRouterProviderDefinition` is no longer exported from `./builtin`; use `./openrouter`.
- 74e7c11: The cost of a call that searched now includes the search fee where it can be known. Anthropic prices the web searches the call made (USD 0.01 each, every model), and OpenAI Responses prices its `web_search` calls on gpt-5.1, gpt-4.1 and gpt-4o (USD 0.01 each); before, those calls were costed as tokens only. A searched Responses call on gpt-4.1-mini or gpt-4o-mini, whose search content bills as input tokens the usage may not include, now has an unknown cost (`unit-unpriced`) instead of a low estimate. A searched Gemini call is also unknown, because the reply does not report the billed search count (uncited queries are billed too).
- 0253725: A provider definition's model catalog is a plain list of models it can name without asking its service, each with an id, a display name and an optional lifecycle. `IProviderModelCatalog`, `TProviderModelCatalogStatus` and the entry fields for aliases, context window, capabilities, verification date and source URL are removed; the model tables keep those facts. The catalog lists every model with its lifecycle, an unavailable one included; a picker leaves out the ones marked unavailable. The OpenAI, OpenRouter, Groq and Vercel AI Gateway definitions declare no catalog and a picker offers the profile's own model.
- f56a304: Every adapter states the usage, cost and request ID of each request it answers once, from `chat()` and from `chatStream()`, through `IChatOptions.onSettlement`, and its replies and streamed frames carry no usage, `usageProvenance` or `providerRequestId`. `./anthropic`, `./openai` and `./gemini` state an estimate priced from their own model tables only while the provider has no executor and the client's effective base URL (option or SDK environment variable) is the vendor's own origin; anywhere else the cost is an unverified endpoint. `./deepseek`, `./qwen` and `./gemma` register no prices and state that they have no rate. `./openrouter` and `./vercel-ai-gateway` state the gateway's verified inline charge as billed, and `./groq` its dated list-price row as an estimate, each under its own endpoint check. The Chat Completions engine reads charges synchronously and no longer holds a usage message back in its iterator. Removed: the reply usage and request-ID stamping and its helpers, and the stream settlement machine.
- 488ecc3: `./vercel-ai-gateway` is the Vercel AI Gateway's own provider and records the charge the gateway states in each reply's usage (bring-your-own-key calls stay unknown). An `openai` provider pointed at the gateway's URL records no charge. Calls are recorded under provider id `vercel-ai-gateway`, and the provider refuses `durableOperations` and native web search. `createDefaultProviderDefinitions()` appends `vercel-ai-gateway`, which names no default model. `IChatOptions.onInferenceComplete` is removed.

### Patch Changes

- fbabeec: Use the active, same-rate Claude Opus 4.6 model for default planning before Opus 4.5 retires. Explicit model selections retain their configured identifiers.
- ff498d0: The Vercel AI Gateway, OpenRouter and Groq definitions pass the model facts a profile states in `options.models` to the provider they build, as the other built-in definitions do, so a gateway model gets the context window its profile states.
- 5d6e754: Use a supported same-rate Claude Sonnet model for default editing and review, tag retired Claude models unavailable in the provider catalog, and expose the supported Gemini Pro preview and its thinking levels.
- a142b23: The Gemma provider runs on the shared OpenAI-compatible provider class, so a completed Gemma reply names the answering model. The shared provider spec gains an optional `replyProjection`, whose types `IOpenAICompatibleReplyProjection`, `IOpenAICompatibleReplyProjectionCall` and `IOpenAICompatibleReplyProjector` are exported from the OpenAI-compatible base: it projects text-form reasoning and tool calls into proper messages after the charge and raw-payload observers, leaving usage and the provider request id as the wire gave them.
- 0f9843e: The OpenAI provider's Chat Completions surface runs on the shared OpenAI-compatible engine; parse errors use the shared wording and a direct stream stops on abort.
- 70e8bb2: The OpenAI-compatible base now exports `OpenAICompatibleProvider` for building a provider of the OpenAI wire protocol, and a non-streamed DeepSeek reply names the model that answered.
- 834462c: The Qwen provider runs on the shared OpenAI-compatible provider class; a completed reply names the answering model; off its regional endpoints its cost is unknown and it answers whether it serves its vendor endpoint.
- 0f0272c: Carry verified route-specific list-price estimates into session cost.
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
