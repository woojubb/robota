# 5-Minute Quick Start

Two ways to use the same agent foundation: the CLI, or the SDK in your own code.

## Prerequisites

- Node.js 22.12 or later (`node --version`)
- An API key for a model provider. The examples on this page use Anthropic
  ([platform.claude.com](https://platform.claude.com/settings/keys)). No key? The CLI can use a local
  model instead — see [Local LLM Setup](./guide/local-llm.md).

## Option A — Run the CLI

```bash
# No install needed
npx @robota-sdk/agent-cli
```

On first run, the CLI asks whether you have an API key, then either configures that provider, walks
you through getting a free Gemini key, connects to a local model server (LM Studio) or connects to
OpenRouter. If `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `DASHSCOPE_API_KEY`, `DEEPSEEK_API_KEY` or
`OPENROUTER_API_KEY` is already set and no provider is configured, it skips the questions and starts
with that provider's default model. Then it opens the interactive terminal UI.

Tip: in the terminal UI, `/workflows create "<describe a multi-step task>"` asks the model to design a
DAG workflow from your description, saves it under `.workflows/` once you confirm, and runs it. See the
[CLI reference](./guide/cli.md#workflows-workflows).

## Option B — Use the SDK in your code

```bash
npm install @robota-sdk/agent-framework @robota-sdk/agent-tools @robota-sdk/agent-provider @anthropic-ai/sdk
```

Save this as `agent.mts` and run it with `npx tsx agent.mts`:

```typescript
import { createQuery } from '@robota-sdk/agent-framework';
import { createNodeFrameworkHost } from '@robota-sdk/agent-framework/node';
import {
  createAnthropicProvider,
  DEFAULT_ANTHROPIC_PROVIDER_MODEL,
} from '@robota-sdk/agent-provider/anthropic';
import { createDefaultTools } from '@robota-sdk/agent-tools/defaults';

// The framework runs on the platform you pass as `host`. On Node, createNodeFrameworkHost lends the
// files, processes and environment, and createDefaultTools is the set of built-in tools. createQuery
// returns a function that runs one prompt, with the tools the host builds, and resolves with the
// reply. cwd is the absolute directory the tools work in; it has no default. permissionMode defaults
// to 'default': reads and searches run, and with no permissionHandler a call that would ask for
// approval (an edit, a shell command) is denied. Pass permissionMode: 'bypassPermissions' for
// unattended runs. The framework has no default model: you name the one to request, here the one
// the Anthropic provider package recommends.
const query = createQuery({
  host: createNodeFrameworkHost({ createDefaultTools }),
  cwd: process.cwd(),
  provider: createAnthropicProvider({
    apiKey: process.env.ANTHROPIC_API_KEY,
  }),
  model: DEFAULT_ANTHROPIC_PROVIDER_MODEL,
});

const response = await query('Hello, what can you do?');
console.log(response);
```

Pass `model` to `createQuery` with every provider: without it the query uses the model the current
provider profile of a settings file names, and when none names one it fails with an error that says
so. Without a `projectAccess` decision it also runs Restricted: the project's `AGENTS.md`,
`CLAUDE.md` and settings are not loaded. A host that lends no `createDefaultTools` (`host: {}`)
gives the query no built-in tools. The
[SDK guide](./guide/sdk.md) covers all three.

## Use another provider

`InteractiveSession` takes the host, the provider and the model to use:

```typescript
import { InteractiveSession } from '@robota-sdk/agent-framework';
import { createNodeFrameworkHost } from '@robota-sdk/agent-framework/node';
import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';
import { createDefaultTools } from '@robota-sdk/agent-tools/defaults';

const session = new InteractiveSession({
  host: createNodeFrameworkHost({ createDefaultTools }),
  cwd: process.cwd(),
  provider: new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY }),
  model: 'gpt-5.1',
});

const turn = await session.submit('Hello, what can you do?');
const { response } = await turn.completed;
console.log(response);
```

Supported providers: Anthropic, OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Groq, Vercel AI Gateway, and any OpenAI-compatible
endpoint, including local servers such as Ollama and LM Studio. Install the vendor SDK of the provider
you import: `openai` for OpenAI, DeepSeek, Qwen and Gemma, `@google/genai` for Gemini.

**Through an AI gateway** (Vercel AI Gateway, OpenRouter, Groq): use the gateway's own provider
(`@robota-sdk/agent-provider/vercel-ai-gateway`, `/openrouter`, `/groq`) and pass a gateway model
slug — non-OpenAI models included. Streaming and tool calling use the same chat-completions
protocol, and the provider states what each call cost. A gateway with no provider of its own
(LiteLLM, Azure OpenAI, vLLM) goes through the OpenAI provider with a `baseURL`; its calls report
tokens and an unknown cost:

```typescript
import { InteractiveSession } from '@robota-sdk/agent-framework';
import { createNodeFrameworkHost } from '@robota-sdk/agent-framework/node';
import { VercelAIGatewayProvider } from '@robota-sdk/agent-provider/vercel-ai-gateway';
import { createDefaultTools } from '@robota-sdk/agent-tools/defaults';

const session = new InteractiveSession({
  host: createNodeFrameworkHost({ createDefaultTools }),
  cwd: process.cwd(),
  provider: new VercelAIGatewayProvider({ apiKey: process.env.AI_GATEWAY_API_KEY }),
  model: 'anthropic/claude-sonnet-4-5',
});
```

See [Providers Reference — Gateway providers](./guide/providers.md#gateway-providers) and
[Through another OpenAI-compatible endpoint](./guide/providers.md#through-another-openai-compatible-endpoint)
for the LiteLLM and Azure variants.

## Next steps

- [Getting Started](./getting-started/README.md) — tools, provider switching and sessions, step by step
- [CLI reference](./guide/cli.md) — flags, slash commands and permission modes
- [Providers](./guide/providers.md) — every provider and its options
- [Permissions and hooks](./guide/permissions-and-hooks.md) — control which tool calls run
- [Using the SDK](./guide/sdk.md) — `InteractiveSession`, `createQuery()`, sessions and transports
