# @robota-sdk/agent-framework

The assembly layer of the Robota SDK. It composes `@robota-sdk/agent-core`,
`@robota-sdk/agent-session`, `@robota-sdk/agent-tools` and `@robota-sdk/agent-executor` into one
provider-neutral SDK for building agents: sessions with tools, permissions, hooks, streaming, context
loading, commands, subagents and persistence. The main entry is platform-neutral: it runs in a
browser, a Web Worker, Node, Deno and Bun and never reaches the file system or the process. The
platform it runs on is passed in as `host`: a Node process passes `createNodeFrameworkHost` from
`@robota-sdk/agent-framework/node`, with the default tool set from `@robota-sdk/agent-tools/defaults`;
a host that lends nothing is `{}`. Provider clients have their own host and credential requirements;
see [Browser hosts](../../content/guide/providers.md#browser-hosts).

It has three main entry points:

- **`InteractiveSession`** — an event-driven session that any client (terminal UI, web app, API
  server, worker) drives by submitting prompts and listening to events.
- **`createQuery()`** — a one-shot function: prompt in, response text out.
- **`createAgentRuntime()`** — a composition root that creates many `InteractiveSession`s sharing
  one configuration, for headless and multi-session hosts.

The package has no React dependency, and it never imports a concrete provider: you create the
provider (for example from `@robota-sdk/agent-provider/anthropic`) and pass it in. The configured CLI
(`@robota-sdk/agent-cli`) is a maintained agent interface built on this package.

For walkthroughs, see the [SDK guide](../../content/guide/sdk.md) and
[Building agents](../../content/guide/building-agents.md).

## Installation

```bash
npm install @robota-sdk/agent-framework @robota-sdk/agent-tools @robota-sdk/agent-provider @anthropic-ai/sdk
```

Requires Node.js 22.12 or later for the `@robota-sdk/agent-framework/node` and
`@robota-sdk/agent-framework/testing` entries. `InteractiveSession` and `createQuery` work with any provider
package given a `model`; without one they use the model the settings files' current provider profile
names, and fail with an error that says so when none does: the framework has no default model.

## Quick start

```typescript
import { createQuery } from '@robota-sdk/agent-framework';
import { createNodeFrameworkHost } from '@robota-sdk/agent-framework/node';
import { AnthropicProvider } from '@robota-sdk/agent-provider/anthropic';
import { createDefaultTools } from '@robota-sdk/agent-tools/defaults';

// The platform the framework runs on. It has no host default: a Node process passes its own.
const host = createNodeFrameworkHost({ createDefaultTools });
const provider = new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY });
const query = createQuery({ model: 'claude-sonnet-4-6', host, provider, cwd: process.cwd() });

const response = await query('List the TypeScript files in this directory');

// With options
const verboseQuery = createQuery({
  model: 'claude-sonnet-4-6',
  host,
  provider,
  cwd: '/path/to/project',
  permissionMode: 'acceptEdits',
  maxTurns: 10,
  onTextDelta: (delta) => process.stdout.write(delta),
});
const analysis = await verboseQuery('Analyze the code');
console.log(response, analysis);
```

`createQuery()` uses the `default` permission mode. With no `permissionHandler`, a tool call that
would ask for approval is denied, so an unattended run only does what the mode allows without asking.
List the tools that may run anyway in `allowedTools` (your own `additionalTools`, say), pass a
`permissionHandler` to decide each request, or pass `permissionMode: 'bypassPermissions'` explicitly
if the run should approve everything. `deniedTools` are never offered to the model.

The built-in tools (`Read`, `Write`, `Edit`, `Bash`, `Glob`, `Grep` and the rest of the default set)
come from the host: `createNodeFrameworkHost({ createDefaultTools })` builds them for the session's
`cwd`. `createQuery({ host: {}, provider, cwd, model })` has none, because the framework imports no tool
package and a host that lends no `createDefaultTools` has no default tier. The query can then answer
from the model alone, plus any `additionalTools` you pass, and nothing else. A host that wants a
different set passes its own `createDefaultTools`, and `defaultTools` on a session replaces whatever the
host builds.

Pass `model` with every provider: without it the model comes from the current provider profile of
the settings files, and when none names one the query fails with an error that says so. Calls run one at a time,
each answered by its own turn, and `query.shutdown()` ends the session.

Without `projectAccess`, a query runs **Restricted**: it can use its tools in `cwd`, but it loads
no project context, settings, memory or session files. See [Project access](#project-access).

## InteractiveSession

`InteractiveSession` wraps an `agent-session` `Session` and turns it into an event stream. It keeps
the prompt queue, streaming text, running-tool state, abort handling and message history, so a
client only renders events and forwards user input.

```typescript
import { InteractiveSession } from '@robota-sdk/agent-framework';
import type { IFrameworkHost } from '@robota-sdk/agent-framework';
import type { IAIProvider } from '@robota-sdk/agent-core';

declare const host: IFrameworkHost; // `createNodeFrameworkHost({ createDefaultTools })`, as above
declare const provider: IAIProvider;

const session = new InteractiveSession({
  model: 'your-model-id',
  host,
  cwd: process.cwd(),
  provider,
  permissionMode: 'default',
  maxTurns: 10,
});

session.on('text_delta', (delta) => process.stdout.write(delta));
session.on('tool_start', (state) => console.log(`Running: ${state.toolName}`));
session.on('tool_end', (state) => console.log(`Done: ${state.toolName} (${state.result})`));
session.on('permission_request', ({ id, toolName }) => {
  // Ask the user, then answer. The first answer wins, from any attached surface.
  session.resolvePermission(id, toolName === 'Read');
});
session.on('complete', (result) => console.log('\n', result.response));
session.on('error', (error) => console.error(error));

// submit() resolves once the prompt is accepted; the handle identifies this turn
// even if it waits in the queue behind another one.
const handle = await session.submit('Explain the code in src/');
const result = await handle.completed;
console.log(result.toolSummaries.length, 'tool calls');

await session.shutdown();
```

### Common options

| Option                                                      | Purpose                                                                                         |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `cwd`, `provider`                                           | Required. The working directory and the provider instance.                                      |
| `projectAccess`                                             | The host's trust decision for the project. Absent means Restricted.                             |
| `permissionMode`                                            | `plan`, `default`, `acceptEdits`, `bypassPermissions` or `auto`.                                |
| `maxTurns`                                                  | Cap on agentic rounds per prompt.                                                               |
| `model`, `effort`, `temperature`                            | Model selection for this session.                                                               |
| `systemPrompt`, `appendSystemPrompt`                        | Replace or extend the assembled system prompt.                                                  |
| `additionalTools`                                           | Tools added to the default set.                                                                 |
| `defaultTools`                                              | Replaces the host's default tool set (`host.createDefaultTools`); `[]` removes it.              |
| `allowedTools`, `deniedTools`                               | Tool name patterns to allow or deny for this session.                                           |
| `commandModules`                                            | Command modules the session can execute (for example from `@robota-sdk/agent-product/command`). |
| `sessionStore`, `resumeSessionId`, `forkSession`            | Persistence, and resuming or forking a stored session.                                          |
| `userSettingsSources`, `projectSettingsPaths`               | Settings files to read. Absent means no settings file is read.                                  |
| `contributionSources`, `skillRoots`, `agentDefinitionRoots` | Where to discover skills and agent definitions. Absent means no discovery.                      |
| `sandboxClient`, `workspaceManifest`                        | Run tools in a sandbox, prepared from a manifest (see [Sandbox execution](#sandbox-execution)). |
| `guardrails`                                                | Named guardrail functions for `guardrail` hooks.                                                |
| `responseFormat`                                            | Request structured output.                                                                      |

Every location the framework reads or writes (settings files, skill and agent roots, plugin
directories, storage roots) is supplied by the host. The framework never falls back to a default
path; an omitted location means that feature is off.

### Events

| Event                                                      | Payload                                                                                                   |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `text_delta`                                               | A streamed text chunk                                                                                     |
| `thinking`                                                 | `true` when a turn starts, `false` when it ends                                                           |
| `thinking_delta`                                           | A chunk of reasoning text a provider streamed; never part of the reply                                    |
| `tool_start`, `tool_end`                                   | `IToolState` (`toolName`, `firstArg`, `isRunning`, `result`, …)                                           |
| `complete`, `interrupted`                                  | `IExecutionResult` (`response`, `history`, `toolSummaries`, `contextState`, `usage`)                      |
| `error`                                                    | `Error`                                                                                                   |
| `context_update`                                           | `IContextWindowState` (token usage)                                                                       |
| `compact`                                                  | Compaction trigger and before/after context state                                                         |
| `permission_request`, `ask_request`, `prompt_resolved`     | A pending approval or question, and its settlement                                                        |
| `background_task_event`, `background_job_group_event`      | Subagent and background task lifecycle                                                                    |
| `goal_event`, `plan_event`, `branch_event`, `memory_event` | Goal, plan, checkpoint-branch and memory changes                                                          |
| `session_renamed`, `history_cleared`, `status_changed`     | Session state changes                                                                                     |
| `user_message`, `turn_source`                              | The submitted prompt text, and whether the turn came from the user, a wakeup, a peer or an external event |
| `skill_activation`, `execution_workspace_event`            | Skill activation and execution-workspace lifecycle                                                        |
| `context_file_refreshed`, `ui_intent`, `session_switched`  | A refreshed context file, a UI-only intent, and a client moving to another session                        |

### Main methods

- `submit(input, displayInput?, rawInput?, options?)` returns a turn handle (`{ turnId, completed }`).
  `completed` rejects with an error that `isTurnNotRunError()` (from
  `@robota-sdk/agent-interface/session`) recognizes if the queued prompt never ran: replaced by a
  later prompt, dropped from a full queue, or cleared by abort, cancel or shutdown.
- `abort()` stops the running turn and clears the queue; `cancelQueue()` drops queued prompts only.
- `executeCommand(name, args)` runs a command; `listCommands()` lists them.
- `resolvePermission(id, result)` and `resolveAsk(id, response)` answer pending requests.
- `getMessages()`, `getContextState()`, `getStreamingText()`, `getActiveTools()`, `isExecuting()`.
- `compactContext(instructions?)` summarizes the conversation to free context space.
- `setGoal(objective)` pursues an objective over several turns; `setPlan(objective)` and
  `approvePlan()` drive explicit plan mode.
- `getName()` / `setName(name)`, `getSession()` (the underlying `Session`), `shutdown()`. `setName`
  renames the stored record too: it throws `SessionRenameUnavailableError` when that record cannot
  be read here (corrupt, unsupported or locked) and refuses when the session can no longer save its
  record, so a rename never appears to succeed while changing nothing on disk.

In a trusted project, path-like `@file` references in a prompt are read (bounded in size and
recursion), added to the model's input, and recorded in history as a structured event.

## Project access

A `cwd` alone gives the session no access to project content. Project context files
(`AGENTS.md`, `CLAUDE.md`), project settings, memory, checkpoints and stored sessions are reachable
only through a trusted `TWorkspaceProjectAccess` decision that the host obtains from a
`WorkspaceTrustService`. Without one the session is Restricted.

```typescript
import { homedir } from 'node:os';
import { join } from 'node:path';
import { InteractiveSession, getWorkspaceProjectStateStorage } from '@robota-sdk/agent-framework';
import {
  createNodeWorkspaceTrustService,
  createProjectSessionStore,
} from '@robota-sdk/agent-framework/node';
import type { IFrameworkHost } from '@robota-sdk/agent-framework';
import type { IAIProvider } from '@robota-sdk/agent-core';

declare const host: IFrameworkHost;
declare const provider: IAIProvider;
const cwd = process.cwd();

// The host chooses where trust grants are stored and where project state lives
// (directories relative to the project root).
const trust = createNodeWorkspaceTrustService(join(homedir(), '.my-app', 'workspace-trust.json'), {
  sessions: '.my-app/sessions',
  'session-logs': '.my-app/logs',
  memory: '.my-app/memory',
  checkpoints: '.my-app/checkpoints',
});

// inspect() reports the current decision; grant() trusts the project after the user agrees.
const projectAccess = await trust.inspect(cwd);

const sessionStore =
  projectAccess.status === 'trusted'
    ? createProjectSessionStore(
        getWorkspaceProjectStateStorage(projectAccess.authority, 'sessions'),
        getWorkspaceProjectStateStorage(projectAccess.authority, 'session-logs'),
        { sealing: 'plain' }, // every store states how it keeps its records
      )
    : undefined;

const session = new InteractiveSession({
  model: 'your-model-id',
  host,
  cwd,
  provider,
  projectAccess,
  sessionStore,
});
```

Trust is bound to the Git worktree and repository identity. Non-Git paths, a replaced repository,
a revoked grant or a trust-store error all resolve to Restricted, and a revoked authority stops
working immediately. The `cwd` must be the trusted root or inside it. A directory reached through a
symlink (or, on Windows, an 8.3 short name) is accepted on its real path, and the session works in
that real path so project reads resolve inside the root.

**A Node host builds a trusted session** with `createNodeWorkspaceTrustService` from
`@robota-sdk/agent-framework/node`: it composes the Git identity resolver, a persistent grant store
and `createNodeWorkspaceProjectFiles()`, the stable root-relative file operations (links and
replaced ancestors refused; writes only on Linux, the one platform that can prove them). To compose the
parts yourself, `new WorkspaceTrustService({ identityResolver, store, projectFiles })` requires all
three.

**A host with no file system builds a Restricted session**: it constructs no trust service and passes
`createRestrictedWorkspaceProjectAccess('untrusted', cwd)` as `projectAccess`. That decision carries
no authority, so nothing can read or write the project. A host that does keep project files supplies
its own `projectFiles` (`IWorkspaceProjectFiles`) to `WorkspaceTrustService`; the service binds them
to each authority it mints, an authority exists only through the service, and a look-alike object is
refused by every `assert*` and `get*` entry point.

## Headless and multi-session runtime

`createAgentRuntime()` holds one configuration (host, provider, `cwd`, project access, command modules,
session store, transports) and creates `InteractiveSession`s from it:

```typescript
import { createAgentRuntime } from '@robota-sdk/agent-framework';
import { AnthropicProvider } from '@robota-sdk/agent-provider/anthropic';

const runtime = createAgentRuntime({
  host,
  cwd: process.cwd(),
  provider: new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY }),
});

// Each call creates a new InteractiveSession that inherits the runtime configuration.
const session = runtime.createSession({ model: 'claude-sonnet-4-6', permissionMode: 'plan' });
```

`createStatelessRuntime({ host, provider, cwd })` is the variant for serverless and embedded hosts: it
keeps no session store, its settings adapter reads nothing and writes nothing, and its sessions start
`bare` (no project context or plugin discovery) unless a session overrides it.

`buildRuntimeSession()` is the one place a session is built from resolved options, and
`startRuntimeHost()` adds transport start/stop and a bounded shutdown on top of it; the CLI's
`<cli-name> --serve` uses both. `SessionPool` keeps several live sessions for a runtime that serves more
than one client; each client holds a binding as a driver (`'drive'`) or an observer (`'observe'`),
and a binding's `isLastDriver()` is true only for a driver with no other driver on its session.
Headless output is available through `createHeadlessRunner` and
`createHeadlessTransport`, and `createProgrammaticAgent` drives a session from code. The headless pieces
own no streams: each takes a required `output` (`{ stdout, stderr }`, anything with `write(text)`), and a
Node process passes `process.stdout` and `process.stderr`.

## Permissions

Every tool call is decided by `evaluatePermission` from `@robota-sdk/agent-core`: deny rules first,
then ask rules and the protections that are never auto-approved (such as deleting the workspace or
writing into `.git`), then allow rules (skipped in `bypassPermissions`, which approves everything
that got this far), then what the mode says about the kind of action:

| Mode                | Read-only tools (Read, Glob, Grep) | Edits (Write, Edit) | Commands (Shell, Bash) |
| ------------------- | :--------------------------------: | :-----------------: | :--------------------: |
| `plan`              |                auto                |        deny         |          deny          |
| `default`           |                auto                |         ask         |          ask           |
| `acceptEdits`       |                auto                |        auto         |          ask           |
| `bypassPermissions` |                auto                |        auto         |          auto          |
| `auto`              |                auto                |        auto         |    model classifier    |

A shell command that only reads (such as `ls`, `cat` or `git status`) with every path inside the
workspace counts as read-only. In `auto` mode a model classifier approves or blocks what the mode
leaves open, and after repeated
refusals the session falls back to asking a person. `ask` rules ask even in `bypassPermissions`; in
`plan` mode anything that would change something is refused instead of asked. See the
[permissions and hooks guide](../../content/guide/permissions-and-hooks.md).

## Hooks

Sessions run the hooks configured in settings (or passed by the host) at lifecycle events such as
`PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, `SessionStart`, `SessionEnd`,
`PreCompact`, `SubagentStart` and `PreModelCall`. Only `PreToolUse` can block. The full list, input
fields and blocking rules are in the [hook event catalog](../agent-core/docs/HOOK-CATALOG.md).

This package adds two hook executors to the `command` and `http` executors from `agent-core`:

| Executor         | Hook type | What it does                                                                      |
| ---------------- | --------- | --------------------------------------------------------------------------------- |
| `PromptExecutor` | `prompt`  | Asks a model (from a provider factory you supply) for an `{ ok, reason }` verdict |
| `AgentExecutor`  | `agent`   | Runs a subagent session (from a session factory you supply) for a verdict         |

## Commands

The framework owns the command infrastructure: `SystemCommandExecutor`, `CommandRegistry`, command
sources (`BuiltinCommandSource`, `SkillCommandSource`, `PluginCommandSource`) and the common APIs
command modules use. It does not own the user-visible built-in commands; those are command modules
from `@robota-sdk/agent-product/command` that the host composes. Command names are slash-free (`help`,
`compact`); a UI renders them as `/help`, `/compact`.

A command module is a plain object:

```typescript
import { InteractiveSession } from '@robota-sdk/agent-framework';
import type { ICommandModule, IFrameworkHost } from '@robota-sdk/agent-framework';
import type { IAIProvider } from '@robota-sdk/agent-core';

declare const host: IFrameworkHost;
declare const provider: IAIProvider;

const statusModule: ICommandModule = {
  name: 'status',
  systemCommands: [
    {
      name: 'status',
      description: 'Show agent status',
      execute: (context, args) => ({ message: `OK ${args}`, success: true }),
    },
  ],
};

const session = new InteractiveSession({
  model: 'your-model-id',
  host,
  cwd: process.cwd(),
  provider,
  commandModules: [statusModule],
});
const result = await session.executeCommand('status', '');
console.log(result?.message);
```

Skills are discovered only from the contribution sources and roots the host passes. A model can run
a model-invocable command through a projected tool named `command_<name>` by default;
`modelCommandToolPrefix` changes the prefix.

## Subagents

- `IAgentDefinition` describes a reusable agent: `name`, `description`, `systemPrompt`, and
  optionally `model`, `effort`, `role`, `maxTurns`, `tools` and `disallowedTools`.
- `BUILT_IN_AGENTS` holds `general-purpose`, `Explore` and `Plan`; `Explore` and `Plan` cannot use
  `Write` or `Edit`.
- Custom definitions come from `agentDefinitions` or from the host-supplied `agentDefinitionRoots`.
  The CLI chooses which directories those are.
- `createAgentTool()` gives the model an `Agent` tool that starts subagents, including several in
  parallel through its `jobs` argument. Subagents run as background tasks managed by
  `@robota-sdk/agent-executor`; `createSubagentSession()` builds the child session from the
  parent's resolved configuration.
- `runSequential`, `runParallel`, `runHandoff`, `runHierarchical` and `runGroupChat` run multi-agent
  orchestration patterns over the contracts in `agent-core`. `runGroupChat` is a facade over
  `@robota-sdk/agent-roundtable`'s `Roundtable`: the core runs the only turn loop, one participant per
  step id, and callers use the neutral contract (`IGroupChatOrchestrationSpec`, `SelectNextStep`).

## Sandbox execution

A session can run its commands and file tools in a sandbox through a provider-neutral
`ISandboxClient` from `@robota-sdk/agent-tools`. `E2BSandboxClient` adapts an E2B sandbox that your
application creates; `@robota-sdk/agent-framework` does not depend on E2B.

```typescript
import { InteractiveSession } from '@robota-sdk/agent-framework';
import { E2BSandboxClient } from '@robota-sdk/agent-tools';
import type { IFrameworkHost } from '@robota-sdk/agent-framework';
import type { IAIProvider } from '@robota-sdk/agent-core';
import type { IE2BSandboxAdapter, IWorkspaceManifest } from '@robota-sdk/agent-tools';

declare const host: IFrameworkHost;
declare const provider: IAIProvider;
declare const sandbox: IE2BSandboxAdapter; // e.g. `await Sandbox.create()` from the `e2b` package

const workspaceManifest: IWorkspaceManifest = {
  entries: {
    'task.md': { type: 'file', content: 'Review this repository.\n' },
    repo: { type: 'gitRepo', url: 'https://github.com/example/project.git', ref: 'main' },
    output: { type: 'dir' },
  },
};

const session = new InteractiveSession({
  model: 'your-model-id',
  host,
  cwd: process.cwd(),
  provider,
  sandboxClient: new E2BSandboxClient({ sandbox }),
  workspaceManifest,
});
```

The manifest is applied once before the session starts. With a `sessionStore` and a sandbox client
that supports snapshots, `shutdown()` stores the sandbox snapshot ID, and resuming the session
(without forking) restores the sandbox before the saved messages are replayed.

## More capabilities

| Capability                  | Exports                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Model fallback              | `FallbackProvider`, `resolveModelFallbackChain`, `applyModelFallback`                                                   |
| Advisor (second-model tool) | `AdvisorController`, `createAdvisorTool`                                                                                |
| Edit checkpoints and rewind | `IEditCheckpointStore`, `wrapEditCheckpointTools`; `/node`: `EditCheckpointStore`, `createDirectoryEditCheckpointState` |
| Reversible execution        | `evaluateReversibleToolSafety`, `wrapReversibleExecutionTools` (session option `reversibleExecution`)                   |
| Project and user memory     | `ProjectMemoryStore`, `WorkspaceMemoryStore`, `SemanticMemoryStore`, `listUserLocalMemoryItems`                         |
| Evals                       | `defineEval`, `runEval`, `createSessionRunFn`, matchers such as `exactMatch` and `usedTool`                             |
| Bundle plugins              | `BundlePluginLoader`, `BundlePluginInstaller`, `MarketplaceClient`                                                      |
| Settings                    | `inspectSettingsLayers`, `createWorkspaceProjectSettingsStore`, `applyAppearanceSettings`                               |
| Self-hosting verification   | `planSelfHostingVerification`, `transitionSelfHostingLoop`                                                              |

The plugin classes (`BundlePluginLoader`, `BundlePluginInstaller`, `MarketplaceClient`,
`NodeHostPluginSettingsStore`) and the user-local memory and storage functions take the file system
as a required parameter (`fs`, `fsAsync`) and have no default; on Node pass `NodeFileSystem` or
`NodeFileSystemAsync` from `@robota-sdk/agent-framework/node`, which also exports `loadOrgPolicy` and
`checkNodeHostSettingsFile`. A plugin registry record refused as outside the plugin root is reported
through the `onWarning` option, or the library logger when there is none.

Bundle plugins use the Claude Code plugin layout: a directory with `.claude-plugin/plugin.json`
(`name` is required; `version` and `description` are optional) that can contribute skills,
commands, hooks, MCP server configuration and agent definitions. The loader selects the source
recorded in `installed_plugins.json`, validates its cache location and refuses invalid or missing
selected sources. Without a registry, a single cached revision is supported; multiple revisions
require an explicit installation record and are reported as `revision-unselected`. Cache directory
sorting never selects an execution source. Missing manifest versions remain absent. Enablement
checks both the installed identity and the manifest name, so renaming a manifest cannot bypass a
disabled installation. MCP dispatch revalidates this selection; other component lifetimes remain
owned by their host execution surfaces.

The loader also exposes a versioned `IContributionDescriptor` on each loaded bundle. It binds
installed identity, cache revision and source location to namespaced contributions and required
host capabilities without importing contributor code or exposing MCP credential values. A
supported declaration still requires host admission. Agent names without execution definitions
are unavailable; unconsumed custom component paths and invalid transports carry compatibility
diagnostics. The descriptor records host ownership of active-call policy; it does not establish
live retirement behavior for every component kind.

The documented MCP declaration subset supports `mcpServers` as a plugin-relative `./` JSON path,
an inline server map, or an ordered array of either. The default `.mcp.json` is read first; later
declarations replace whole server entries, with each winning entry retaining its declaring file.
Paths are checked against the selected installed revision, including symlinks. Unsupported paths
and malformed declarations produce value-free compatibility codes. Binary MCP bundles are not
supported by this adapter. See the [foreign manifest reference](https://code.claude.com/docs/en/plugins-reference).

CLI and app startup route these definitions through the existing `plugin` MCP source tier, with
`plugin-name:server-name` identities, ordinary precedence, workspace trust, approval and host stdio
authority. Inspection never connects. `${CLAUDE_PLUGIN_ROOT}` resolves to the selected plugin root;
other environment materialization remains owned by the MCP definition layer. Startup honors the
current disable overlay. Before each MCP call the host rereads enablement and the selected source;
disable, uninstall, source replacement or changed trust refuses new dispatch. Already dispatched
calls settle with their real outcomes. Fresh startup reuses durable approvals only when their
source identity and trust still match; a new revision cannot silently replace an in-flight tool.

## Settings

Settings are JSON files merged in the order the host gives them, later layers winning.
`$ENV:NAME` values in provider credentials are replaced with that variable from the environment the host passes (`env` on the provider helpers, `host.env` for a session); with none, every reference reads as unset and the provider's credential error is the answer. The configured
CLI reads `$PRODUCT_USER_STATE_DIR/settings.json`, `~/.claude/settings.json`, `$PRODUCT_PROJECT_STATE_DIR/settings.json`,
`$PRODUCT_PROJECT_STATE_DIR/settings.local.json`, `.claude/settings.json` and `.claude/settings.local.json`, in that
order; project files are read only in a trusted project.

```json
{
  "currentProvider": "anthropic",
  "providers": {
    "anthropic": {
      "type": "anthropic",
      "model": "claude-sonnet-4-6",
      "apiKey": "$ENV:ANTHROPIC_API_KEY"
    }
  },
  "permissions": {
    "allow": ["Bash(pnpm *)"],
    "deny": ["Bash(rm -rf *)"]
  }
}
```

`currentProvider` selects the active entry in `providers`. Other keys include `hooks`, `env`,
`language`, `preset`, `autoCompactThreshold`, `sandbox` and `enabledPlugins`.

A settings layer reaches the framework as an `IHostSettingsSource` (`read()` returns the text, or
`undefined` when the document does not exist and throws when it exists but cannot be read), a trusted
project's layers come from `createWorkspaceProjectSettingsSources`, and a command that writes takes an
`ISettingsDocumentStore` (`read()` and `write()`), as `applyStatusLineSettings` and
`applyAppearanceSettings` do. Neither opens a path, so a host with no file system passes sources and
stores over its own storage. The file-backed ones are on `@robota-sdk/agent-framework/node`:
`createNodeHostSettingsSource(scope, path)`, `createNodeHostSettingsStore(scope, path)` (written
owner-only), `readSettings`, `writeSettings`, `updateModelInSettings`, `deleteSettings` and
`resetUserConfig`. Plugin enablement is the one consumer that works on the file itself: it takes the
user source's `path` and reads and writes it through an `IFileSystem`, so a user source with no `path`
enables no plugins.

Contribution roots follow the same split. `createContributionSourcesForProjectAccess(access,
userSources)` adds the user sources you built to the trusted project's; on Node build them with
`createDefaultUserContributionSources(home)` or `createNodeHostContributionSource(root)` from
`/node`. `TransportRegistry` takes an `ITransportSettingsRepository`:
`createFileTransportSettingsRepository(path)` from `/node`, or
`createMemoryTransportSettingsRepository()` on the main entry. `readPackageVersion(import.meta.url)`
is also on `/node`.

## Dependencies

| Package                                                                                                             | Used for                                                                           |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `@robota-sdk/agent-core`                                                                                            | Agent engine, provider contract, permissions, hooks                                |
| `@robota-sdk/agent-session`                                                                                         | `Session`, logging and persistence ports                                           |
| `@robota-sdk/agent-tools`                                                                                           | Tool factories and sandbox clients; the `./defaults` tool set for `./testing` only |
| `@robota-sdk/agent-executor`                                                                                        | Background tasks and subagent managers                                             |
| `@robota-sdk/agent-roundtable`                                                                                      | The turn loop behind `runGroupChat`                                                |
| `@robota-sdk/agent-os`                                                                                              | Bounded, root-relative project file reads (`./file-authority`)                     |
| `@robota-sdk/agent-interface` (the analytics, command, execution, session, session-mobility and transport subpaths) | Shared contracts                                                                   |
| `koffi`                                                                                                             | The native binding the `agent-os` file authority loads                             |
| `yaml`, `zod`                                                                                                       | Frontmatter parsing and settings validation                                        |

## Documentation

- [docs/SPEC.md](./docs/SPEC.md) — package contract, boundaries and design decisions
- [SDK guide](../../content/guide/sdk.md) and [Building agents](../../content/guide/building-agents.md)
- [Hook event catalog](../agent-core/docs/HOOK-CATALOG.md)

From `packages/agent-framework` in the repository, `pnpm scenario:verify` runs the offline
examples (no provider credentials needed).

## License

This package is dual-licensed under the [GNU AGPL-3.0](../../LICENSE) or a [commercial license](../../COMMERCIAL.md). See [LICENSING.md](../../LICENSING.md).
