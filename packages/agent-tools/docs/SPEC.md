# Tools Specification

## Purpose

Owns the tool factory constructors, tool result types, sandbox execution ports, and sandbox
workspace manifest contracts for the Robota SDK: ergonomic tool-construction factories that build
`@robota-sdk/agent-core`'s `FunctionTool`, plus a set of built-in CLI tools (shell, bash, read,
write, edit, glob, grep, web-fetch, ask-user-question) used by the agent CLI. The Node-only
`./defaults` entry assembles the SDK's own default tool set from them (`createDefaultTools`).

## Boundaries

- Does not own the abstract tool base class or tool interface contracts — those belong to
  `@robota-sdk/agent-core`; this package's factories construct core's `FunctionTool`.
- Does not own permission evaluation or hook execution — tool permission wrapping is performed by
  consumers (e.g. `@robota-sdk/agent-session`).
- Does not own the MCP tool protocol — MCP definitions and tools live in `@robota-sdk/agent-mcp`.
- Provider-agnostic: no provider-specific behavior, and no required provider SDK — provider
  sandbox adapters are structural adapters an application opts into.
- Does not own CLI manifest file parsing — YAML/JSON parsing belongs to the CLI composition layer
  and must converge into this package's workspace manifest contract.
- Owns no host default. The main entry is platform-neutral: it runs in a browser, a Web Worker, Node,
  Deno and Bun. What touches a host (processes, the file system, the network egress policy, the OS
  sandbox) is on `./node`, and a neutral entry takes a host's pieces by injection.
- `./defaults` implements no tool itself: every factory it calls is owned by the other entries of
  this package. It must never import `agent-framework` or any higher layer; the dependency runs the
  other way.
- Does not decide when a session should decline the default tier — that is the caller's decision,
  expressed by passing its own tool set instead. `./defaults` provides no extension point (no
  registry, merge, or override); a caller that wants a different or additional surface composes it
  at the composition root rather than configuring this package.

## Contract

### No host default on the neutral entry

Absent a port, a capability is absent, and the code says so plainly. A workspace manifest reads the
host only through an injected host-files port; without one, a `localFile` or `localDir` entry is
refused before the first entry is applied, so a refused manifest leaves nothing half-built — the
same failure direction as a requested control the applicator cannot enforce. The Node adapter for the
port is on `./node`, and a composition root passes it.

### Built-in tool factories, not shared instances

Built-in tools are exposed only as factories, never as ready-made module-level instances. A
module-level instance would be bound at import time with no containment root, so importing one
could produce a file tool with no path boundary (e.g. a `Read` that could return any host file).
The `cwd` each factory takes is required, so this cannot recur by omission, and construction
refuses rather than silently allows if it somehow does.

### Shell trace context

The foreground shell tool hands its child the call's `TRACEPARENT` only when the call's context
carries one, in a fresh copy of the environment with the ambient `TRACESTATE` removed; the process's
own environment is never modified, so no other child can pick the value up. Without it the child
sees the host process's environment as the composition root left it; keeping the host's own
credentials out of it is the composition root's job, so this package stays neutral about which
variables those are. A sandboxed run receives nothing, since the value would leave the host.

### Path resolution

`Read`, `Write`, and `Edit` declare `filePath` as absolute, but a relative path from the model is
resolved against the tool's own containment root (its `cwd`), never against the process's current
directory, before the containment check and the filesystem call — the same anchoring applies to
`Glob`/`Grep`'s search root. The permission gate is not owned by this package, but the consumer
wrapping the tool must canonicalize the same argument the same way before the gate sees it, so the
path judged is the path opened. `Read` decides containment on the file it opened wherever the
platform can name that file (macOS, Linux), so a path swapped for a link after the check is refused,
not followed; a read an editor carries is checked before the request, since the editor opens the
file itself.

### Write/Edit semantics

- `Write`'s reported byte count is the actual UTF-8 byte length, not the JS string length, which
  differs for multibyte content.
- `Write` and `Edit` replace file content by writing to a temporary file in the same directory and
  renaming it into place; when replacing an existing target, the temp file is given the target's
  existing mode bits first so permission-sensitive files (e.g. executable scripts) keep their
  permissions, and the temp file is cleaned up after a failed write when possible. This keeps
  built-in filesystem mutations provider-agnostic while preventing partially-written targets
  during automated edit/build/verify loops.

### AskUserQuestion

Consumes an injected ask port; a dismissed question cancels the remaining unasked ones in the same
call. Without an ask port (headless), the tool returns a structured "unavailable" result — never a
silent guess and never a thrown error.

### Tool descriptions are a model-facing contract

Built-in tool descriptions are injected verbatim into the consuming agent's context, so they are
governed, not incidental:

- Default text states mechanism only — what the tool does and how its parameters behave — and must
  not carry product- or workflow-specific policy; that belongs to the consuming product's prompt
  layer.
- A default description may reference a sibling tool only by a name this package actually ships,
  and only in a way a differently-assembled tool registry can correct (routing hints are derived
  from the actual registered tool set, not hardcoded).
- A description must not assert a contract the runtime does not enforce.
- Every built-in factory accepts a description override that replaces the default text verbatim,
  so a consumer can supply deployment-specific guidance at its own composition root.

### Deferred tool search

A dedicated always-resident tool loads the schemas of tools withheld under deferred-loading policy;
matches become resident for the rest of the session. Its argument accepts either a free-text query
(matched against name, description, and parameter name/description) or an exact list of names, and
a call supplying neither is refused rather than guessed at. Matching is deterministic and ranked
(exact name, then name, then description, then parameter matches, tie-broken by name), so a given
catalog and query always return the same tools in the same order. An empty match is a normal
result; an unknown name in an explicit list is an error naming the offending entry — the two are
deliberately not the same outcome. The tool itself refuses to run if the runtime has not wired a
deferred-tools catalog into it, rather than silently reporting an empty result for a search that
never happened.

### Default tool set (`./defaults`)

The tools every product session gets when its composition root supplies no tool list of its own.
It holds only tools that need no external service, credential or adapter; a tool that does is built
by the composition root that owns the adapter, so a default tool never fails for a missing key or
silently degrades.

- `cwd` is a required option: it is the execution root every host file tool is contained by. File
  tools routed to a sandbox with its own filesystem hand their paths to that sandbox, where `cwd`
  does not confine them. An editor's file access reaches only the host file tools and searches,
  never the commands, and is not passed when a separate sandbox carries the files. A context-free
  tool construction is the shape of bug this contract exists to prevent.
- `createDefaultTools` is pure and side-effect-free at construction: the same options always
  produce the same tool list, with no registry, no lazy initialization and no I/O. Every call builds
  fresh tools, never the module-level instances.
- Every tool this tier returns is resident (no deferred loading) — the tier is small enough that
  deferring any of it would be a net loss, and it alone satisfies the "at least one resident tool"
  invariant owned by `agent-core` whenever the tier is present. Tool search is not part of this
  tier; session assembly adds it, and only when the assembled set actually contains a deferred tool.
- It throws nothing of its own: it has no runtime validation branch and no I/O. Failures a caller
  sees at use time (e.g. path-containment refusals) come from the tools themselves.
- The tier is a composition leaf, imported only at composition roots. `agent-framework` offers it
  to a session only through its host: the composition root passes `createDefaultTools` to
  `createNodeFrameworkHost`, and the session asks `host.createDefaultTools`. The framework imports
  it nowhere in its runtime code and never re-exports it — a re-export would restore the direct
  dependency that keeping the tier out of the framework removed.

### Extension points

- `createFunctionTool` / `createZodFunctionTool` build custom tools from a plain schema or a Zod
  schema; a Zod object schema marked `passthrough()` is converted so core's validation accepts
  unknown root parameters.
- `ISandboxClient` lets a consumer inject a provider-backed execution plane into sandbox-aware
  built-ins; its optional snapshot/restore methods return and hydrate provider-owned resumable
  workspace references. The E2B structural client requires an explicit, valid command completion and
  withdraws prior worker access while restoring; failed restoration and late responses cannot
  recover the previous worker's authority, and a connector must name the requested worker.
  Provider process termination remains the execution owner's responsibility. When no sandbox client is supplied, tools fall back to host-local
  execution. A client declares whether its filesystem is shared with the host (commands confined
  over the host's files) or separate (a remote or VM filesystem), because that decides where file
  tools may look: on a separate filesystem every file tool goes through the sandbox and the
  host-only enumerators are withheld, so a search can never read one filesystem while an edit
  writes another. Containment sits below the permission gate — deny and ask rules are decided
  before a tool body chooses the host or the sandbox — and the execution root is the file tools'
  containment boundary but only the shell's default directory, never a boundary for commands. A
  shared client that confines a host process in place only rewrites the invocation, so the shell
  tool keeps its own timeouts, cancellation, output limits and process-group kill; a call that times
  out or is aborted settles only once its process group has ended, so a settled call has nothing left
  that writes to the workspace. Foreground host shell groups also terminate after their owner dies,
  including when the owner cannot handle a signal.
- `IEditorFileAccess` lets an editor adapter with stable rooted path authority carry `Read`, `Write`
  and `Edit` on the host, so the agent reads what the editor shows and its writes land in the editor.
  A pathname-only adapter cannot claim that authority and the tools use their stable disk access.
  Each tool
  asks for it at call time, because an editor connects after the tools exist and can go away, and
  uses it only after its own containment check, with the permission gate already decided before any
  tool body; the editor's text gets the same limits and error envelope as the disk's. `Edit` reads
  where `Read` reads and writes where `Write` writes, so it edits the text the model saw. An editor
  is not a sandbox: its files are the host's, a separate sandbox filesystem still carries every file
  tool, and commands never use it. `Glob` and `Grep` still search the disk and say so in their result
  while an editor is attached, because nothing tells them which files it holds unsaved and asking it
  for each result would open a buffer per file.
- The OS sandbox promises only what the OS enforces. Its network boundary is on or off, and off
  closes Unix sockets too, because a per-domain allowlist needs a proxy the OS does not enforce and
  a host daemon's socket is a way out; the model cannot ask to leave it. What it guards is outside
  the workspace plus the workspace's own trust inputs — the repository's `.git` whole (the files in
  it that make git run something are too many to list and keep complete) and the agent, MCP and
  shell configuration at the root: read-only where they exist, moved out of the workspace when the
  command that created one ends where they did not (a mount cannot protect a path that does not
  exist yet, so it is live on the host for that long; moving loses nothing the host wrote
  meanwhile), and never auto-approved while one is a symlink the
  command could redirect. Temporary writes belong to the session, since a shared temporary
  directory can contain unrelated workspaces and programs. Hidden names and their contents stay
  protected from reads, writes and moves even under a write grant. The composition root's own
  hidden paths remain protected across settings changes.
  Everything else in the workspace is the command's to change, as it is the
  file tools'; a nested repository or build script it writes is workspace content, and the sandbox
  does not make running host tools over it safe. While it confines commands, the `Shell` and `Bash`
  descriptions state that confinement as the settings in force at each model request have it, and
  say nothing about a sandbox that is off or cannot run.
- `IWorkspaceManifest` / its applicator declare fresh-session sandbox contents (inline/local files,
  directories, Git clones) through `ISandboxClient`, reading local files through the injected host
  files; provider-specific storage mounts are
  represented in the contract but report an explicit "unsupported" status until an adapter
  supplies native mount capability, rather than failing silently or faking success.

## Error handling

Built-in invocation tools declare their serialized result protocol, so ordinary input, network,
and path failures retain that JSON payload while reporting failure in the execution envelope seen
by callers and surfaces; ordinary custom function values remain domain data regardless of their
shape. Invalid declared results fail explicitly instead of being reported as success.
Grep executes pattern matching outside the caller's event loop; exhaustion, worker failure, and
cancellation are hard execution errors surfaced only after the isolated operation has stopped. Under Bun
that is a second Bun, which runs code named by a configuration file of the directory it starts in, so it
starts where neither another account nor a confined command can put one. A file
read the system has not answered by then is left behind: nothing can take it back, and waiting for it
would let a hung mount outlast both the deadline and the caller.
Read admits host file bytes independent of the requested line slice and bounds formatted output;
budget exhaustion and cancellation are hard errors, while missing and binary files remain ordinary
tool results. Edit admits file content under the same per-operation ceiling as Read/Grep before
running its string operations, and rejects a replacement whose output would exceed it, but reports
either as an ordinary failed tool result rather than a thrown error, consistent with the rest of
Edit's error handling.

## Design decisions

- The default tier has no plug-in seam: one would recreate library-level authority over a
  product-level tool decision, which keeping the tier out of the framework removed. The one type it
  owns is a parameter object describing what the caller must supply, not a domain concept; every
  type it references is owned and exported by its owner entry instead of being re-exported from
  `./defaults`, so the entry never becomes a second name for someone else's contract.
