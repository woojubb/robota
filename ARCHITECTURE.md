# Architecture — Robota Monorepo

The architecture supports one direction: [our agents develop and advance our agents](VISION.md).
Owned layers provide a reusable construction and execution foundation; the SDK and maintained
interfaces are ways to build and use agents on it. This structure supports the ambition without
claiming that autonomous self-development is already achieved.

This document describes which packages exist, how they depend on each other, and which apps are
built from them.

## Product boundaries

Choose a product by who runs the session and what the user installs. The
[distribution map](products/distributions.mjs) connects the local packages to their renderers
and the hosted services to their deployment roots.

| Product | Distribution | Session owner |
| --- | --- | --- |
| Robota CLI | Terminal executable or npm package. Only the npm package includes the optional local browser view. | The local CLI starts the session and serves that view on demand. |
| Robota desktop app | Standalone installer with a desktop renderer and an embedded runtime. | The app starts or attaches to a local runtime, or connects to an authorized remote task. |
| Desk and Front Desk | Independently deployed hosted applications. | The hosted platform serves each application through its API. |
| Personal Agent | Self-hosted assistant with its own web UI and API. | The operator runs the assistant. |
| Paired viewer | Companion web client in `apps/agent-web`. | A paired host retains the session. |

`agent-ui-web` supplies reusable session components. The private `agent-gui-web` package
composes them for two local clients. Each distribution selects its host at build time.
The hosted applications have their own delivery roots and never route users through a CLI listener.

## System Overview

Libraries sit below, composition roots on top. Rows are ordered by dependency: a package's production
dependencies are only packages in its own row or in lower rows, never in a higher row (test-only
dependencies may reach up). Everything under
`packages/` is neutral, except the one published composition root that lives there (`packages/agent-cli`)
and the private packages that hold product code two roots share; product opinions live in the composition
roots, and product code lives with the root that uses it (below).

```
Composition roots
  packages/agent-cli        robota: terminal UI, print mode, --serve host, workspace daemon,
                            background sessions, mcp serve (published as a self-contained bundle)
  apps/agent-app            Electron desktop app: loads the desktop renderer and attaches to the
                            workspace daemon, starting one if none is running
  apps/agent-web            Next.js host for the browser remote client
  apps/personal-agent       Personal agent: its chats and background goals served to its own web
                            UI and an HTTP API on loopback, composed from the SDK without the CLI
  apps/agent-runtime        Headless HTTPS-proxied session and run API assembled from a versioned recipe
  apps/agent-server         Robota's hosted server: agent-platform composed with agent-platform-robota
                            and agent-platform-console, with its own guidance and supply policy,
                            configured from the environment as a standalone server or as the gateway, data
                            host or executor of a split deployment, and composed for Cloudflare as a Worker
                            gateway, a Durable Object data host and a container executor
  apps/agent-desk           Robota Front Desk: people make an agent that answers for them and share it.
                            A customer of the hosted server through its public HTTP API alone, as a
                            Worker with its own data, built on service-kit, the client of
                            agent-platform and the contract of agent-platform-robota
  apps/assistant            Desk: an assistant of one's own for anybody who signs up. A customer of the
                            hosted server through its public HTTP API alone, as a Worker with one data
                            object for each person, built on service-kit, knowledge-wiki, the client
                            of agent-platform and the contract of agent-platform-robota
  apps/personal-agent-host  Control plane for isolated personal and headless agents, with project-scoped
                            provisioning and per-instance releases; Node built-ins only, no SDK dependency
  apps/starter-nextjs       Next.js chat starter over agent-framework
  apps/remote-signaling     Content-blind WebRTC signaling relay for remote control
  apps/action               GitHub Action that runs agent-cli
  apps/docs, apps/www, apps/blog
                            Docs site, marketing site, blog (no SDK dependency)
        │
        │ built from
        ▼
SDK packages (@robota-sdk/*)
  Product composition   agent-product (the capability-pack contract, presets, slash-command
                        modules and the coding pack are its subpaths) · agent-subagent-runner ·
                        agent-local-host (private: Node host authority for owner-protected local
                        runtime state; it composes the framework's and session's Node entries to
                        hold approved workspace roots) ·
                        agent-platform-robota (private until released: Robota capabilities for the
                        hosting kit, starting with agent.turn@1 on a Robota session; its ./contract
                        entry is agent.run@1 for its callers, without the SDK)
  Presentation          agent-platform-console (private: optional embedded console, its browser code
                        consumes only the platform client and descriptions provided by the host) ·
                        agent-ui (shared selection and message input, optional React binding)
                        agent-a2ui (A2UI messages and optional React surfaces, independent of transport)
                        agent-ui-terminal (React + Ink)
                        agent-ui-web (browser session surface) ·
                        agent-gui-web (private desktop and CLI browser renderers) ·
                        product-design (private style resources for application surfaces)
  Assembly              agent-framework: InteractiveSession, createQuery, createAgentRuntime,
                        runtime host (buildRuntimeSession / startRuntimeHost behind robota --serve)
  Transports            agent-transport (wire protocol, delivery) and the carriers built on it, one
                        subpath each: ws · http · mcp · acp · webrtc ·
                        link (the owner link: proven admission to a local runtime);
                        carrier libraries are optional peers
  Runtime               agent-session · agent-executor ·
                        agent-roundtable-robota (runs a session or agent as a roundtable participant and
                        selectors) ·
                        agent-roundtable-acp (seats an Agent Client Protocol agent as a roundtable
                        participant; Node host) ·
                        agent-provider-replay (private: replays recorded provider responses in tests) ·
                        agent-provider-native-runtime (private: runs a pinned local native agent
                        runtime as a managed-run provider under the host journal; never published)
  Building blocks       agent-tools (its ./defaults entry is the default tool set, Node only) ·
                        agent-plugin · agent-mcp · agent-a2a · agent-session-analytics ·
                        agent-telemetry-otel ·
                        agent-provider (one subpath per vendor; vendor SDKs are optional peers) ·
                        knowledge-wiki (private: what an agent remembers about one person, as pages of
                        sourced statements; shared by the personal agent and the hosted assistant, on
                        service-kit alone)
  Contracts             agent-interface (one subpath per family: session, session-mobility,
                        command, execution, analytics, transport, tui; the session and transport
                        families also have a testing subpath)
  Foundation            agent-core
  Leaves                agent-os (file-authority, node-lock and process primitives; Koffi is an
                        optional peer) · agent-remote-pairing ·
                        agent-keyring (key custody and public-key sealing on node:crypto) ·
                        agent-organization (public canonical JSON and budget contracts) ·
                        agent-organization-host (private Node broker and durable authority) ·
                        product-config (explicit product configuration contracts and host loading) ·
                        agent-roundtable (scheduler and optional participant helpers without SDK dependencies) ·
                        agent-platform (private until released: the hosting kit for a multi-tenant
                        service of capabilities: projects, keys, limits, an at-most-once run
                        ledger, gateway, executor endpoint, client and durable caller; no @robota-sdk
                        dependency, Node host code behind ./node) ·
                        service-kit (private: what a small hosted service needs whatever it is about:
                        signing people in by a mailed code, a shared route contract, an HTTP and a mail frame, notifications,
                        text and page reading, wall clocks and repeats, the core of an object with its
                        own database, parts of the pages; no @robota-sdk dependency)

External workflow library
  @robota-sdk/workflows/command ← agent-cli (/workflows)
  (The workflow artifact depends on host SDK peers (agent-core, agent-framework, agent-interface,
  agent-provider, agent-tools), never the reverse.)
```

The [package ownership table](diagrams/package-ownership.md) identifies each responsibility,
its direct inputs and the boundary between shared behavior and product decisions.
The [dependency graph](diagrams/robota-architecture.mmd) follows those inputs from provider to consumer.

The published SDK packages, every public package except the command line, each keep their own version and
name every sibling they need as a regular dependency at exactly the version they were built and tested
with, never as a peer or a range. Installing one of them therefore brings the siblings it was tested
with, and a release of a package releases its dependents too. An application that names several of them
takes versions that agree on every sibling they share, as the latest of all of them do; mixed versions
install second copies. Standalone examples pin exact published SDK versions, as the products do.
A released product contains only released SDK code: the CLI, the desktop app and the private packages
they bundle (their product modules, whatever row those sit in) consume exact published SDK versions,
resolved to one version of each SDK package; their product-to-product links remain local. A product
module uses only what its pins export and never re-declares a port, so its sources follow its pins,
not the SDK of the checkout: its part of an SDK change that adds an export it needs or removes one it
imports lands in the change that moves the pins, which sets every pin to its package's workspace
version. Until that change, sources that import a removed export cannot link on the SDK of the
checkout, and a check that starts them there asserts that refusal by the export it names instead of
running what it checks; sources that still start stay checked as they are. A product that has never
been released (the personal agent) builds on the workspace SDK until its first release pins it; the
product modules it shares with the CLI keep their own published pins.
Coordinated changes can be checked against packed SDK artifacts in an isolated workspace.

**What a renderer owns.** Terminal and workspace web clients share selection through `agent-ui`.
The desktop, local browser and paired clients render the same workspace surface. A served page and a
native window resolve capabilities through the web runtime host. Secure windows require their admitted
channel. The hosted assistant and visitor chat use the message composer without depending on the
workspace runtime. Which data may be kept, which operation is allowed and when a message is accepted
belong to the caller. A user-interface decision cannot authorize a tool.

**Where product code lives.** Product code means something only inside one product: its domain rules,
screens, HTTP contract and stores. It lives in the folder of the composition root that uses it. When a
second root uses it, it moves to a private package in that same change, never earlier. Everything that means
something without the product (a library, an adapter, a kit) lives in `packages/` and is neutral, however
many roots use it. A composition root that npm publishes may stay in `packages/`: `agent-cli` does.
`docker/` holds only what builds, starts and checks an image. An app never imports another app.

> **What the rows do not show.** Providers are injected: `agent-framework` never depends on an
> `agent-provider` subpath; the composition root constructs the provider and hands it in.
> The transport family builds on `agent-core`, `agent-interface`, `agent-remote-pairing`
> (`webrtc`) and `agent-keyring` (`link`), not on `agent-framework`;
> `agent-ui-terminal` depends on `agent-transport` and `agent-framework`. `agent-subagent-runner` sits above the
> framework because it assembles child sessions through it. Of the `@robota-sdk` packages,
> `agent-mcp` depends on `agent-core` and, from its `./node` entry alone, on `agent-os`; the CLI connects
> it to the session. [`agent-a2a`](packages/agent-a2a/README.md) connects independent agents.
> It pins `agent-core` for the tool adapter. The client does not import it. Only the
> server router uses Express. The host supplies an agent callback and authenticates each caller.
> `agent-framework`'s `runGroupChat` is a facade
> over the `agent-roundtable` leaf's `Roundtable` (Assembly → Leaves, a downward edge): the core owns
> the only turn loop, and the framework never depends on `agent-roundtable-robota`, which sits in
> Runtime for the product's own Session/Robota participants.

> **Type contracts.** `agent-interface` owns the contract families, one subpath each, and contains
> type declarations plus small pure accessors: sessions and interaction channels
> (`session`), peer messaging and handoff (`session-mobility`, which also carries the handoff state
> machine and the per-connection authority check), commands (`command`),
> background tasks and subagent jobs (`execution`), usage and run traces (`analytics`),
> transport adapters, admission, access tokens and external events (`transport`), and terminal UI
> interactions (`tui`); `session/testing` and `transport/testing` hold test doubles. A subpath
> depends only on lower subpaths and, except `analytics` and `tui`, on `agent-core`.

> **Workflows.** The CLI bundles the separately maintained workflow library, which uses host-owned
> SDK peers and preserves the `/workflows` command and saved workflow formats.

## Key Architectural Decisions

- **Strict one-way dependency direction** — No bidirectional production dependencies. A package owns
  its public surface instead of forwarding another package's (see `RE-EXPORT`).
- **Products stand on Robota** — Never implement the same behavior twice. Reuse or extend the package
  that owns it. When callers need the same guarantees and no package fits, extract the smallest neutral
  package that serves those callers. Migrate all callers and delete the copies in the same change.
  Keep distinct trust, ownership and host policies in adapters. Design for actual consumers.
  Products use the hosted server only through its public HTTP client and run none of its server code.
- **Ports and adapters** — Core packages define port interfaces. Adapters implement them. No direct infrastructure coupling.
- **SPEC as contract** — Each package's `docs/SPEC.md` records its purpose, contract, invariants and
  design decisions; a change to a contract rewrites the matching SPEC sentence.
- **No fallback for required capabilities** — Terminal failures stay terminal.
- **Platform-neutral libraries** — A library's main entry runs wherever its consumer runs; host
  code sits behind a Node-only subpath and is injected (see Runtime platforms).
- **Releases are consistent with themselves** — A change deletes what it replaces: no deprecated
  alias, shim or staged removal, and no release is held to the exports of the one before it. One
  run checks the packed SDK packages together and publishes them. A minor may remove something: a sibling
  published with an exact version keeps that version, so it does not meet the removal, and an artifact a
  product pins from outside the workspace meets it when it moves its own SDK version.

## Runtime platforms

A package's main entry is **platform-neutral** unless the package exists to drive a Node host.
Platform-neutral code runs unchanged in a browser, a Web Worker, Node, Deno and Bun: it uses only
web-standard globals (`fetch`, `crypto`, `TextEncoder`, `URL`, streams, `AbortController`, timers)
and never a Node built-in module or a Node global (`process`, `Buffer`, `__dirname`, `require`,
`setImmediate`) — not behind a lazy `import()`, and not behind a `typeof process` guard. Code that
needs a host (files, processes, sockets, the process environment) lives in a Node-only subpath,
conventionally `./node`, and reaches neutral code only by injection at a composition root: a neutral
library has no host default.

An export subpath is Node-only exactly when its `exports` entry maps `"browser": null`. Every other
subpath is platform-neutral under every condition, because a Worker, Deno or Bun resolves `default`,
not `browser`, so it ships one build and maps no `node` or `browser` condition. A third-party
dependency of a neutral entry may load a Node module only lazily, behind its own runtime detection.
`pnpm lint` runs `scripts/harness/check-platform-neutral.mjs`, which bundles every neutral subpath and
fails on any Node built-in, Node global or Node-only subpath it reaches, on a `node` or `browser`
condition a neutral subpath maps, and on any package whose manifest disagrees with the lists below.
It also runs `scripts/harness/browser-runtime-proof.mjs`, which evaluates every neutral subpath's bundle,
and a scenario for the packages that have one, in a realm that has only web-standard globals, so a Node
global that no scan of the source can see, such as a dependency reading `process.env` when it is called,
fails by name. That realm is Worker-shaped, with no `window` or `document`: the Browser (DOM) packages
are outside this proof. This checks import graphs and selected behavior, not every host, provider
configuration or network endpoint. In particular, a provider SDK may refuse client-side use; see
[Browser hosts](content/guide/providers.md#browser-hosts).

- **Platform-neutral**: `agent-interface`, `agent-core`, `agent-organization`,
  `agent-remote-pairing`, `agent-roundtable`, `agent-roundtable-robota`, `agent-session-analytics`,
  `agent-telemetry-otel`, `agent-provider`, `agent-transport`,
  `product-config`,
  `agent-plugin`, `agent-executor`, `agent-session`, `agent-mcp`, `agent-a2a`,
  `agent-tools`, `agent-framework`, `agent-product`, `agent-platform`, `agent-platform-console`, `agent-platform-robota`,
  `service-kit`, `knowledge-wiki`
- **Browser (DOM)**: `agent-ui` and `agent-a2ui` (only their React bindings need a DOM), `agent-ui-web`, `agent-gui-web`, `product-design` — free of Node
  like the neutral packages, and they also need a DOM.
- **Node host**: `agent-cli`, `agent-ui-terminal`, `agent-os`, `agent-local-host`,
  `agent-organization-host`, `agent-subagent-runner`,
  `agent-provider-replay`, `agent-provider-native-runtime`, `agent-keyring`, `agent-roundtable-acp`
  — they exist to drive a Node host (a terminal, child processes, the file system, listeners, stdio,
  local sockets, `node:crypto` key custody), so their main entry is Node-only.

## Dependency and interface rule identifiers

The identifiers below name architecture boundaries. The bundle-source graph gate is the
runtime-platform check above, and `pnpm deps:check` covers source imports.
This list is not a claim that each boundary has an automated gate. Package placement and dependency direction are shown in
the System Overview diagram above. Current checks are defined in `AGENTS.md` and CI.

- `FORBIDDEN-DEP` — a production dependency edge listed as forbidden (each entry carries its reason)
  may not appear in the depending package's `dependencies`; the list is empty today. A future
  restriction needs an explicit owner and a check justified under the minimal-harness policy.
- `CORE-ZERO-DEPS` — the foundation package (`agent-core`) has no production dependency on any other
  `@robota-sdk/agent-*` package; a dependency from the bottom of the layer diagram to a package above
  it is a cycle through the foundation.
- `PLUGIN-LAYER` — `agent-plugin` may depend, among `@robota-sdk/*` packages, only on
  `agent-core`: plugins register with the foundation and never reach into the framework above it.
- `FAMILY-SIBLINGS` — the package name hierarchy is the dependency detector:
  an `agent-<family>-<child>` package (family = the second dash segment) may depend on its parent
  `agent-<family>` and on lower families, never on a sibling `agent-<family>-<other>` at any depth
  (`agent-ui-terminal` is a sibling of `agent-ui-web`); the bare parent never depends
  on a child; and the composer/foundation (`agent-framework`, `agent-core`) never depends on a
  UI child (`agent-ui-*`). Code two siblings share belongs in the
  parent (or a parent subpath) — never in a sibling-named substrate (`-common`, `-shared`,
  `-protocol`, `-defaults`, `-builtin`). Judged over `dependencies` + `peerDependencies`.
  `pnpm deps:check` enforces the
  provider part of this rule inside `agent-provider`: a vendor subpath imports no other vendor, and
  the providers that speak the OpenAI wire protocol share only the `openai-compatible` base.
- `UNDECLARED-IMPORT` — every `@robota-sdk/*` workspace package a production source file imports is
  declared in one of the importing package's `dependencies`, `peerDependencies` or
  `devDependencies`; "undeclared" is absence from all three, so a manifest rule such as
  `FAMILY-SIBLINGS` cannot be walked around by an import the manifest never names.
- `INTERFACE-DEPS` — a subpath of `agent-interface` imports only itself, `agent-core` and the entry of a
  LOWER-layer subpath, never an implementation package;
  `packages/agent-interface/src/layering.test.ts` holds the edges.
- `DEV-CYCLE` — the full workspace graph over `dependencies` + `devDependencies` +
  `peerDependencies` should be acyclic; a dev-only edge that closes a cycle leaves no valid
  topological build order. No current check proves this full manifest graph acyclic.
  `pnpm deps:check` (run in CI) covers source imports only: its `no-circular` rule fails the build
  on a circular import it can resolve, but it does not read manifest edges.
- `ENTRY-POINT-ONLY` — a guarded composition aggregator (a package whose entry statically pulls a
  whole catalog, e.g. the default tool set) belongs at an application
  entry point or explicit composition root; mid-layer libraries use an injected port, never a lazy
  import of a default.
- `PACKAGE-NAME` — the canonical architecture documents (plus every `packages/**/docs/SPEC.md`)
  reference only real workspace package names, or the external `@robota-sdk/workflows` release; a
  scoped name that resolves to no package is drift unless its line is marked "planned".
- `RE-EXPORT` — no package barrel re-exports another workspace package wholesale
  (`export * from '<scope>/<other>'`); a public surface is owned, not forwarded.
- `INTERFACE-IMPORT` — an implementation package imports a contract the interface package exports
  from that interface package, never through `@robota-sdk/agent-framework`.

## Detailed Documentation

| Topic                        | Document                                                               |
| ---------------------------- | ---------------------------------------------------------------------- |
| Project direction            | [`VISION.md`](VISION.md)                                               |
| Agent guidelines and routing | [`AGENTS.md`](AGENTS.md)                                               |
| Contributing                 | [`CONTRIBUTING.md`](CONTRIBUTING.md)                                   |
| Package dependency graph     | [`diagrams/robota-architecture.mmd`](diagrams/robota-architecture.mmd) |
| Architecture guide (users)   | [`content/guide/architecture.md`](content/guide/architecture.md)       |
| Skills and workflows         | [`.agents/skills/`](.agents/skills/)                                   |
| Package contracts            | `packages/**/docs/SPEC.md`                                             |
| App specifications           | `apps/*/docs/SPEC.md`                                                  |
