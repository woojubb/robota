# Package ownership

Choose the lowest owner that can express a behavior without importing a consumer.
Use the public entry of that owner. A new product supplies authority, pricing, credentials,
UI wording and storage locations through its composition root.

The last column names direct in-repository dependencies of production source, including
types, styles, optional entries and the web assets assembled by the CLI. It omits the
common `agent-` prefix. A dash means no sibling package is required. A row can include
several entry points with different runtime requirements. A package edge alone says
nothing about what a particular import brings into a browser.

Test fixtures, qualification programs, build tooling and standalone examples have their
own dependencies. The CLI bundles published SDK pins, even when they are listed as
development dependencies. A private product module also follows its manifest pins.
The [distribution map](../products/distributions.mjs) owns the deliverables.

## Engine

| Package | Responsibility | Direct inputs |
| --- | --- | --- |
| [`agent-core`](../packages/agent-core) | Agent lifecycle, in-memory history, provider and tool contracts, portable values | — |
| [`agent-interface`](../packages/agent-interface) | Session, execution, command, transport, telemetry and UI contract families | `core` |
| [`agent-os`](../packages/agent-os) | Rooted file handles, locks and process primitives | — |
| [`agent-keyring`](../packages/agent-keyring) | Node key custody and sealing | — |
| [`agent-remote-pairing`](../packages/agent-remote-pairing) | Portable device identity, pairing and handoff statements | — |
| [`agent-organization`](../packages/agent-organization) | Canonical organization records and budget contracts | — |
| [`agent-roundtable`](../packages/agent-roundtable) | Turn scheduling and an optional participant entry | — |

## Integrations

| Package | Responsibility | Direct inputs |
| --- | --- | --- |
| [`agent-provider`](../packages/agent-provider) | Provider protocol translation and streaming adapters | `core` |
| [`agent-plugin`](../packages/agent-plugin) | Optional logging, instrumentation, history and webhook extensions | `core` |
| [`agent-tools`](../packages/agent-tools) | Tool implementations and opt-in host capabilities | `core`, `os` |
| [`agent-mcp`](../packages/agent-mcp) | MCP discovery and invocation through chosen carriers | `core`, `os` |
| [`agent-a2a`](../packages/agent-a2a) | Agent discovery, messaging and optional tool and server bindings | `core` |
| [`agent-session-analytics`](../packages/agent-session-analytics) | Cross-session usage and trace reporting | `core`, `interface` |
| [`agent-telemetry-otel`](../packages/agent-telemetry-otel) | Trace and metric projections and observability adapters | `core`, `interface` |

## Runtime

| Package | Responsibility | Direct inputs |
| --- | --- | --- |
| [`agent-session`](../packages/agent-session) | Session storage, record codecs, execution journals and recovery | `core`, `interface`, `os` |
| [`agent-executor`](../packages/agent-executor) | Runner dispatch and execution environment contracts | `core`, `interface`, `os` |
| [`agent-transport`](../packages/agent-transport) | Wire codecs, delivery and optional network carriers | `core`, `interface`, `keyring`, `remote-pairing` |
| [`agent-roundtable-acp`](../packages/agent-roundtable-acp) | ACP process participation in a roundtable | `os`, `roundtable` |
| [`agent-roundtable-robota`](../packages/agent-roundtable-robota) | Robota participation, session recovery and selection | `core`, `roundtable`, `session` |
| [`agent-provider-replay`](../packages/agent-provider-replay) | Recorded provider responses for deterministic testing | `core`, `session` |
| [`agent-provider-native-runtime`](../packages/agent-provider-native-runtime) | Managed native provider process and its qualification entry | `core`, `os`, `provider` |

## Assembly

| Package | Responsibility | Direct inputs |
| --- | --- | --- |
| [`agent-framework`](../packages/agent-framework) | Interactive sessions, query composition, host ports and policy resolution | `core`, `executor`, `interface`, `os`, `roundtable`, `session`, `tools` |
| [`agent-product`](../packages/agent-product) | Reusable product capabilities, commands, presets and coding pack | `core`, `framework`, `interface`, `session`, `session-analytics`, `tools` |
| [`agent-subagent-runner`](../packages/agent-subagent-runner) | Host implementation for child execution | `core`, `executor`, `framework`, `interface`, `os` |
| [`agent-local-host`](../packages/agent-local-host) | Protected local state and workspace authority shared by local products | `core`, `framework`, `interface`, `keyring`, `os`, `remote-pairing`, `session`, `transport` |
| [`agent-organization-host`](../packages/agent-organization-host) | Durable organization broker and enforcement | `organization` |
| [`product-config`](../packages/product-config) | Host configuration inputs and explicit loading | — |

## Presentation

| Package | Responsibility | Direct inputs |
| --- | --- | --- |
| [`agent-a2ui`](../packages/agent-a2ui) | Declarative surfaces and optional React rendering | — |
| [`agent-ui`](../packages/agent-ui) | Shared selection and message input behavior | — |
| [`agent-ui-terminal`](../packages/agent-ui-terminal) | Terminal interaction and attached session rendering | `core`, `framework`, `interface`, `transport`, `ui` |
| [`agent-ui-web`](../packages/agent-ui-web) | Reusable browser session components and request state | `interface`, `transport`, `ui` |
| [`product-design`](../packages/product-design) | Product styles and design resources | — |
| [`agent-gui-web`](../packages/agent-gui-web) | Renderer builds for the desktop app and local CLI view | `ui-web`, `product-design` |

## Hosted

| Package | Responsibility | Direct inputs |
| --- | --- | --- |
| [`service-kit`](../packages/service-kit) | Small hosted service primitives independent of agent execution | — |
| [`knowledge-wiki`](../packages/knowledge-wiki) | Sourced personal knowledge for multiple host applications | `service-kit` |
| [`agent-platform`](../packages/agent-platform) | Tenant and run contracts, client, gateway, ledger and execution ports | — |
| [`agent-platform-robota`](../packages/agent-platform-robota) | Robota capability implementation and a separate client-facing contract | `core`, `mcp`, `platform`, `product` |
| [`agent-platform-console`](../packages/agent-platform-console) | Embeddable management UI using the hosted client | `platform`, `product-design` |

## Product

| Package | Responsibility | Direct inputs |
| --- | --- | --- |
| [`agent-cli`](../packages/agent-cli) | Terminal composition root, process lifecycle and optional local web view | `core`, `executor`, `framework`, `gui-web`, `interface`, `keyring`, `local-host`, `mcp`, `organization-host`, `os`, `product`, `provider`, `provider-native-runtime`, `remote-pairing`, `session`, `session-analytics`, `subagent-runner`, `telemetry-otel`, `tools`, `transport`, `ui-terminal`, `product-config` |

## Choosing an entry point

- A tool result or a provider stream has one engine representation. A vendor adapter
  translates it. An injected executor remains under its caller's ownership.
- The session store owns record format and recovery. The Node store owns byte writes
  and flushes. A file authority retains a root handle and offers only its granted operations.
- Session error codes cross clients through `agent-interface/session`. The transport
  validates frames and UI packages decide how to display a failure.
- A roundtable participant can import `agent-roundtable/participant` for history
  framing and ordered output. The scheduler needs no provider or host implementation.
- A hosted app can use `agent-platform/client` with `agent-platform-robota/contract`.
  A server composes execution, storage and access policy. The optional management
  console consumes that public surface. It cannot authorize requests or set rates.
- Keep different trust domains separate. A plain-record decoder, an identity
  statement, a configuration document and a wire payload have different acceptance
  rules. Share the primitive only when those rules agree and the owner is reachable.
