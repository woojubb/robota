# @robota-sdk/agent-provider-native-runtime Specification

## Purpose

A private managed-run provider that drives one pinned, unmodified local native agent runtime under
the host's durable execution journal. The motivating use runs the owner's own subscription on the
owner's machine. The package is never published, never bundled into a published artifact and never
offered to other users.

## Contract

- The provider is a `managed-run` provider: the native runtime owns its model loop, and every
  complete assistant tool frame goes to the host before any of its effects. The host journals the
  frame, applies its own permissions and scheduling, runs the tools and returns only settled
  receipts; the native runtime receives nothing else as a tool result.
- A conversation owns one native process, and its committed turns continue on that same live
  process. A turn the host cancels stops alone: the native runtime is asked to stop it and the
  process stays, what the turn did remains in the conversation, and the next message continues it.
  A later turn is accepted only when the host's binding, the model, the offered tools, the
  system text and the history since the previous prompt all match what the connection recorded;
  anything else is refused before the process receives any input. A different tool set leaves the
  original conversation usable with its unchanged tools, while other mismatches end it.
- The native runtime's only tools are the host's offered tools, reached through an in-process tool
  server. Its built-in tools, settings sources, plugins, skills, subagents, tool search and session
  storage are off, and its effective tool inventory must equal the host's mapped tools before the
  turn may continue.
- Each native call is bound by its native call identity: the permission request, the tool-server
  call and the admitted frame must carry the same identity and arguments, each call is answered
  exactly once, and only after the host settled it.
- The credential is a reference in the provider profile, resolved by the host for this provider
  only. It is handed solely to the native process environment at launch, bound to the configured
  destination; the host process, host tools, their children and the native process's own child
  programs never receive it.
- The native SDK and executable live only in an owner-local install root outside the repository,
  created from this package's committed manifest and lockfile. Before the provider loads anything
  from it, the root must belong to the user and be writable by nobody else, hold exactly that
  manifest, lockfile and bridge module, and record the pinned versions and registry integrity; the
  executable must match the checksum kept in this package. A missing or unverified root is refused
  with the command that installs one.
- The executable is launched inside a process sandbox: it reads nothing under the user's home or
  temporary directory (where other turns keep their scratch directories) but itself and its own
  scratch directory, writes only that directory, starts no other program, cannot reach the system
  services that hold keychain items, start or script other programs, or hold what the user copied,
  and connects only to the configured network.

## Invariants

- The first violation of any check is latched for the turn: the turn fails even if the native
  runtime later reports success, and the native process is killed at once, so no native model
  request starts after the latch. The host's abort of a healthy turn is not a violation, but it
  loosens nothing: from then on no frame reaches the host, no call is approved or delivered, and
  only the messages of a stopped turn are accepted; a cancel the native runtime does not confirm
  as a clean stop, in time, is a violation like any other.
- A refusal that can be decided before a process starts or receives input is decided there: earlier
  conversation in a first turn, a continuation the connection cannot fence, missing credentials, an
  unmappable tool set or an unverified executable. Selecting the provider reports a platform without
  a supported process sandbox before a turn can run.
- A native process that speaks or calls back while no turn is active is in violation: the connection
  closes and nothing continues on it.
- A frame naming a tool the host did not offer is refused before any host effect; at most a native
  model request may already have been made.
- Nothing this provider writes outlives its connection, and no native process outlives the host
  process: each process gets a private scratch directory that is removed when the connection
  closes, and a bounded number of connections stay alive, the least recently used idle one making
  room for a newer conversation.

## Non-goals

- Rebuilding a conversation from the host's history, resuming a native session after its process
  ended, or recovering a native process. A conversation whose process ended (a failure, an unclean
  cancel, a restart) starts anew.
- Provider-hosted capabilities, native compaction, nested native agents, streaming text into host
  history, or any mode the host cannot journal.
- Running where no supported process sandbox exists.

## Design decisions

- **Private package, composed by a local host.** The integration is approved for private, local use
  of the owner's own subscription only, so it lives in a private workspace package that no published
  package depends on. A source-only workspace launcher supplies its provider definition to the CLI
  so the adapter can evolve independently of the product entry point.
- **The runtime is installed outside the workspace.** An owner-local integration must not add its
  cost to every pull request and release: the SDK's per-platform executable is several hundred
  megabytes, and anything in the workspace graph is downloaded by every full install in CI and in
  the release workflows. So the workspace knows the SDK only as types declared here; the SDK is
  installed on the owner's machine into a dedicated root by a package script, with `npm ci` against
  a committed lockfile that pins each package's registry integrity, and loaded from that root at
  run time. The package's tests, type check and lint still run in CI with a scripted runtime; the
  loopback qualification, which needs the real executable, runs only where a root exists.
- **A cancel stops the turn, not the process.** Killing the process on every cancel would lose the
  context the conversation holds, and the host already records what the turn did. After a cancel
  the host's binding, not the process, is the authority for what the host recorded: it may lack a
  frame the cancel overtook or hold calls the host settled that the native runtime was told were
  stopped, but it must still contain everything the native runtime was given.
- **Continuation only on the live process.** The native runtime holds context the host's normalized
  history cannot faithfully rebuild, so a conversation continues only while the same process holds
  it, fenced by the host's connection binding; once the process is gone the host history cannot
  stand in for it.
- **Identity over order.** Calls are matched by the native call identity the executable sends with
  each in-process tool call, not by name or position. That identity is an observed property of the
  pinned executable rather than a documented guarantee, so its absence fails the turn.
- **Approval held to the end of the frame.** The executable asks for permission as soon as a call's
  block ends; holding every approval until the whole frame is known lets the host admit the complete
  frame, as its scheduling policy requires, before any effect.
- **Host latch independent of the native result.** The native runtime can report success after a
  failed permission or tool call, so the provider keeps its own record and decides the outcome.
- **Checksum kept here as well as in the vendor manifest.** A manifest and executable replaced
  together in an installed tree must still fail verification.
