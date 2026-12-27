# @robota-sdk/agent-tools

Tool implementations for the Robota SDK: factories for building your own tools from Zod schemas,
the built-in tools (Shell, Read, Write, Edit, Glob, Grep, WebFetch, AskUserQuestion,
ToolSearch), codebase retrieval and computer-use tools, and the sandbox clients that run tools
somewhere other than the host (E2B, an OS-level sandbox, or in memory for tests).

The tool contract itself (`FunctionTool`, `ToolRegistry`, `AbstractTool`, `IToolSchema`) lives in
`@robota-sdk/agent-core`. The ready-made default tool set that sessions use is
`createDefaultTools()` on the Node-only `@robota-sdk/agent-tools/defaults` entry.

## Entries

| Entry                              | Holds                                                                                                                                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@robota-sdk/agent-tools`          | `createFunctionTool`, `createZodFunctionTool`, `createAskUserQuestionTool`, `createToolSearchTool`, the sandbox ports, `E2BSandboxClient`, `InMemorySandboxClient`, `applyWorkspaceManifest`, retrieval and computer use |
| `@robota-sdk/agent-tools/node`     | The shell, file, search and web-fetch tools, the OS sandbox (`OsSandboxClient`, `detectOsSandbox`) and `createNodeWorkspaceHostFiles`                                                                                    |
| `@robota-sdk/agent-tools/defaults` | `createDefaultTools`, the SDK's default tool set, assembled from the factories above (Node only; see [docs/defaults.md](docs/defaults.md))                                                                               |

The main entry is platform-neutral: it runs in a browser, a Web Worker, Node, Deno and Bun and never
reaches the file system, a process or the network egress policy. It takes a host's pieces by injection
and has no host default: absent a port, the capability is absent. What needs a Node host is on
`@robota-sdk/agent-tools/node`; `@robota-sdk/agent-tools/defaults` needs it too, and both map `browser: null`.

## Installation

```bash
npm install @robota-sdk/agent-tools @robota-sdk/agent-core
```

The package brings the `@robota-sdk/agent-core` version it was built with; name exactly that version in
your application, or a second copy is installed. Requires Node.js 22.12 or later for the
`@robota-sdk/agent-tools/node` and `@robota-sdk/agent-tools/defaults` entries.

## Quick Start

### Create a tool with Zod

```typescript
import { createZodFunctionTool } from '@robota-sdk/agent-tools';
import { z } from 'zod';

const weatherTool = createZodFunctionTool(
  'get_weather',
  'Get current weather for a city',
  z.object({
    city: z.string().describe('City name'),
  }),
  async (args) => JSON.stringify({ city: args.city, temperature: 22, condition: 'sunny' }),
);
```

The schema is converted to the JSON schema the model sees, and the arguments are validated against
it before your function runs. The result is a `FunctionTool` from `@robota-sdk/agent-core`.

### Use built-in tools

```typescript
import {
  createBashTool,
  createReadTool,
  createGlobTool,
  createGrepTool,
} from '@robota-sdk/agent-tools/node';
import { ConversationAgent } from '@robota-sdk/agent-core';
import type { IAIProvider } from '@robota-sdk/agent-core';

declare const provider: IAIProvider;

// File tools are built for an explicit root and refuse paths outside it.
const cwd = process.cwd();

const agent = new ConversationAgent({
  name: 'DevAgent',
  aiProviders: [provider],
  defaultModel: { provider: 'anthropic', model: 'claude-sonnet-4-6' },
  tools: [
    createBashTool({ cwd }),
    createReadTool({ cwd }),
    createGlobTool({ cwd }),
    createGrepTool({ cwd }),
  ],
});
```

## Built-in tools

Every tool that touches the file system is a factory that takes the root it works in (`cwd`,
required). There is no ready-made instance of those tools: an instance created at import time could
carry no root, and a file tool without a root would have no boundary.

| Export                 | Entry   | Tool name       | Description                                                               |
| ---------------------- | ------- | --------------- | ------------------------------------------------------------------------- |
| `createShellTool`      | `/node` | Shell           | Run a shell command; OS-aware (POSIX `sh`/`bash`, Windows PowerShell)     |
| `createBashTool`       | `/node` | Bash            | The same implementation as `Shell` under the name models are used to      |
| `createReadTool`       | `/node` | Read            | Read a file with line numbers (`cat -n` style)                            |
| `createWriteTool`      | `/node` | Write           | Write a file, creating parent directories                                 |
| `createEditTool`       | `/node` | Edit            | Replace a specific string in a file                                       |
| `createGlobTool`       | `/node` | Glob            | Find files matching a glob pattern                                        |
| `createGrepTool`       | `/node` | Grep            | Search file contents with a regular expression                            |
| `createToolSearchTool` | main    | ToolSearch      | Load the schemas of deferred tools by query or exact name                 |
| `webFetchTool`         | `/node` | WebFetch        | Fetch a URL and convert HTML to text; points to a site's `llms.txt` index |
| `askUserQuestionTool`  | main    | AskUserQuestion | Ask the user structured questions (options, multi-select or free text)    |

`webFetchTool` and `askUserQuestionTool` are ready-made instances because they touch no file
system; `createWebFetchTool` (on `/node`) and `createAskUserQuestionTool` build configured ones.
`WebFetch` fetches under the egress policy of `@robota-sdk/agent-core/node`.

After an HTML page, `WebFetch` checks once per origin, under the same egress policy, whether the site
publishes an [llms.txt](https://llmstxt.org/) index, and if so ends its result with a pointer to it.
Pass `llmsTxtProbe: false` to `createWebFetchTool` to turn the check off.

- For `Read`, `Write`, `Edit`, `Glob` and `Grep`, `cwd` is a containment boundary: paths outside it
  are refused, judged on resolved (symlink-free) paths. For `Shell` and `Bash` it is the starting
  directory, not a boundary. The tool description names the active OS and shell so the model writes
  the right syntax.
- `Write` and `Edit` replace files atomically through a retained root authority and keep the existing
  file mode, so executable scripts stay executable. `Edit` reports the line where the change starts,
  so a UI can show a short hunk.
- `AskUserQuestion` asks one to four questions through the ask port the host injects. Each surface
  renders it its own way; a headless run gets a structured `unavailable` result instead of hanging.
- `Read` throws `ReadByteLimitError` when a read exceeds its byte budget and `ReadCancelledError`
  when it is aborted; `Grep` throws `GrepIsolationError` when its isolated search fails. These are
  hard failures, never partial content.

Built-in tools return an `IToolInvocationResult` (`success`, `output`, `error?`, `exitCode?`,
`startLine?`), serialized as JSON into the `IToolResult.data` field that the agent loop receives.

## Sandbox execution

`ISandboxClient` is the provider-neutral port for running tools somewhere other than the host. The
sandbox-aware factories (`createShellTool`, `createBashTool`, `createReadTool`, `createWriteTool`,
`createEditTool`) accept an optional `sandboxClient`; without one they run on the host, contained by
`cwd`.

| Client                  | Entry   | What it is                                                                                                         |
| ----------------------- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| `E2BSandboxClient`      | main    | Adapts an E2B sandbox that your application creates; this package does not depend on E2B                           |
| `OsSandboxClient`       | `/node` | Confines shell commands on the host with bubblewrap (Linux, WSL2) or Seatbelt (macOS); file tools stay on the host |
| `InMemorySandboxClient` | main    | Deterministic client for tests                                                                                     |

```typescript
import { E2BSandboxClient } from '@robota-sdk/agent-tools';
import { createBashTool, createReadTool } from '@robota-sdk/agent-tools/node';
import type { IE2BSandboxAdapter } from '@robota-sdk/agent-tools';

declare const e2b: IE2BSandboxAdapter; // e.g. `await Sandbox.create()` from the `e2b` package

const sandboxClient = new E2BSandboxClient({ sandbox: e2b });

// `cwd` is still required: it is the root inside the sandbox, and the host path guard applies to any
// tool that runs on the host.
const cwd = '/workspace';
const bashTool = createBashTool({ sandboxClient, cwd });
const readTool = createReadTool({ sandboxClient, cwd });
```

`E2BSandboxClient` needs an object with `commands.run`, `files.read` and `files.write`, and optionally
snapshot and reconnect methods. `snapshot()` returns a provider-owned reference to the workspace, and
`restore(snapshotId)` brings it back. The E2B structural adapter rejects missing, malformed or
conflicting exit codes instead of assuming success. While a restore is in progress or has failed,
its previous worker is unavailable to commands, files and snapshots; a successful fresh restore is
required to use this client again. Late responses from the previous worker are refused. A connector
must return the requested `sandboxId`, while a checkpoint factory can create a new sandbox identity.
These checks validate adapter results, not cloud attestation or snapshot bytes, and do not terminate
provider processes that were already running; the execution owner must stop and clean those resources.

`detectOsSandbox()` (on `/node`) reports whether an OS sandbox backend is available here; `OsSandboxClient` takes
that result and the sandbox settings (writable and unreadable paths, network access, excluded
commands). Confined commands share a private `TMPDIR` per session. The framework releases it on
session shutdown. When using this client directly, pass the same `sessionId` to each `run` and call
`client.releaseSession(sessionId)` once the commands finish. For calls without an ID, use
`client.releaseSession()`. `routesFilesThroughSandbox(client)` tells whether a client has its own file system, in
which case file tools go through it instead of the host.

### Workspace manifests

`IWorkspaceManifest` declares what a fresh sandbox workspace should contain before a session starts.
Paths are workspace-relative and cannot escape the target root.

```typescript
import { applyWorkspaceManifest, E2BSandboxClient } from '@robota-sdk/agent-tools';
import type { IE2BSandboxAdapter } from '@robota-sdk/agent-tools';

declare const sandbox: IE2BSandboxAdapter;
const sandboxClient = new E2BSandboxClient({ sandbox });

await applyWorkspaceManifest(sandboxClient, {
  entries: {
    'task.md': { type: 'file', content: 'Analyze this repository.\n' },
    repo: { type: 'gitRepo', url: 'https://github.com/example/project.git', ref: 'main' },
    output: { type: 'dir' },
  },
});
```

The applicator writes inline and local files, creates directories and clones Git repositories
through `ISandboxClient`. Cloud storage mount entries (S3, GCS, R2, Azure Blob) are part of the
contract but report `unsupported` until a provider-specific adapter implements mounting.

A `localFile` or `localDir` entry reads the host, and the main entry has no host of its own: pass
`hostFiles`, an `IWorkspaceHostFiles` (`resolve`, which turns a `src` into a host path, `readText` and
`readDirectory`). Without it a manifest that names a local entry is refused, before any entry is
applied, with an error naming `hostFiles`; a manifest with no local entry applies without it. On
Node, `createNodeWorkspaceHostFiles(root)` from `@robota-sdk/agent-tools/node` is the
implementation.

```typescript
import { applyWorkspaceManifest, InMemorySandboxClient } from '@robota-sdk/agent-tools';
import { createNodeWorkspaceHostFiles } from '@robota-sdk/agent-tools/node';

await applyWorkspaceManifest(
  new InMemorySandboxClient(),
  { entries: { 'task.md': { type: 'localFile', src: 'task.md' } } },
  { hostFiles: createNodeWorkspaceHostFiles(process.cwd()) },
);
```

## Codebase retrieval

`createRetrievalTool({ adapter })` adds a `CodebaseRetrieval` tool that returns the most relevant
slice of the codebase (a ranked map of symbols) within a token budget. `RepoMapRetrievalAdapter` is
the built-in adapter; `buildRepoMapIndex`, `updateRepoMapIndex`, `serializeRepoMapIndex` and
`deserializeRepoMapIndex` build and store its index. You supply the source parser.

## Computer use

`createComputerTool({ driver })` returns two tools: `ComputerView` (take a screenshot, read-only) and
`Computer` (one action: click, type, key press, scroll, drag, wait, or hand control to the user).
They drive an `IComputerDriver`; `PageComputerDriver` adapts a browser page object and base64-encodes
its screenshot bytes without a Node global. There is no host fallback without a driver.

## Dependencies

| Dependency               | Kind | Purpose                                                                                                                                                |
| ------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@robota-sdk/agent-core` | Prod | Tool contract, `FunctionTool`, schemas, event types                                                                                                    |
| `@robota-sdk/agent-os`   | Prod | Terminating shell process trees on cancel or timeout (`./process`) and atomic rooted writes for Write and Edit (`./file-authority`), both from `/node` |
| `fast-glob`              | Prod | Glob matching (`/node`)                                                                                                                                |
| `koffi`                  | Prod | The native binding behind the `agent-os` file authority (`/node`)                                                                                      |
| `p-limit`                | Prod | Concurrency limit in the Glob tool (`/node`)                                                                                                           |
| `zod`                    | Prod | Tool parameter schemas and validation                                                                                                                  |

## Documentation

- [docs/SPEC.md](./docs/SPEC.md) — package contract and design decisions
- [docs/defaults.md](./docs/defaults.md) — the default tool set (`createDefaultTools`)

## License

This package is dual-licensed under the [GNU AGPL-3.0](../../LICENSE) or a [commercial license](../../COMMERCIAL.md). See [LICENSING.md](../../LICENSING.md).
