# Deployment — one agent definition, many channels

Robota needs no separate gateway to serve one agent over many surfaces. You build **one** session from
one agent definition and bind that session to as many channels as you need. Every channel is a
transport that `attach()`es the **same** session instance, so a WebSocket client, an HTTP caller and
a paired browser all talk to one conversation.

`TransportRegistry` (in `@robota-sdk/agent-framework`) runs those transports. There is no gateway
package and no per-surface copy of the runtime; a gateway would bring back the coupling the transport
interfaces exist to prevent.

## The pattern

```ts
import os from 'node:os';
import path from 'node:path';

import {
  TransportRegistry,
  bindTransportAdapter,
  createAgentRuntime,
} from '@robota-sdk/agent-framework';
import {
  createFileTransportSettingsRepository,
  createNodeFrameworkHost,
} from '@robota-sdk/agent-framework/node';
import { createDefaultTools } from '@robota-sdk/agent-tools/defaults';
import { createAnthropicProvider } from '@robota-sdk/agent-provider/anthropic';
import { createHttpTransport } from '@robota-sdk/agent-transport/http';
import { WsTransport } from '@robota-sdk/agent-transport/ws';

// 1. One definition → one session, built once.
const runtime = createAgentRuntime({
  cwd: process.cwd(),
  host: createNodeFrameworkHost({ createDefaultTools }),
  provider: createAnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY ?? '' }),
});
const session = runtime.createSession({ model: 'claude-sonnet-4-6' });

// 2. Bind that session to a transport, then register the bound transport.
const registry = new TransportRegistry(
  createFileTransportSettingsRepository(path.join(os.tmpdir(), 'robota-transports.json')),
);
registry.register(bindTransportAdapter(new WsTransport({ port: 45678 }), session));

// 3. A plain adapter can also be mounted directly on the same session.
const http = createHttpTransport();

try {
  await registry.startAll(); // starts every registered, enabled transport
  http.attach(session);
  await http.start();
} finally {
  await registry.stopAll();
  await http.stop();
}
```

- `bindTransportAdapter(transport, session)` fixes which session a transport serves. The registry
  accepts only bound transports and refuses a duplicate name.
- `startAll()` takes no arguments. It starts the enabled transports in order, rejects a second start
  while one is active, and rolls back the ones it already started if one fails. `stopAll()` stops
  them all.
- The argument to `new TransportRegistry(...)` is an `ITransportSettingsRepository`, where transport
  settings (enabled flags and options) are stored. A Node host passes
  `createFileTransportSettingsRepository(path)` from `@robota-sdk/agent-framework/node`; any other host
  passes a repository over its own storage, or `createMemoryTransportSettingsRepository()`.

The runnable version, which also prints the channels it serves, is
[`examples/capabilities/multi-surface-deploy`](../../examples/capabilities/multi-surface-deploy/).

## Configurable and plain transports

| Transport shape                                         | Started by `startAll()`                                 | Listed in settings (`getAll()`, `setEnabled`, `setOptions`) |
| ------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------- |
| Configurable (has `defaultEnabled`), e.g. `WsTransport` | When enabled (the saved setting, else `defaultEnabled`) | Yes                                                         |
| Plain `ITransportAdapter`                               | Always, once bound and registered                       | No                                                          |

A transport with `defaultEnabled: false`, such as the pairing-gated `WebRtcTransport` in
`@robota-sdk/agent-transport/webrtc`, is not started by `startAll()` until it is enabled. It is
attached to the same session when its own trigger fires (a paired device connecting), so two
transports share one session at the same time.

## Roles

A transport grants each connection a role: `drive` (the default) or `observe`. A client may ask for
less than its listener grants, never for more. An observing connection reads its session's
conversation and state and cannot submit prompts, answer permission or ask prompts, or control the
session. A host that needs both runs one listener per role, each with its own token (a random one
is minted per launch unless you pass `token`):

```ts
import { WsTransport } from '@robota-sdk/agent-transport/ws';
import type { IProtocolSession } from '@robota-sdk/agent-transport';

declare const session: IProtocolSession;

const driver = new WsTransport({ port: 45678 });
const observer = new WsTransport({ port: 45679, role: 'observe' });
driver.attach(session);
observer.attach(session);
```

The options and the wire details are in the
[WebSocket transport reference](../../packages/agent-transport/docs/ws.md#roles). The CLI does this
with `--serve --observer-port <port>`: a second loopback listener, admitted by a token the operator
puts in the environment, that grants only `observe`. See the [CLI reference](./cli.md).

## Surfaces built on this pattern

- **`__PRODUCT_CLI_NAME__` terminal UI** runs the session in the same process as the terminal UI.
- **`__PRODUCT_CLI_NAME__ --serve`** runs a headless runtime that serves the session over a loopback WebSocket
  with a per-launch token; `--serve --open` also serves the web GUI on localhost, and
  `--serve --observer-port <port>` opens a second loopback listener that only observes (see
  [Roles](#roles)).
- **`__PRODUCT_CLI_NAME__ daemon start`** keeps one such runtime per workspace; the desktop app, `__PRODUCT_CLI_NAME__ --attach`
  and the served GUI connect to it. See
  [Sessions, Background Sessions and the Daemon](./sessions-and-daemon.md).
- **`__PRODUCT_CLI_NAME__ mcp serve`** serves one session to MCP clients (`@robota-sdk/agent-transport/mcp`). See
  [Model Context Protocol (MCP)](./mcp.md).
- **`__PRODUCT_CLI_NAME__ acp`** serves one session to an editor as an Agent Client Protocol agent over stdio
  (`@robota-sdk/agent-transport/acp`). See [Editors](./cli.md#editors-agent-client-protocol).
- **Remote control** attaches a pairing-gated WebRTC transport to the running session. See
  [Devices, Peers and Remote Control](./devices-and-remote.md).

Each surface keeps its own composition root and its own access rules (the CLI resolves settings,
preset and provider; `--serve` adds the loopback token; remote control adds device pairing), but they
all attach to one session through the same transport contract. For servers, bots and serverless
functions built on `agent-framework`, see [Embedding agent-framework](./embedding.md).
