# @robota-sdk/agent-provider-native-runtime Specification

## Purpose

A managed-run adapter that drives one pinned, unmodified local native agent runtime under the
host's durable execution journal. The adapter is a private workspace package that the CLI can
bundle, and the user supplies the separately installed runtime and their own subscription.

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
  anything else is refused before the process receives any input and changes nothing. After
  reconstruction, the provider accepts only the host's verified position and the exact private
  native transcript for that binding and provider route. A verified terminal API rejection before
  streamed output or tool activity preserves live continuation once the host records the failure.
  Restart also requires the saved outcome and journal to match the private transcript position. A
  confirmed interruption can retain a partial reply across restart when no tool work was admitted
  and the transcript proves the exact stopped turn.
- The native runtime's only tools are the host's offered tools, reached through an in-process tool
  server. Its built-in tools, settings sources, plugins, skills, subagents and tool search are off,
  and its effective tool inventory must equal the host's mapped tools before the turn may continue.
- Each native call is bound by its native call identity: the permission request, the tool-server
  call and the admitted frame must carry the same identity and arguments, each call is answered
  exactly once, and only after the host settled it.
- The credential is a reference in the provider profile, resolved by the host for this provider
  only. The model service credential is bound to the official API root. A local test destination
  needs an explicit host grant and its own credential reference. The launcher hands the credential
  solely to the native process environment. Host tools, their children and native child programs
  never receive it.
- The native SDK and executable live only in an owner-local install root outside the repository,
  created from this package's committed manifest and lockfile. Before the provider loads anything
  from it, the root must belong to the user and be writable by nobody else, hold exactly that
  manifest, lockfile and bridge module, and record the pinned versions and registry integrity; the
  executable must match the checksum kept in this package. A missing or unverified root is refused
  with the fact, followed by the entry's own words for naming or installing one: the library cannot
  know how a given host installs it.
- The executable is launched inside a process sandbox: it reads nothing under the user's home or
  temporary directory or private product state outside its pinned executable and its own scratch
  directory, writes only that directory, starts no other program, cannot reach the system
  services that hold keychain items, start or script other programs, or hold what the user copied,
  and connects only to the configured network.

## Invariants

- The first violation of any check is latched for the turn: the turn fails even if the native
  runtime later reports success, and the native process is killed at once, so no native model
  request starts after the latch. The host's abort of a healthy turn is not a violation, but it
  loosens nothing: from then on no frame reaches the host, no call is approved or delivered, and
  only messages consistent with stopping the turn are accepted. A turn with no tool activity or
  outstanding host work can wait longer for an exact stop result. A cancellation without verified
  settlement within its deadline remains a violation.
- A refusal that can be decided before a process starts or receives input is decided there: earlier
  conversation in a first turn, a continuation the connection cannot fence, missing credentials, an
  unmappable tool set or an unverified executable. Selecting the provider reports a platform without
  a supported process sandbox before a turn can run.
- Outside a turn, the connection accepts one lifecycle acknowledgement tied to the terminal result
  by command and session identity. Any other message or callback closes the connection.
- A frame naming a tool the host did not offer is refused before any host effect; at most a native
  model request may already have been made.
- The host owns the lifetime of every native process: it releases each connection and sets how many
  stay alive, and a conversation over that number is refused, never made room for by closing
  another. The adapter retains an acknowledged transcript only for a host that authorizes plain
  restart storage. That transcript stays in the owning session's private journal directory so
  deletion removes it with the session. The host seal carries its fingerprint and no credential.

## Non-goals

- Reconstructing native context from host messages, automatically replaying a failed native attempt,
  or persisting native transcripts in sealed mode.
- Provider-hosted capabilities, native compaction, nested native agents, streaming text into host
  history, or any mode the host cannot journal.
- Running where no supported process sandbox exists.

## Design decisions

- **Opt-in adapter, composed by the host.** A local conversation host may offer the adapter when
  the user supplies an install root. The provider profile must reference the user's credential and
  the host selects the adapter without discovering or installing a runtime on the user's behalf.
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
- **Continuation requires native context.** The native runtime holds context the host’s normalized
  history cannot faithfully rebuild. Live turns use the same process under the host’s binding.
  Restart uses the private native transcript at the host’s verified position.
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
