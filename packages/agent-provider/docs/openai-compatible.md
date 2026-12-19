# @robota-sdk/agent-provider/openai-compatible

OpenAI-compatible providers for the Robota SDK: `DeepSeekProvider`
(`@robota-sdk/agent-provider/deepseek`), `QwenProvider` (`@robota-sdk/agent-provider/qwen`) and
`GemmaProvider` (`@robota-sdk/agent-provider/gemma`). Each one speaks the OpenAI-compatible protocol
through the `openai` SDK and implements the `@robota-sdk/agent-core` provider contract, so it can be
passed to a `ConversationAgent` agent like any other provider. The shared OpenAI-compatible protocol
code (message and tool conversion, request building, response parsing, stream assembly) is the
`@robota-sdk/agent-provider/openai-compatible` subpath; these providers and
`@robota-sdk/agent-provider/openai` are built on it.

## Installation

```bash
npm install @robota-sdk/agent-provider @robota-sdk/agent-core openai
```

`openai` is an optional peer dependency of the package (`^6.0.0`).

## Usage

```typescript
import { ConversationAgent } from '@robota-sdk/agent-core';
import { DeepSeekProvider } from '@robota-sdk/agent-provider/deepseek';

const provider = new DeepSeekProvider({ apiKey: process.env.DEEPSEEK_API_KEY });

const agent = new ConversationAgent({
  name: 'MyAgent',
  aiProviders: [provider],
  defaultModel: { provider: 'deepseek', model: 'deepseek-flash' },
});

const response = await agent.run('Hello!');
console.log(response);
```

The other providers are constructed the same way:

```typescript
import { GemmaProvider } from '@robota-sdk/agent-provider/gemma';
import { QwenProvider } from '@robota-sdk/agent-provider/qwen';

const qwen = new QwenProvider({ apiKey: process.env.DASHSCOPE_API_KEY });

// A local OpenAI-compatible server, e.g. LM Studio
const gemma = new GemmaProvider({ apiKey: 'lm-studio', baseURL: 'http://localhost:1234/v1' });
```

## Providers

| Provider                  | Import path                                    | `defaultModel.provider` | Default endpoint                                        |
| ------------------------- | ---------------------------------------------- | ----------------------- | ------------------------------------------------------- |
| `DeepSeekProvider`        | `@robota-sdk/agent-provider/deepseek`          | `'deepseek'`            | `https://api.deepseek.com`                              |
| `OpenRouterProvider`      | `@robota-sdk/agent-provider/openrouter`        | `'openrouter'`          | `https://openrouter.ai/api/v1`                          |
| `GroqProvider`            | `@robota-sdk/agent-provider/groq`              | `'groq'`                | `https://api.groq.com/openai/v1`                        |
| `VercelAIGatewayProvider` | `@robota-sdk/agent-provider/vercel-ai-gateway` | `'vercel-ai-gateway'`   | `https://ai-gateway.vercel.sh/v1`                       |
| `QwenProvider`            | `@robota-sdk/agent-provider/qwen`              | `'qwen'`                | DashScope OpenAI-compatible endpoint (Singapore region) |
| `GemmaProvider`           | `@robota-sdk/agent-provider/gemma`             | `'gemma'`               | None: set `baseURL` to the server hosting the model     |

Each provider adds a few options and behaviors of its own:

- **DeepSeek:** `thinking` (`'enabled' | 'disabled'`) and `reasoningEffort` are sent as DeepSeek's
  `thinking` and `reasoning_effort` request fields.
- **OpenRouter:** its own provider, not an OpenAI endpoint: it forwards a request to other vendors'
  models and reads the charge OpenRouter debits for the call (`usage.cost`, billed). It refuses
  `durableOperations` and native web search by name.
- **Groq:** its own provider on Groq's endpoint. It estimates the on-demand list price of
  `openai/gpt-oss-20b` from a dated table, with core's estimate function, only for plain token calls its
  endpoint answered; any other model, tier or response shape is unknown. Groq's stream usage nested in
  `x_groq` is folded into the standard usage field, for every model. It refuses `durableOperations` and
  native web search by name.
- **Vercel AI Gateway:** its own provider, not an OpenAI endpoint: it forwards a request to other vendors'
  models and records the charge the gateway states in each reply's usage (billed), with no further
  request. The charge is taken only from a call the gateway's own endpoint answered, whose response or
  stream carries one consistent generation ID and token counts for the requested model; a
  bring-your-own-key call is not the gateway's debit and stays unknown. It refuses `durableOperations` and native web search by name.
  `routing` limits who may serve a call, and is sent on every request: `only` lists the companies it may be
  sent to, with no fallback to another, and `zeroDataRetention` asks for ones that keep nothing. Without it
  the service chooses. `reasoning: { enabled: false }` has a model answer without thinking first: what it
  thinks counts against `maxTokens`, so a short bound can be used up before the answer begins. Without it
  the model's own default holds, and a call that names an `effort` is not told to think less. A misspelled
  field of either is refused.
- **Qwen:** turning on `builtInWebTools.webSearch` or `builtInWebTools.webFetch` switches requests to
  DashScope's Responses endpoint with its server-side web search and web extractor tools;
  `builtInWebTools.enableThinking` is sent as `enable_thinking` on those requests. `responsesBaseURL`
  overrides the Responses endpoint. `QWEN_PROVIDER_BASE_URLS` and `QWEN_PROVIDER_RESPONSES_BASE_URLS`
  hold the DashScope endpoints per region (`singapore`, `usVirginia`, `beijing`, and `hongKong` for
  Chat Completions only); the default is `singapore`.
- **Gemma:** removes Gemma's reasoning-channel text from visible output and turns tool calls the
  model writes as text into structured tool calls. The `gemma` provider definition (used by
  `@robota-sdk/agent-provider/builtin`) defaults to a local server at `http://localhost:1234/v1`.

## Cost

A provider built on `OpenAICompatibleProvider` that names its endpoints states a call's cost only for
a call its own endpoint answered: the client is pointed at that endpoint and the response came from it
without a redirect. On any other base URL, or a client whose base URL cannot be read, the cost is
unknown (`estimatedCostUsd: null`, or `billedCostUsd: null` for a provider that reads a charge). A
provider that reads a charge supplies an `IOpenAICompatibleCharge` in its spec; the base starts it once
per answered call, shows it each wire chunk before the raw-payload observer, and a streamed call yields
one numeric charge, on its final usage frame.

## Common options

Every provider here accepts these options. One of `apiKey`, `client` or `executor` is required; the
constructor throws otherwise.

| Option         | Type        | Description                                                                                   |
| -------------- | ----------- | --------------------------------------------------------------------------------------------- |
| `apiKey`       | `string`    | API key used to create the `openai` client.                                                   |
| `baseURL`      | `string`    | Endpoint base URL. Any OpenAI-compatible server works; model ids are passed through verbatim. |
| `timeout`      | `number`    | Request timeout in milliseconds.                                                              |
| `defaultModel` | `string`    | Model used when a call does not name one.                                                     |
| `client`       | `OpenAI`    | A pre-built `openai` client, used instead of `apiKey`.                                        |
| `executor`     | `IExecutor` | Delegates chat calls to an executor instead of calling the API directly.                      |
| `logger`       | `ILogger`   | Logger for internal provider messages (silent by default).                                    |

A provider built on `OpenAICompatibleProvider` (DeepSeek, OpenRouter, Groq and the Vercel AI Gateway today) also accepts `extraBody`, extra request-body
fields forwarded unchanged below every field the provider writes, and `parallelToolCalls`; both are refused
together with an `executor`.

## Errors

A failed API call throws a typed error from `@robota-sdk/agent-core`: `RateLimitError` (with
`retryAfter` from the `retry-after` header), `AuthenticationError`, `ModelNotAvailableError` or
`NetworkError` when the failure is one of those, otherwise a `ProviderError` that carries the HTTP
`status` and the error `type` the endpoint reported and keeps the SDK error as `originalError`.
Streaming calls map failures the same way. An aborted call rethrows the abort unchanged. See
[Provider failures](../../../content/guide/error-handling.md#provider-failures).

## Exports

- `@robota-sdk/agent-provider/deepseek`: `DeepSeekProvider`, its option types,
  `createDeepSeekProviderDefinition()` and the default constants (for example
  `DEFAULT_DEEPSEEK_PROVIDER_MODEL`, `DEFAULT_DEEPSEEK_PROVIDER_BASE_URL`).
- `@robota-sdk/agent-provider/openrouter`: `OpenRouterProvider`, `createOpenRouterProviderDefinition()`,
  `OPENROUTER_USAGE_CHARGE` and the default constants.
- `@robota-sdk/agent-provider/groq`: `GroqProvider`, `createGroqProviderDefinition()`, `GROQ_LIST_PRICE_CHARGE`,
  the price and limits tables and the default constants.
- `@robota-sdk/agent-provider/vercel-ai-gateway`: `VercelAIGatewayProvider`, `createVercelAIGatewayProviderDefinition()`,
  `VERCEL_AI_GATEWAY_GENERATION_CHARGE` and the default constants.
- `@robota-sdk/agent-provider/qwen`: `QwenProvider`, its option types,
  `createQwenProviderDefinition()` and the default constants, including the regional endpoint tables.
- `@robota-sdk/agent-provider/gemma`: `GemmaProvider`, its option types,
  `createGemmaProviderDefinition()` and the reasoning and tool-call text projectors.
- `@robota-sdk/agent-provider/openai-compatible`: the shared protocol layer, including
  `convertToOpenAICompatibleMessages`, `convertToOpenAICompatibleTools`,
  `buildOpenAICompatibleRequestParams`, `OpenAICompatibleResponseParser`,
  `assembleOpenAICompatibleStream` and `probeOpenAICompatibleProfile`.

The definitions are the ones Robota's built-in provider registry uses; their API-key references are
`$ENV:DEEPSEEK_API_KEY` and `$ENV:DASHSCOPE_API_KEY`. The Gemma definition has no API-key default and
requires none.

## Related packages

- [`@robota-sdk/agent-core`](../../agent-core/README.md): the `ConversationAgent` agent and the provider contract.
- [`@robota-sdk/agent-provider/openai`](./openai.md): the OpenAI provider,
  which also reaches OpenAI-compatible gateways through `baseURL`.
- [`@robota-sdk/agent-provider/builtin`](./builtin.md): the default provider
  definitions, including the ones exported here.

See [SPEC.md](SPEC.md) for the package contract.

## License

This package is dual-licensed under the [GNU AGPL-3.0](../../../LICENSE) or a [commercial license](../../../COMMERCIAL.md). See [LICENSING.md](../../../LICENSING.md).
