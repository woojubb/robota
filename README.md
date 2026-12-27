# Robota — An adaptable foundation for AI agents

Use Robota to work on code, keep track of personal tasks, or answer visitors.
You can also build your own agent with the TypeScript SDK.

[![agent-core npm version](https://img.shields.io/npm/v/%40robota-sdk/agent-core?label=agent-core)](https://www.npmjs.com/package/@robota-sdk/agent-core)
[![agent-cli npm version](https://img.shields.io/npm/v/%40robota-sdk/agent-cli?label=agent-cli)](https://www.npmjs.com/package/@robota-sdk/agent-cli)
[![agent-core weekly downloads](https://img.shields.io/npm/dw/%40robota-sdk/agent-core?label=agent-core%20downloads%2Fweek)](https://www.npmjs.com/package/@robota-sdk/agent-core)
[![Node.js >=22.12.0](https://img.shields.io/badge/Node.js-%E2%89%A522.12.0-339933?logo=nodedotjs&logoColor=white)](./content/guide/runtime-migration.md)
[![Latest GitHub release](https://img.shields.io/github/v/release/woojubb/robota)](https://github.com/woojubb/robota/releases/latest)
[![AGPL-3.0 OR Commercial license](https://img.shields.io/badge/license-AGPL--3.0%20OR%20Commercial-blue)](./LICENSING.md)

[Docs](https://docs.robota.io/en/) · [Packages](https://docs.robota.io/en/packages/) · [SDK Quick Start](#quick-start-embed-an-agent) · [CLI Quick Start](#use-the-cli-coding-assistant) · [Releases](https://github.com/woojubb/robota/releases)

## Choose where to start

| What you want to do | Start here | Who runs it and stores your data |
| --- | --- | --- |
| Work on a codebase | With Node.js 22.12 or later, run `npx @robota-sdk/agent-cli` in your project folder. Or [download the desktop app](https://github.com/woojubb/robota/releases/latest). | The agent runs on your machine. The [model provider or local server](./content/guide/providers.md) you choose receives the prompts. |
| Remember details and get reminders | Sign in to [Robota Desk](https://desk.robota.io/) with your email. | Desk hosts your conversations, memories, and reminders under your account. |
| Run your own assistant with a library and scheduled goals | Set up the [Personal Agent](./content/guide/personal-agent.md) from source or with [Docker](./docker/personal-agent/README.md). | You run the service, choose the model, and back up its state. It has its own web address and access code. |
| Answer visitors' questions from material you provide | Create an agent in [Robota Front Desk](https://frontdesk.robota.io/) and share a link or embed it on your site. | Front Desk hosts the chat. Visitors need no account. The agent owner can read their conversations. |

### Choose a client for your codebase

- **Robota CLI.** [Run the CLI](#use-the-cli-coding-assistant) in your project folder to work in the terminal.
  The npm CLI also offers an optional [local browser view](./content/guide/gui.md#in-a-browser).
  Run `npx @robota-sdk/agent-cli --serve --open` and enter the code printed in the terminal.
  This separate session runs on your computer until you stop the command.
- **Robota desktop app.** [Download the installer](https://github.com/woojubb/robota/releases/latest)
  and [open a folder](./content/guide/gui.md#the-desktop-app). The app includes its own runtime and needs
  no separate CLI installation. Its workspace daemon keeps running after you close the window.
  If you also use the CLI, run `robota --attach` in that folder to join the same session.

To follow an interactive CLI session on another device, [set up a remote page and signaling relay](./content/guide/devices-and-remote.md#prerequisites)
you control. Run `/remote-control` in the CLI, open the pairing link, and approve the connection
at the host terminal. The agent keeps running on that computer.

To add an agent to your app, [start with the SDK](#quick-start-embed-an-agent).
For a one-off task in CI, [run the CLI in print mode](./content/integrations/github-action.md).

> Evaluating with an AI agent? Start at [`llms.txt`](./llms.txt) — the consumer map (minimal
> package set, capabilities, behavior contracts).

## Quick start: embed an agent

Install `agent-core` and a provider package to run an agent. This Node.js example requires
Node.js 22.12 or later and an `ANTHROPIC_API_KEY` environment variable. Packages declare that
minimum for Node installations; runtime requirements depend on the entry and host. See the [providers guide](./content/guide/providers.md) for other providers and local
model servers.

```bash
npm install @robota-sdk/agent-core @robota-sdk/agent-provider @anthropic-ai/sdk
```

Save this example as `agent.mjs`:

```javascript
import { ConversationAgent } from '@robota-sdk/agent-core';
import { AnthropicProvider } from '@robota-sdk/agent-provider/anthropic';

const agent = new ConversationAgent({
  name: 'MyAgent',
  aiProviders: [new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY })],
  defaultModel: {
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
  },
  systemMessage: 'You are a helpful assistant.',
});

const response = await agent.run('Hello!');
console.log(response);
```

Run `node agent.mjs`. The model's response appears in the console. The text depends on the model.

[Runtime migration and compatibility](./content/guide/runtime-migration.md)

### Add a tool

`createZodFunctionTool` validates the model's arguments against a zod schema before your function
runs, and types the function's input from that schema. In addition to the packages above, install
`agent-tools` and Zod 4:

```bash
npm install @robota-sdk/agent-tools zod@4
```

Save this example as `weather.mjs`:

```javascript
import { ConversationAgent } from '@robota-sdk/agent-core';
import { AnthropicProvider } from '@robota-sdk/agent-provider/anthropic';
import { createZodFunctionTool } from '@robota-sdk/agent-tools';
import { z } from 'zod';

const getWeather = createZodFunctionTool(
  'getWeather',
  'Get the current weather for a city',
  z.object({ city: z.string() }),
  async ({ city }) => `It is sunny in ${city}.`,
);

const agent = new ConversationAgent({
  name: 'WeatherAgent',
  aiProviders: [new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY })],
  defaultModel: { provider: 'anthropic', model: 'claude-sonnet-4-6' },
  tools: [getWeather],
});

const answer = await agent.run('What is the weather in Seoul?');
console.log(answer);
```

Run `node weather.mjs` to see the response.

Any OpenAI-compatible endpoint works too — AI gateways, Azure, vLLM, local servers — through the
OpenAI provider's `baseURL` (see the [providers guide](./content/guide/providers.md)).

### Run a query with built-in tools

`agent-framework` provides `createQuery` with built-in tools and permission checks. Install it with
the Anthropic provider:

```bash
npm install @robota-sdk/agent-framework @robota-sdk/agent-tools @robota-sdk/agent-provider @anthropic-ai/sdk
```

With `ANTHROPIC_API_KEY` set, save this example as `query.mjs`. It shuts down the session when the
query finishes:

```javascript
import { createQuery } from '@robota-sdk/agent-framework';
import { createNodeFrameworkHost } from '@robota-sdk/agent-framework/node';
import { AnthropicProvider } from '@robota-sdk/agent-provider/anthropic';
import { createDefaultTools } from '@robota-sdk/agent-tools/defaults';

const query = createQuery({
  host: createNodeFrameworkHost({ createDefaultTools }),
  cwd: process.cwd(),
  provider: new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY }),
  model: 'claude-sonnet-4-6',
});
try {
  console.log(await query('List all TypeScript files in src/'));
} finally {
  await query.shutdown();
}
```

Run `node query.mjs` to see the response.

`createQuery` runs in the `default` permission mode: with nobody to approve, a tool call that would
ask for permission is denied. Without `projectAccess`, a query runs Restricted: it uses its tools in
`cwd` but loads no project context, settings, memory or session files. See the
[SDK guide](./content/guide/sdk.md) for sessions, permission modes, and `InteractiveSession`.

### Use the CLI coding assistant

```bash
# Try the CLI built from these libraries (no install needed)
npx @robota-sdk/agent-cli

# Or install globally
npm install -g @robota-sdk/agent-cli
robota
```

**No Node.js? Install the standalone binary** (macOS / Linux / Windows — nothing else required):

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/woojubb/robota/main/scripts/install.sh | bash
```

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/woojubb/robota/main/scripts/install.ps1 | iex
```

The installer detects your OS and CPU, downloads the matching binary from the latest
[GitHub release](https://github.com/woojubb/robota/releases), verifies its SHA-256 checksum, and
installs `robota` to `~/.robota/bin` (on Windows, `%LOCALAPPDATA%\robota\bin`, which it adds to your
user PATH; on macOS/Linux it prints the `PATH` line to add if needed). To install a specific release,
set `PROJECT_RELEASE_VERSION` to its version or tag, e.g.
`curl -fsSL … | PROJECT_RELEASE_VERSION=<version> bash`. The macOS binaries are signed and
notarized; the Windows binary is unsigned, so Windows may warn.

> APIs may change. See
> [CHANGELOG.md](./CHANGELOG.md) for upgrade notes.

> **macOS users**: Korean/CJK IME input may crash macOS Terminal.app. Use
> **[iTerm2](https://iterm2.com/)** instead.

## What You Can Build With It

- **Multi-provider agents with fallback** — Anthropic, OpenAI, Google Gemini, DeepSeek, Qwen and
  Gemma, plus OpenRouter and any OpenAI-compatible endpoint. `FallbackProvider` (`agent-framework`) moves a turn to
  another model when the primary is overloaded or failing; the CLI exposes it as `--fallback-model`.
  [Providers guide](./content/guide/providers.md)
- **Tools with runtime validation** — zod-validated function tools, plus built-in coding tools
  (shell, read, write, edit, glob, grep and web fetch).
  [Building agents](./content/guide/building-agents.md)
- **Permissions, hooks and sandboxing** — permission modes (`plan`, `default`, `acceptEdits`,
  `bypassPermissions`, `auto`), allow/ask/deny rules, lifecycle hooks, and an OS-level sandbox for
  shell commands (bubblewrap on Linux/WSL2, Seatbelt on macOS).
  [Permissions and hooks](./content/guide/permissions-and-hooks.md)
- **Sessions and a workspace daemon** — saved, resumable and forkable sessions; background
  sessions that outlive the terminal; and one long-lived runtime per workspace
  (`robota daemon start`) that the desktop app and the full terminal UI (`robota --attach`) connect to.
  [Sessions and daemon](./content/guide/sessions-and-daemon.md)
- **MCP, both directions** — connect to MCP servers (stdio or remote, including OAuth sign-in) with
  `agent-mcp`, and serve a Robota session as an MCP server with `agent-transport/mcp`
  (`robota mcp serve`). [MCP guide](./content/guide/mcp.md)
- **Devices and remote control** — link your own devices, send messages and files between
  sessions, hand a session off to another device, and co-drive a session from a browser over
  pairing-gated peer-to-peer WebRTC. [Devices and remote](./content/guide/devices-and-remote.md)
- **Plugins and events** — lifecycle plugins for conversation history, logging, usage,
  performance, error handling, execution analytics and webhooks, on the same plugin contract you can
  implement yourself. [Plugins guide](./content/guide/plugins.md)

## Architecture

**Our agents develop and advance our agents.** [VISION.md](./VISION.md) explains that goal.
The CLI and apps assemble the same libraries you can use in your own product.
[ARCHITECTURE.md](./ARCHITECTURE.md) explains which layers each package can depend on.

```
agent-cli                              ← Product interface: terminal AI coding assistant
agent-product                          ← Product composition: profiles, capability packs, slash commands, presets, the coding pack
agent-ui-terminal · agent-ui-web       ← Terminal UI (React + Ink); browser session surface (React)
agent-transport                        ← Wire protocol and carriers: ws, http, mcp, acp, webrtc, link
  ↓
agent-framework                        ← Assembly: InteractiveSession, createQuery(), createAgentRuntime()
  ↓
agent-session · agent-executor         ← Session lifecycle; background tasks and subagents
agent-tools                            ← Tool factories and the default tool set
agent-mcp · agent-plugin               ← MCP client; lifecycle plugins
agent-provider                         ← One subpath per provider vendor
  ↓
agent-interface · agent-os               ← Type contracts shared across layers; Node host primitives
agent-core                             ← Foundation: ConversationAgent engine, provider/tool/plugin contracts, permissions
```

## Packages

Every package below is published on npm under `@robota-sdk/` and has its own version. An SDK package
installs the others it needs at exactly the versions it was built with.
The [packages index](https://docs.robota.io/en/packages/) on the docs site covers each one.

**Start here (embedding):**

| Package                                                                                  | Description                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@robota-sdk/agent-core`](https://www.npmjs.com/package/@robota-sdk/agent-core)         | `ConversationAgent`: run/runStream, history, tool calling, structured output, plugins                                                                                                                                   |
| [`@robota-sdk/agent-provider`](https://www.npmjs.com/package/@robota-sdk/agent-provider) | Anthropic, OpenAI, Gemini, DeepSeek, Qwen, Gemma and ByteDance providers, one subpath per vendor, the shared OpenAI-compatible protocol base, and the built-in provider definitions, including OpenRouter (`./builtin`) |
| [`@robota-sdk/agent-tools`](https://www.npmjs.com/package/@robota-sdk/agent-tools)       | Zod-validated function tools, built-in tool factories, sandbox ports, and the default tool set (`./defaults`: `createDefaultTools`)                                                                                     |

**App assembly** — sessions, permissions, runtime:

| Package                                                                                                    | Description                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@robota-sdk/agent-framework`](https://www.npmjs.com/package/@robota-sdk/agent-framework)                 | Assembly layer: `InteractiveSession`, `createQuery()`, `createAgentRuntime()`, config/context loading                                                                                                                              |
| [`@robota-sdk/agent-session`](https://www.npmjs.com/package/@robota-sdk/agent-session)                     | `Session`: permission-gated tool execution, hooks, context tracking, compaction, persistence                                                                                                                                       |
| [`@robota-sdk/agent-executor`](https://www.npmjs.com/package/@robota-sdk/agent-executor)                   | Background task lifecycle, queueing and cancellation; subagent job orchestration                                                                                                                                                   |
| [`@robota-sdk/agent-subagent-runner`](https://www.npmjs.com/package/@robota-sdk/agent-subagent-runner)     | Optional runner that executes subagents in child processes                                                                                                                                                                         |
| [`@robota-sdk/agent-mcp`](https://www.npmjs.com/package/@robota-sdk/agent-mcp)                             | MCP client: server definitions, activation, connections, tool catalog, OAuth sign-in                                                                                                                                               |
| [`@robota-sdk/agent-plugin`](https://www.npmjs.com/package/@robota-sdk/agent-plugin)                       | Lifecycle plugins: history, logging, usage, performance, errors, analytics, webhooks                                                                                                                                               |
| [`@robota-sdk/agent-session-analytics`](https://www.npmjs.com/package/@robota-sdk/agent-session-analytics) | Session-log timing and usage analysis and reports                                                                                                                                                                                  |
| [`@robota-sdk/agent-telemetry-otel`](https://www.npmjs.com/package/@robota-sdk/agent-telemetry-otel)       | OpenTelemetry spans and GenAI metrics for agent runs and live prompt traces, GenAI or `agent.*` names                                                                                                                              |
| [`@robota-sdk/agent-os`](https://www.npmjs.com/package/@robota-sdk/agent-os)                               | Node host primitives, one subpath per primitive: bounded root-relative file reads (`./file-authority`), operation locks, ownership markers and process-owned folders (`./node-lock`), child-process tree termination (`./process`) |
| [`@robota-sdk/agent-keyring`](https://www.npmjs.com/package/@robota-sdk/agent-keyring)                     | Key custody and public-key sealing for secure conversations (`node:crypto` only)                                                                                                                                                   |
| [`@robota-sdk/agent-organization`](https://www.npmjs.com/package/@robota-sdk/agent-organization)           | Dependency-free canonical JSON and organization resource budget contracts, with runtime validators                                                                                                                                 |

**Multi-agent conversation** — coordinate independent agents and people in a shared conversation:

| Package                                                                                                    | Description                                                                                  |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [`@robota-sdk/agent-roundtable`](https://www.npmjs.com/package/@robota-sdk/agent-roundtable)               | Selects turns, runs parallel groups, publishes to a shared transcript; no model, no provider |
| [`@robota-sdk/agent-roundtable-robota`](https://www.npmjs.com/package/@robota-sdk/agent-roundtable-robota) | Runs a Robota `Session` or plain `Robota` agent as a roundtable participant or selector      |

**Product composition** — build your own product on the same runtime:

| Package                                                                                  | Description                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`@robota-sdk/agent-product`](https://www.npmjs.com/package/@robota-sdk/agent-product)   | `assembleProduct(profile)`: a product from a declarative profile; one subpath each for the `ICapabilityPack` contract, presets and output styles, slash-command modules and the coding pack (`./capability-pack`, `./preset`, `./command`, `./coding`) |
| [`@robota-sdk/product-config`](https://www.npmjs.com/package/@robota-sdk/product-config) | Explicit product configuration contracts and host loading                                                                                                                                                                                              |

**Transports and UI** — put a session behind a protocol or a screen:

| Package                                                                                              | Description                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@robota-sdk/agent-transport`](https://www.npmjs.com/package/@robota-sdk/agent-transport)           | Carrier-neutral wire protocol, session dispatch and delivery (`./client`, `./node`), and one subpath per carrier: `./ws`, `./http`, `./mcp`, `./acp`, `./webrtc`, `./link` |
| [`@robota-sdk/agent-remote-pairing`](https://www.npmjs.com/package/@robota-sdk/agent-remote-pairing) | Pairing and DTLS-fingerprint channel binding for peer-to-peer connections                                                                                                  |
| [`@robota-sdk/agent-ui-terminal`](https://www.npmjs.com/package/@robota-sdk/agent-ui-terminal)       | Terminal UI (React + Ink)                                                                                                                                                  |
| [`@robota-sdk/agent-ui-web`](https://www.npmjs.com/package/@robota-sdk/agent-ui-web)                 | Browser-safe React session surface, wire reducer and WebSocket client for a consumer-owned agent renderer (`./client`, `./styles/theme.css`, `./styles/surface.css`)       |

**Contracts** — type contracts shared across layers:

| Package                                                                                    | Description                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@robota-sdk/agent-interface`](https://www.npmjs.com/package/@robota-sdk/agent-interface) | Type contracts, one subpath per family: `session`, `session-mobility`, `command`, `execution`, `analytics`, `transport`, `tui`; test doubles under `session/testing` and `transport/testing` |

**Agent interface:**

| Package                                                                        | Description                                                                              |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| [`@robota-sdk/agent-cli`](https://www.npmjs.com/package/@robota-sdk/agent-cli) | `robota`: interactive terminal AI coding assistant, published as a self-contained bundle |

## Documentation

Full documentation lives at **[docs.robota.io](https://docs.robota.io/en/)**.

- [Getting Started](https://docs.robota.io/en/getting-started/) and the [Quick Start](https://docs.robota.io/en/quickstart/)
- [Building Agents](https://docs.robota.io/en/guide/building-agents/)
- [SDK Usage](https://docs.robota.io/en/guide/sdk/)
- [Providers](https://docs.robota.io/en/guide/providers/)
- [Permissions and Hooks](https://docs.robota.io/en/guide/permissions-and-hooks/)
- [Sessions and Daemon](https://docs.robota.io/en/guide/sessions-and-daemon/)
- [The GUI and the Desktop App](https://docs.robota.io/en/guide/gui/)
- [Devices and Remote Control](https://docs.robota.io/en/guide/devices-and-remote/)
- [MCP](https://docs.robota.io/en/guide/mcp/)
- [CLI Reference](https://docs.robota.io/en/guide/cli/)
- [Examples](https://docs.robota.io/en/examples/)
- [Packages](https://docs.robota.io/en/packages/)
- [Development](https://docs.robota.io/en/development/)

## Repository Scope

The [SDK packages](#packages) run inside your application. For a hosted runtime, use the
[Platform HTTP API](./content/guide/hosted-platform.md) with a project key on your server.
Your app manages its users and decides what to send. The [starter app](./apps/starter-nextjs/docs/README.md)
and [examples](./content/examples/README.md) are sample code.

The [composite GitHub Action](./apps/action/docs/README.md) wraps the CLI and has no published action tag.
Use `robota --safe-mode -p` with a prompt in unattended workflows. The CLI bundles the
separately maintained library behind `/workflows`.

For deployments, see the runbooks for [Platform](./apps/agent-server/docs/README.md),
[Desk](./apps/assistant/docs/README.md), and [Front Desk](./apps/agent-desk/docs/README.md).
The [multi-account host](./docker/personal-agent-host/README.md) runs one Personal Agent per account
on your server. Its administrator can access the accounts' model keys.

The [signaling relay](./apps/remote-signaling/docs/README.md) helps the
[remote browser client](./apps/agent-web/docs/DEPLOYMENT.md) connect to a running CLI.
The desktop and local browser share the private [GUI package](./packages/agent-gui-web/docs/README.md).
The [package index](https://docs.robota.io/en/packages/) identifies which workspace packages ship on npm.

## Contributing

```bash
pnpm install
pnpm build
pnpm test
```

Development needs Node.js 22 (22.23.5 or a later 22.x release) and pnpm 10.34.9. See [CONTRIBUTING.md](./CONTRIBUTING.md) for the
workflow, the checks a pull request must pass, and the commit format.

To package the built-in desktop app locally on Linux, install Bun and run these commands from a clean checkout:

```bash
pnpm install --frozen-lockfile
pnpm build
bun packages/agent-cli/scripts/build-bun.mjs linux-x64
pnpm --filter @robota-sdk/agent-app dist:app --linux AppImage
```

The AppImage is written to `apps/agent-app/release/`. A generated product uses the same build commands in its generated workspace. The Bun build also accepts `--entry <compiled-host-entry>` and `--artifact-name <basename>`; set `PRODUCT_DESKTOP_BINARY=<compiled-binary-path>` when running `dist:app` to bundle that binary in the desktop app.

## License

Robota is dual-licensed under the [GNU AGPL-3.0](LICENSE) or a [commercial license](COMMERCIAL.md). See [LICENSING.md](LICENSING.md).
