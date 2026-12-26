---
title: Providers Reference
description: All supported AI providers, their configuration options, and how to swap between them.
---

# Providers Reference

Every chat provider implements the same `IAIProvider` interface from `@robota-sdk/agent-core`.
You can pass any of them to `Robota`, `createQuery()` or `createAgentRuntime()`, and the calling code
does not change.

> **Swap with zero code changes.** The only thing you change when switching providers is
> which provider object you construct and pass in. All agent logic, tools, and session
> handling remain identical.

---

## Provider Overview

Each provider is a **protocol client**, not a model-vendor lock: it speaks an API surface, and any
endpoint speaking that surface works via `baseURL` — LiteLLM, Azure, vLLM, Ollama, LM Studio.
Model slugs pass through verbatim, so routing `anthropic/claude-*` or `meta-llama/*` through an
OpenAI-protocol gateway is a one-line config. OpenRouter, Groq and Vercel AI Gateway have providers
of their own (`openrouter`, `groq`, `vercel-ai-gateway`), because each one states what a call cost
or what it is priced at, which a bare `baseURL` cannot.

| Provider                  | Import path                                    | API surface it speaks                                                           | Auth method                                          |
| ------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------- |
| OpenAI                    | `@robota-sdk/agent-provider/openai`            | OpenAI API — official or ANY compatible endpoint (gateways, Azure, vLLM, local) | `OPENAI_API_KEY` (or gateway key)                    |
| OpenRouter                | `@robota-sdk/agent-provider/openrouter`        | OpenAI-compatible Chat Completions (OpenRouter's gateway)                       | Browser connection, API key, or `OPENROUTER_API_KEY` |
| Groq                      | `@robota-sdk/agent-provider/groq`              | OpenAI-compatible Chat Completions (Groq's endpoint)                            | `GROQ_API_KEY`                                       |
| Vercel AI Gateway         | `@robota-sdk/agent-provider/vercel-ai-gateway` | OpenAI-compatible Chat Completions (Vercel's gateway)                           | `AI_GATEWAY_API_KEY`                                 |
| Anthropic                 | `@robota-sdk/agent-provider/anthropic`         | Anthropic Messages API                                                          | `ANTHROPIC_API_KEY`                                  |
| Gemini                    | `@robota-sdk/agent-provider/gemini`            | Google GenAI API                                                                | `GEMINI_API_KEY`                                     |
| DeepSeek                  | `@robota-sdk/agent-provider/deepseek`          | OpenAI-compatible (DeepSeek endpoint default)                                   | `DEEPSEEK_API_KEY`                                   |
| Qwen (Alibaba)            | `@robota-sdk/agent-provider/qwen`              | OpenAI-compatible (DashScope endpoint default)                                  | `DASHSCOPE_API_KEY`                                  |
| Gemma / OpenAI-compatible | `@robota-sdk/agent-provider/gemma`             | OpenAI-compatible (bring your own endpoint)                                     | none for local servers                               |

> **AI gateways:** Use the gateway's own provider — `OpenRouterProvider`, `GroqProvider` or
> `VercelAIGatewayProvider` — see [Gateway providers](#gateway-providers). A gateway with no provider
> of its own (LiteLLM, Azure OpenAI, vLLM) goes through the `OpenAIProvider` with its `baseURL`; an
> `openai` profile on another endpoint reports **unknown cost**, never OpenAI's list price.
>
> **Local models (Ollama, LM Studio, llama.cpp):** Use the `GemmaProvider` with a custom
> `baseURL`. See [Local LLM Setup](./local-llm.md) for a step-by-step guide.

---

## Request timeout

The providers that take a `timeout` when you construct them take a whole number of milliseconds from 1
to 2147483647, about 24 days, and throw a `ConfigurationError` for anything else. Leave the option out
to keep the default of the provider's client.

A `timeout` in the settings of a provider bounds how long a call to its model may be silent, 120 seconds
when it is not written. It is also the request timeout of the provider's client, except for Gemini, whose
client is given none. No number is refused there: one that is not positive sets no bound on silence and
leaves the client its default request timeout, one above 2147483647 is read as 2147483647, and a fraction
is rounded up to a whole millisecond.

---

## Browser hosts

A platform-neutral provider entry does not guarantee that every client configuration works in a
browser. The OpenAI and Anthropic SDK clients created by Robota from an `apiKey` reject browser
page use by default. Both providers also accept an injected `client` or `executor`; the host must
choose a suitable way to reach the service and protect credentials. A server-side proxy can keep
provider credentials on the server. Endpoint CORS and authentication still apply. The
OpenRouter browser connection below authorizes the Node-hosted CLI or App; it does not run the
provider client in the browser.

## Connect OpenRouter in the CLI or App

Choose **OpenRouter** during setup, or run `/provider add openrouter` in a session. Select **Browser**
to approve the connection on OpenRouter. Robota receives a local callback, exchanges the authorization
code for an API key, and saves the connection automatically. Choose the model after connecting; the
default is `anthropic/claude-sonnet-4.6`.

**API key** is available in the same setup. Use it in a pure terminal, SSH session or container where
the browser cannot reach Robota's local callback. You can also configure an environment reference:

```bash
__PRODUCT_CLI_NAME__ --configure-provider router --type openrouter \
  --model anthropic/claude-sonnet-4.6 --api-key-env OPENROUTER_API_KEY --set-current
```

Browser-issued and newly entered keys stay in the host credential store; settings retain a reference.
Environment references remain supported. Both methods use the same OpenRouter service and inference
endpoint. A profile of type `openai` that points at OpenRouter's URL still sends requests, but it is
a plain protocol client: it states no cost. Use type `openrouter` to see what each call cost.

The browser callback requires Robota and the browser on the same host. Cancellation or failure lets
you retry or choose API key. Connecting does not verify model access or account credits and does not
send a paid inference request. OpenRouter's [API key page](https://openrouter.ai/keys) lets you manage
keys issued during an interrupted setup.

---

## Anthropic

Claude models. Best for long-context tasks, code generation, and nuanced reasoning.

### Install

```bash
npm install @robota-sdk/agent-provider @anthropic-ai/sdk
```

`@anthropic-ai/sdk` is an optional peer dependency of `@robota-sdk/agent-provider`; install it next to
the package, and import the `Anthropic` client from it only if you build the client yourself (below).

### Basic usage

```typescript
import { AnthropicProvider } from '@robota-sdk/agent-provider/anthropic';

const provider = new AnthropicProvider({
  apiKey: process.env.ANTHROPIC_API_KEY!,
});
```

### Configuration options

| Option           | Type        | Required                                     | Description                                                                 |
| ---------------- | ----------- | -------------------------------------------- | --------------------------------------------------------------------------- |
| `apiKey`         | `string`    | Yes (unless `client` or `executor` provided) | Anthropic API key                                                           |
| `client`         | `Anthropic` | No                                           | Pre-built Anthropic SDK client                                              |
| `baseURL`        | `string`    | No                                           | Any Anthropic-Messages-API-compatible endpoint (proxy/gateway)              |
| `timeout`        | `number`    | No                                           | Request timeout in milliseconds, see [Request timeout](#request-timeout)    |
| `defaultModel`   | `string`    | No                                           | Model used when a request names none                                        |
| `executor`       | `IExecutor` | No                                           | Remote or local executor override                                           |
| `enableWebTools` | `boolean`   | No                                           | Attach Anthropic's server-side `web_search` tool to requests (default: off) |

A provider profile sets the same thing with `"options": { "nativeWebTools": { "webSearch": true } }`;
the CLI turns it on by default for an Anthropic or OpenAI profile that does not set
`nativeWebTools`, wherever that provider can run it. A Gemini profile has to ask for it, because
Google's terms attach conditions to showing and storing grounded results.

### With a pre-built client

<!-- doc-example-skip: imports the external `@anthropic-ai/sdk` package, which consumers install themselves -->

```typescript
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicProvider } from '@robota-sdk/agent-provider/anthropic';

const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
  maxRetries: 3,
});

const provider = new AnthropicProvider({ client });
```

---

## OpenAI

The OpenAI **protocol** client. Official OpenAI models (GPT and o-series) with native JSON mode,
structured outputs, and the Responses API — and, via `baseURL`, any OpenAI-compatible endpoint:
Azure OpenAI, vLLM, Ollama, LM Studio, LiteLLM. Off OpenAI's own endpoint the provider is a plain
protocol client: it states the usage the endpoint counted and **no cost** (the call's cost is unknown
and counted as unpriced), and OpenAI's list prices, effort levels and context windows do not apply.
State a model's window or price in the profile's `options.models` when you know it.

### Install

```bash
npm install @robota-sdk/agent-provider openai
```

### Basic usage

```typescript
import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';

const provider = new OpenAIProvider({
  apiKey: process.env.OPENAI_API_KEY!,
});
```

### Configuration options

| Option                      | Type                                       | Required                                     | Description                                                                                                                                                                                  |
| --------------------------- | ------------------------------------------ | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiKey`                    | `string`                                   | Yes (unless `client` or `executor` provided) | OpenAI API key                                                                                                                                                                               |
| `client`                    | `OpenAI`                                   | No                                           | Pre-built OpenAI SDK client                                                                                                                                                                  |
| `organization`              | `string`                                   | No                                           | OpenAI organization ID                                                                                                                                                                       |
| `baseURL`                   | `string`                                   | No                                           | Any OpenAI-compatible endpoint — gateways, Azure, vLLM, local                                                                                                                                |
| `defaultModel`              | `string`                                   | No                                           | Model used when a request names none                                                                                                                                                         |
| `timeout`                   | `number`                                   | No                                           | Request timeout in milliseconds, see [Request timeout](#request-timeout)                                                                                                                     |
| `apiSurface`                | `'responses' \| 'chat-completions'`        | No                                           | API surface (default: `responses` for OpenAI, `chat-completions` when `baseURL` is set)                                                                                                      |
| `responseFormat`            | `'text' \| 'json_object' \| 'json_schema'` | No                                           | Response format                                                                                                                                                                              |
| `jsonSchema`                | `IOpenAIJsonSchemaDefinition`              | No                                           | Schema for `responseFormat: 'json_schema'`                                                                                                                                                   |
| `reasoning`                 | `IOpenAIResponsesReasoningOptions`         | No                                           | Reasoning `effort` and `summary` for reasoning models (Responses API)                                                                                                                        |
| `store`                     | `boolean`                                  | No                                           | Whether OpenAI stores Responses API results                                                                                                                                                  |
| `includeEncryptedReasoning` | `boolean`                                  | No                                           | Include encrypted reasoning items for stateless continuation                                                                                                                                 |
| `strictTools`               | `boolean`                                  | No                                           | Strict function-parameter validation (rewrites tool schemas for strict mode)                                                                                                                 |
| `nativeWebTools`            | `IOpenAINativeWebToolsOptions`             | No                                           | Hosted `webSearch` on OpenAI's own Responses API; `true` throws on a custom endpoint or Chat Completions                                                                                     |
| `includeStreamUsage`        | `boolean`                                  | No                                           | Request token usage on streaming turns (default `true`; turn off for endpoints that reject it)                                                                                               |
| `parallelToolCalls`         | `boolean`                                  | No                                           | Sends the boolean as `parallel_tool_calls` (Chat Completions: only on requests with tools); omitted by default; cannot be combined with `executor`                                           |
| `extraBody`                 | `TOpenAICompatibleExtraBody`               | No                                           | JSON fields merged into every request body, for endpoint-specific options (a gateway's upstream settings); fields the provider manages are rejected; cannot be combined with `executor`      |
| `durableOperations`         | `boolean`                                  | No                                           | Sends an `Idempotency-Key` header with a fresh ID on each model request, kept across the SDK's retries, for gateways that deduplicate requests                                               |
| `payloadLogger`             | `IPayloadLogger`                           | No                                           | Receives a summary of each Chat Completions request (`ConsolePayloadLogger` in `@robota-sdk/agent-provider/openai/loggers`, `FilePayloadLogger` in `@robota-sdk/agent-provider/openai/node`) |
| `executor`                  | `IExecutor`                                | No                                           | Remote or local executor override                                                                                                                                                            |
| `logger`                    | `ILogger`                                  | No                                           | Internal logger (default: silent)                                                                                                                                                            |

### Through another OpenAI-compatible endpoint

Point `baseURL` at an OpenAI-compatible endpoint that has no provider of its own (LiteLLM, Azure
OpenAI, vLLM, Ollama) and use its model slug. Streaming and tool calling work unchanged; the slug is
passed to the endpoint verbatim. Setting `baseURL` switches the default `apiSurface` to
`chat-completions` for endpoint compatibility.

```typescript
import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';

const provider = new OpenAIProvider({
  apiKey: process.env.LITELLM_API_KEY!,
  baseURL: 'http://localhost:4000/v1',
  defaultModel: 'anthropic/claude-sonnet-4-5',
});
```

The calls of this provider report their token usage and an unknown cost. To have the CLI or an agent
show cost and a context maximum for such a model, state them in the profile:
`options.models["<model>"]` takes `contextWindow`, `maxOutput` and `price`.

### Gateway providers

OpenRouter, Groq and Vercel AI Gateway each have a provider on the shared OpenAI-compatible base
(`@robota-sdk/agent-provider/openai-compatible`). Each states its own cost: OpenRouter and Vercel AI
Gateway report the charge their reply states (a billed cost), and Groq reports its dated list price
(an estimate). Their definitions are in `createDefaultProviderDefinitions()`.

```typescript
import { OpenRouterProvider } from '@robota-sdk/agent-provider/openrouter';
import { GroqProvider } from '@robota-sdk/agent-provider/groq';
import { VercelAIGatewayProvider } from '@robota-sdk/agent-provider/vercel-ai-gateway';

const openrouter = new OpenRouterProvider({ apiKey: process.env.OPENROUTER_API_KEY! });
const groq = new GroqProvider({ apiKey: process.env.GROQ_API_KEY! });
const gateway = new VercelAIGatewayProvider({ apiKey: process.env.AI_GATEWAY_API_KEY! });
```

All three accept `extraBody` (typed `TOpenAICompatibleExtraBody`), `parallelToolCalls` and `models`
(stated limits and prices by model ID). A model none of them states a window for has no known
context window: usage then shows without a maximum.

### JSON output

```typescript
import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';

const provider = new OpenAIProvider({
  apiKey: process.env.OPENAI_API_KEY!,
  responseFormat: 'json_object',
});
```

### o-series reasoning

```typescript
import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';

const provider = new OpenAIProvider({
  apiKey: process.env.OPENAI_API_KEY!,
  reasoning: { effort: 'high', summary: 'auto' },
});
```

---

## Gemini

Google's Gemini models. Supports image generation, thinking mode, and native
multimodal inputs.

### Install

```bash
npm install @robota-sdk/agent-provider @google/genai
```

### Basic usage

```typescript
import { GeminiProvider } from '@robota-sdk/agent-provider/gemini';

const provider = new GeminiProvider({
  apiKey: process.env.GEMINI_API_KEY!,
});
```

### Configuration options

| Option                      | Type                                 | Required | Description                                                                              |
| --------------------------- | ------------------------------------ | -------- | ---------------------------------------------------------------------------------------- |
| `apiKey`                    | `string`                             | Yes      | Google AI API key                                                                        |
| `defaultModel`              | `string`                             | No       | Model used when a request names none                                                     |
| `enableWebTools`            | `boolean`                            | No       | Attach Google Search grounding (default: off); a profile sets `nativeWebTools.webSearch` |
| `responseMimeType`          | `'text/plain' \| 'application/json'` | No       | Response format                                                                          |
| `responseSchema`            | object                               | No       | Schema for JSON output                                                                   |
| `responseJsonSchema`        | object                               | No       | JSON Schema for structured output (instead of `responseSchema`)                          |
| `thinkingConfig`            | `IGeminiThinkingConfig`              | No       | Thinking mode settings                                                                   |
| `safetySettings`            | `IGeminiSafetySetting[]`             | No       | Per-category safety thresholds                                                           |
| `toolConfig`                | object                               | No       | Function-calling config passed to Gemini                                                 |
| `defaultResponseModalities` | `Array<'TEXT' \| 'IMAGE'>`           | No       | Default response modalities, e.g. text and image                                         |
| `imageCapableModels`        | `string[]`                           | No       | Models allowed to return images; others are refused                                      |
| `executor`                  | `IExecutor`                          | No       | Remote or local executor override                                                        |

### Thinking mode

```typescript
import { GeminiProvider } from '@robota-sdk/agent-provider/gemini';
import type { IGeminiThinkingConfig } from '@robota-sdk/agent-provider/gemini';

const thinkingConfig: IGeminiThinkingConfig = {
  includeThoughts: true,
  thinkingBudget: 8192,
};

const provider = new GeminiProvider({
  apiKey: process.env.GEMINI_API_KEY!,
  thinkingConfig,
});
```

---

## DeepSeek

DeepSeek models including the R-series reasoning models. Uses the OpenAI-compatible
API under the hood.

### Install

```bash
npm install @robota-sdk/agent-provider openai
```

### Basic usage

```typescript
import { DeepSeekProvider } from '@robota-sdk/agent-provider/deepseek';

const provider = new DeepSeekProvider({
  apiKey: process.env.DEEPSEEK_API_KEY!,
});
```

### Configuration options

| Option            | Type                                              | Required                                     | Description                                                              |
| ----------------- | ------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------ |
| `apiKey`          | `string`                                          | Yes (unless `client` or `executor` provided) | DeepSeek API key                                                         |
| `client`          | `OpenAI`                                          | No                                           | Pre-built OpenAI SDK client pointed at DeepSeek                          |
| `baseURL`         | `string`                                          | No                                           | Default: `https://api.deepseek.com`                                      |
| `defaultModel`    | `string`                                          | No                                           | Default: `deepseek-v4-flash`                                             |
| `thinking`        | `'enabled' \| 'disabled'`                         | No                                           | Enable extended thinking                                                 |
| `reasoningEffort` | `'low' \| 'medium' \| 'high' \| 'xhigh' \| 'max'` | No                                           | Reasoning depth                                                          |
| `timeout`         | `number`                                          | No                                           | Request timeout in milliseconds, see [Request timeout](#request-timeout) |
| `executor`        | `IExecutor`                                       | No                                           | Remote or local executor override                                        |
| `logger`          | `ILogger`                                         | No                                           | Internal logger                                                          |

### Reasoning model with extended thinking

```typescript
import { DeepSeekProvider } from '@robota-sdk/agent-provider/deepseek';

const provider = new DeepSeekProvider({
  apiKey: process.env.DEEPSEEK_API_KEY!,
  thinking: 'enabled',
  reasoningEffort: 'high',
});
```

---

## Qwen (Alibaba Cloud)

Alibaba's Qwen models, accessed via DashScope. Supports built-in web search and
web extraction tools.

### Install

```bash
npm install @robota-sdk/agent-provider openai
```

### Basic usage

```typescript
import { QwenProvider } from '@robota-sdk/agent-provider/qwen';

const provider = new QwenProvider({
  apiKey: process.env.DASHSCOPE_API_KEY!,
});
```

### Configuration options

| Option             | Type                          | Required                                     | Description                                                              |
| ------------------ | ----------------------------- | -------------------------------------------- | ------------------------------------------------------------------------ |
| `apiKey`           | `string`                      | Yes (unless `client` or `executor` provided) | DashScope API key                                                        |
| `client`           | `OpenAI`                      | No                                           | Pre-built OpenAI SDK client pointed at DashScope                         |
| `baseURL`          | `string`                      | No                                           | Regional endpoint (see below)                                            |
| `responsesBaseURL` | `string`                      | No                                           | Endpoint for DashScope's Responses-compatible API                        |
| `defaultModel`     | `string`                      | No                                           | Default: `qwen-plus`                                                     |
| `builtInWebTools`  | `IQwenBuiltInWebToolsOptions` | No                                           | Qwen-native web search / web fetch                                       |
| `timeout`          | `number`                      | No                                           | Request timeout in milliseconds, see [Request timeout](#request-timeout) |
| `executor`         | `IExecutor`                   | No                                           | Remote or local executor override                                        |
| `logger`           | `ILogger`                     | No                                           | Internal logger                                                          |

### Regional endpoints

DashScope has region-specific endpoints. The default is Singapore
(`https://dashscope-intl.aliyuncs.com/compatible-mode/v1`). `QWEN_PROVIDER_BASE_URLS` holds the
endpoints for `singapore`, `usVirginia`, `beijing` and `hongKong`:

```typescript
import { QwenProvider } from '@robota-sdk/agent-provider/qwen';
import { QWEN_PROVIDER_BASE_URLS } from '@robota-sdk/agent-provider/qwen';

const provider = new QwenProvider({
  apiKey: process.env.DASHSCOPE_API_KEY!,
  baseURL: QWEN_PROVIDER_BASE_URLS.usVirginia,
});
```

### Native web tools

```typescript
import { QwenProvider } from '@robota-sdk/agent-provider/qwen';

const provider = new QwenProvider({
  apiKey: process.env.DASHSCOPE_API_KEY!,
  builtInWebTools: { webSearch: true, webFetch: true },
});
```

---

## Gemma / OpenAI-Compatible

A generic OpenAI-compatible provider. Use it for:

- **Ollama**, **LM Studio** and the **llama.cpp** server (local)
- Any other endpoint that implements the OpenAI Chat Completions API

In the `__PRODUCT_CLI_NAME__` CLI this is the provider type `gemma`, listed in setup as
"Ollama / LM Studio / llama.cpp"; its setup defaults are LM Studio's `http://localhost:1234/v1` and
the model `supergemma4-26b-uncensored-v2`. When no server key is configured, the CLI gives the client
library the placeholder key `lm-studio`.

### Install

```bash
npm install @robota-sdk/agent-provider openai
```

### Basic usage

```typescript
import { GemmaProvider } from '@robota-sdk/agent-provider/gemma';

const provider = new GemmaProvider({
  apiKey: 'any-value', // many local servers do not validate this
  baseURL: 'http://localhost:11434/v1', // Ollama default
  defaultModel: 'llama3.2',
});
```

### Configuration options

| Option         | Type        | Required                                     | Description                                                                        |
| -------------- | ----------- | -------------------------------------------- | ---------------------------------------------------------------------------------- |
| `apiKey`       | `string`    | Yes (unless `client` or `executor` provided) | API key; most local servers do not validate it, so any non-empty placeholder works |
| `baseURL`      | `string`    | No                                           | Server URL including `/v1` path                                                    |
| `defaultModel` | `string`    | No                                           | Model name as recognised by the server                                             |
| `timeout`      | `number`    | No                                           | Request timeout in milliseconds, see [Request timeout](#request-timeout)           |
| `client`       | `OpenAI`    | No                                           | Pre-built OpenAI SDK client                                                        |
| `executor`     | `IExecutor` | No                                           | Remote or local executor override                                                  |
| `logger`       | `ILogger`   | No                                           | Internal logger                                                                    |

### LM Studio

```typescript
import { GemmaProvider } from '@robota-sdk/agent-provider/gemma';

const provider = new GemmaProvider({
  apiKey: 'lm-studio',
  baseURL: 'http://localhost:1234/v1',
  defaultModel: 'gemma-3-12b', // the model name LM Studio shows for the loaded model
});
```

See the [Local LLM Setup guide](./local-llm.md) for Ollama, LM Studio, and
llama.cpp configuration details.

---

## Other provider packages

- **`@robota-sdk/agent-provider/bytedance`** — `BytedanceProvider`, a video-generation provider for
  ByteDance ModelArk (Seedance). It implements `IVideoGenerationProvider` (`createVideo`,
  `getVideoJob`, `cancelVideoJob`) rather than the chat `IAIProvider`, so it is not an agent's chat
  model.
- **`@robota-sdk/agent-provider/openai-compatible`** — the shared OpenAI-compatible protocol layer
  (message and tool conversion, request building, response parsing, stream assembly) that `openai`,
  `deepseek`, `qwen`, `gemma`, `openrouter`, `groq` and `vercel-ai-gateway` build on. Use it to write a provider for your own OpenAI-compatible
  endpoint.
- **`@robota-sdk/agent-provider/builtin`** — `createDefaultProviderDefinitions()`, the provider
  definitions (setup steps, defaults, model catalogs) the `__PRODUCT_CLI_NAME__` CLI offers for `anthropic`,
  `openai`, `gemini`, `gemma`, `qwen`, `deepseek`, `openrouter`, `groq` and `vercel-ai-gateway`, and
  `createDefaultMediaProviderDefinitions()` for the Gemini image and Seedance video providers. Use it
  when your own host wants the same settings-driven provider selection. It imports every provider
  subpath, so install all three vendor SDKs next to it.

---

## Switching Providers

Because all providers implement `IAIProvider`, switching is a one-line change:

```typescript
import { ConversationAgent } from '@robota-sdk/agent-core';
import { AnthropicProvider } from '@robota-sdk/agent-provider/anthropic';
import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';
import { GeminiProvider } from '@robota-sdk/agent-provider/gemini';

// Register multiple providers — agent picks the right one from defaultModel.provider
const agent = new ConversationAgent({
  name: 'MultiProviderAgent',
  aiProviders: [
    new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY! }),
    new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY! }),
    new GeminiProvider({ apiKey: process.env.GEMINI_API_KEY! }),
  ],
  defaultModel: {
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
  },
  systemMessage: 'You are a helpful assistant.',
});

// Use default provider
const r1 = await agent.run('Summarise this document.');

// Switch provider and model at runtime — no other code changes needed
agent.setModel({ provider: 'openai', model: 'gpt-4o' });
const r2 = await agent.run('Now translate that summary to French.');

// Switch to Gemini
agent.setModel({ provider: 'gemini', model: 'gemini-2.0-flash' });
const r3 = await agent.run('Rate the translation quality.');
```

With `createQuery` and `createAgentRuntime`, pass a different provider object at construction time,
together with a `model` it serves.

---

## Related

- [Local LLM Setup](./local-llm.md) — run models locally with Ollama, LM Studio or llama.cpp
- [Getting Started](../getting-started/README.md) — your first agent
- [Embedding agent-framework](./embedding.md) — server, bot, and serverless patterns
