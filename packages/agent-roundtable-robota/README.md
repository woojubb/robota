# @robota-sdk/agent-roundtable-robota

Runs an agent `Session` or a plain `ConversationAgent` as an `@robota-sdk/agent-roundtable` participant,
and an agent as its selector. `agent-roundtable` stays free of both runtimes; this is the only
package that imports `@robota-sdk/agent-core` and `@robota-sdk/agent-session` to bridge them in.

The package root (`runtimeParticipant`, `runtimeSelector`, `meterJournal`, ...) only ever needs
`@robota-sdk/agent-core`. `sessionParticipant`, which needs `@robota-sdk/agent-session` as well, is
exported from the `/session` subpath instead — see below. The root also exports `robotaParticipant`,
`robotaSelector`, `robotaSelectorRegistration`, `RobotaParticipantError` and the `ROBOTA_*_CHECKPOINT_VERSION`
constants, which are aliases of the `runtime*` names.

## Installation

```bash
npm install @robota-sdk/agent-roundtable-robota @robota-sdk/agent-core @robota-sdk/agent-roundtable
# only if you use sessionParticipant from the /session subpath:
npm install @robota-sdk/agent-session
```

`@robota-sdk/agent-roundtable` comes along automatically as a regular dependency of this package, but
the Quick Start below also imports `createRoundtable` and `MemoryConversationStore` from it directly,
so your own project needs it as a direct dependency too — install it explicitly as shown above (under
pnpm's default strict `node_modules` or under Yarn PnP, importing a package your project never
declared fails even though this package's install brought a copy of it in transitively).
`@robota-sdk/agent-core` is a peer dependency, and `@robota-sdk/agent-session` an optional one needed
only by the `/session` subpath. This package runs the `ConversationAgent`/`Session` instances the host
constructs with them, so the host's copies and this package's must be the same install. See "Version
and compatibility" below for the versions it supports.

## Supported environments

The package root (`runtimeParticipant`, `runtimeSelector`, `meterJournal`) is platform-neutral: it imports
no Node built-in and runs wherever `@robota-sdk/agent-core` and `@robota-sdk/agent-roundtable` run. The
`/session` subpath is Node-only (its manifest maps `browser` to `null`): `sessionParticipant` uses
`node:crypto` and the peer `@robota-sdk/agent-session`, which reads and writes the filesystem for
permissions, hooks and persistence. The `/node` subpath
is Node-only too (`browser` is `null`) and needs only Node built-ins and `@robota-sdk/agent-core`: it holds the
file recovery journal below, without agent-session or its native dependency. On Node.js the package requires 22.12 or later, matching
`@robota-sdk/agent-core` and `@robota-sdk/agent-session`.

## Capabilities by participant kind

| Kind                                                                              | Wait continuation                                               | Checkpoint             | Model calls                                                             |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------- |
| `sessionParticipant`                                                              | Yes — a tool call awaiting approval (`robota-session/approval`) | `robota-session/1`     | Metered (`'metered'`); enforced (`'enforced'`) when given `enforcement` |
| `runtimeParticipant`                                                              | No — a suspended execution fails the turn outright              | `robota-agent/1`       | Metered (`'metered'`); enforced (`'enforced'`) when given `enforcement` |
| Custom (write your own `AgentParticipant` against `@robota-sdk/agent-roundtable`) | Whatever you implement                                          | Whatever you implement | Declare `factory.modelCalls` yourself (see note below)                  |

A custom participant needs neither this package nor agent runtime at all — `@robota-sdk/agent-roundtable`'s
own README shows one wrapping plain code. Use `sessionParticipant` when the turn needs tools,
permissions or approval; use `runtimeParticipant` for a model-only agent with no continuation to
manage; write a custom participant for any other runtime.

Leaving a custom factory's `modelCalls` undeclared behaves like `'none'` only while the roundtable has
no model-call limit and no pricing policy. As soon as either is configured, `createRoundtable`
requires every agent factory and the selector to declare `modelCalls` explicitly — `'none'` included —
and throws `RoundtableError('invalid-config', ...)` for any factory that leaves it undeclared, so a
participant nobody metered can never end up silently governed by a limit it never agreed to observe.

A roundtable `budget` is stricter: it admits only callers that declare `'none'` or `'enforced'` (each
call's bound passed to `admitModelCall` before it is dispatched). `sessionParticipant`,
`runtimeParticipant` and `runtimeSelector` declare `'metered'` by default, because they report what a
runtime already reports and cannot declare a bound beforehand, so `createRoundtable` and
`loadRoundtable` refuse a budgeted conversation that uses them with
`RoundtableError('invalid-config', ...)`. Given an `enforcement` option (below) they declare
`'enforced'` and are admitted under a budget; otherwise use them with the call-count limits and
pricing, or write a custom participant that declares bounds.

## Quick start

A minimal, runnable example — no API key or real provider needed. It plugs a `ConversationAgent` instance in as a
participant, runs one turn, and reads the message it published:

```typescript
import { ConversationAgent, type IAIProvider } from '@robota-sdk/agent-core';
import { createRoundtable, MemoryConversationStore } from '@robota-sdk/agent-roundtable';
import { runtimeParticipant } from '@robota-sdk/agent-roundtable-robota';

// A minimal provider so this example runs with no external service or API key.
const provider: IAIProvider = {
  name: 'demo-provider',
  version: '1',
  async chat(messages) {
    const latest = messages.at(-1)?.content ?? '';
    return {
      id: 'demo-1',
      role: 'assistant',
      content: `echo: ${latest}`,
      state: 'complete',
      timestamp: new Date(),
    };
  },
  async generateResponse() {
    return { content: '' };
  },
  supportsTools: () => false,
  validateConfig: () => true,
};

const assistant = runtimeParticipant({
  id: 'assistant',
  runtime: { id: 'demo/conversation-agent', version: '1' },
  createAgent: async () =>
    new ConversationAgent({
      name: 'assistant',
      aiProviders: [provider],
      defaultModel: { provider: provider.name, model: 'demo-model' },
    }),
});

export async function runQuickstart() {
  const room = createRoundtable({
    conversationId: 'quickstart',
    store: new MemoryConversationStore(),
    participants: [assistant],
    limits: { maxTurnsPerRun: 1 },
  });
  const result = await room.run();
  const messages = room.snapshot().messages;
  await room.dispose();
  return { result, messages };
}
```

This exact example is executed by `src/readme-example.test.ts`, so it stays runnable as the package
changes.

More runnable examples, each run end to end by a test with scripted providers (no network, no key):

- Mixed runtimes: an agent, a Session and a hand-written participant, on different providers, in one
  conversation — [`src/examples/mixed-runtimes.ts`](src/examples/mixed-runtimes.ts).
- Selector-driven review, `sessionParticipant` tools and the durable restart each have their own, linked
  from their sections below.

## `sessionParticipant`: a real, permission-gated agent turn

`sessionParticipant` wraps an agent runtime `Session` — the same runtime `agent-cli`/`agent-framework` build
on, with tools, permissions and hooks — as a participant. The host supplies everything Session-specific
through `createSessionOptions`; this package owns turning a shared increment into that Session's input,
metering every provider call it makes, and mapping its one supported wait shape (a tool call awaiting
approval, `robota-session/approval`) onto the roundtable's own wait/resume protocol.

It is imported from the `/session` subpath, not the package root: `sessionParticipant` pulls in
`@robota-sdk/agent-session`, a cost a consumer of `runtimeParticipant`/`runtimeSelector` alone should
never pay. A Node host also passes the session's host ports, as below:

```typescript
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';

import { sessionParticipant } from '@robota-sdk/agent-roundtable-robota/session';
import { createNodeWorkspacePathResolver } from '@robota-sdk/agent-session/node';
import { CommandExecutor, HttpExecutor } from '@robota-sdk/agent-core/node';

const reviewer = sessionParticipant({
  id: 'reviewer',
  runtime: { id: 'product/reviewer', version: '1' },
  createSessionOptions: async () => ({
    cwd: process.cwd(),
    // Required: the hook handlers this host can run (`[]` runs none); the Session has no default.
    hookTypeExecutors: [new CommandExecutor(), new HttpExecutor()],
    homeDirectory: homedir(),
    resolveInWorkspace: createNodeWorkspacePathResolver(process.cwd()),
    canonicalizePath: (path) => realpathSync(path),
    provider /* an IAIProvider the host constructs */,
    tools /* the host's own tools */,
    systemMessage: 'Review the proposal and either approve or ask a question.',
    permissions: { allow: [], deny: [], ask: ['run_command'] },
  }),
});
```

An approval wait comes back from `runTurn`/`resumeTurn` as `{ kind: 'wait', requests }`, one request
per pending tool call, each carrying the exact execution, action and tool-call identifiers Session
itself uses — enough for a host to render what is being asked without exposing anything about the
Session's internals. Answering it and calling `resumeTurn` again continues the same execution; it
never re-sends the turn's original input, and a denied approval completes the turn without the tool's
effect ever running.

A settled turn's `checkpoint()` restores a fresh Session, with the same history, on a later process —
`openSession` rejects a checkpoint built under a different `cwd`. A parked wait's checkpoint has no
history to restore: the session that produced it is still the runtime of record until the wait
resolves, so restoring one still depends on that session — or a durable journal that recorded its
execution — being reachable. The default journal a `sessionParticipant` uses when none is supplied is
shared by session id for the lifetime of the process, which is enough for a `loadRoundtable` reload in
the same process; a host that needs a wait to survive a restart supplies its own durable `journal`.
That default also only ever frees a session's records once its execution settles with no wait parked;
a parked wait whose conversation fails or is simply never resumed keeps its records in memory for the
life of the process. A host that expects abandoned waits supplies its own `journal` to clean those up.

A runnable example, with a free tool, a paid tool the host approves, and a token budget:
[`src/examples/session-tools.ts`](src/examples/session-tools.ts).

### Reconcilable recovery

Passing `recovery: { journal(scope) }` instead of `journal` makes a `sessionParticipant` declare
`recovery: 'reconcilable'`, which a durable conversation requires. `journal(scope)` returns the
`RecoveryJournal` of one conversation and participant: `append(entry)` resolves only once the entry
survives the writer, `read()` returns every entry in append order, and `durability` is `'durable'` only
when that holds. A journal that declares otherwise is refused with `journal-not-durable` before any
session options are built, as are automatic compaction, hooks and in-process prompt handlers
(`recovery-unsupported`), which write, run or wait outside it. Entries are structured-cloneable values, since a journaled message holds a `Date`:
how they reach a disk is the journal's own business, and a journal has one writer per scope. The journal holds the participant's private history (every model request carries its messages, and each turn's end carries a checkpoint of it), so protect it like a session store; it grows with turns times history.

After a restart the roundtable asks the factory what its journal proves about the attempt that was
running. A turn that never began is refunded and started again. A request journaled without a
response is asked again, under a new call id and with its bound kept counted. A journaled final
response completes the turn without a provider call. A turn whose end was journaled is answered from
that, so a lost reply is not a rerun. A tool effect that started without a result is never started
again: the turn parks a `reconciliation` request carrying the effect's identity and parameters, and the
host settles it by answering `{ result }` (the effect completed and produced that value) or `{ error }`
(it did not), which becomes the effect's journaled result before the run continues.

### The file journal

`createFileRecoveryJournals(root)` from `@robota-sdk/agent-roundtable-robota/node` returns a
`SessionRecoveryOptions` backed by files, so a host gets a durable journal without writing one:

```ts
import { createFileRecoveryJournals } from '@robota-sdk/agent-roundtable-robota/node';

sessionParticipant({ /* ... */ recovery: createFileRecoveryJournals('/var/lib/my-host/recovery') });
```

Each scope is one append-only file, `<root>/recovery-journal/<hex(conversationId)>/<hex(participantId)>.jsonl`,
written owner-only (0700 directories, 0600 files). The journal owns the `recovery-journal` directory it
creates under `root`; `root` itself, which may be shared with other files, is never changed. An append
resolves after the line is flushed and, for a new file, so are the directory entries above it. Damage
is refused, never repaired: a partial last line (a write that was cut off), a gap in the numbering, an
unreadable line, or an entry missing the fields its kind is read by fails the next read and append with a
`FileRecoveryJournalError`, and the file stays as it is for you to inspect. Limits:

- One writer per scope. The conversation claim does not fence the journal; two processes appending to
  one scope corrupt it, and the second is refused only when it next reads.
- Windows has no directory flush, so a new file's directory entry is not forced to disk there.
- macOS `fsync` does not flush the drive's own cache, so a power cut can lose the newest acknowledged
  entry; a process crash cannot.
- Entries hold the participant's private history, and the files grow with turns times history; protect
  and prune them like a session store.

A runnable example that stops a durable conversation mid-turn, opens new store and journal instances over
the same directory, reloads it with `loadRoundtable` and finishes without running the completed effect
again: [`src/examples/durable-restart.ts`](src/examples/durable-restart.ts).

## `runtimeParticipant`: a plain agent turn, no continuation

`runtimeParticipant` wraps a plain `ConversationAgent` agent the host already constructed. It metering-wraps every
provider call the same way `sessionParticipant` does, but supports no wait continuation at all: an
agent whose tool suspends execution fails that turn outright rather than parking it. Its checkpoint
(`robota-agent/1`) restores a fresh agent's history at a settled boundary; there is no parked-wait
checkpoint to restore, because there is no wait to restore into.

## `runtimeSelector`: picking the next speaker with an agent

`runtimeSelector` asks an agent to decide who speaks next by calling one decision tool, exactly
once; `agent-roundtable` never has to know that a model made the choice. The agent `createAgent()`
returns must carry no tool of its own — the decision tool is the only one this package ever adds, and
only for the call that needs it — so a decision can only ever have been reached the one way this
package can verify. A decision that never calls the tool, calls it more than once, names an id outside
the conversation's current participants, or names the same participant twice, fails the selection; the
roundtable's own run then fails too, with no retry from inside the selector.

The `runtimeSelector` a call to this function returns is one conversation's selector: its reused agent's
history and tools are private, mutable state a second, overlapping `select()` call on the same instance
would corrupt, so a second such call is rejected outright (`resource-reused`) rather than left to race
the first. Give each conversation its own instance instead of sharing one across conversations.

Every decision is shown the conversation's whole shared transcript, not a bounded window — no context
policy trims a selector's own view the way one trims what a participant receives — so the cost of each
decision grows with the conversation rather than staying flat.

A runnable example, in which a selector sends a draft back to its author until the reviewer approves:
[`src/examples/selector-review.ts`](src/examples/selector-review.ts).

## Rendering a turn's shared increment

Both participants render a turn's `context.messages`, and its `context.summary` when the roundtable's
context policy consumed messages into one — never the participant's own prior output or anything
already delivered to it, which the roundtable core already excludes — into that turn's input text.
The default renderer, `renderSharedIncrement`, quotes every message's content and the summary line by
line so neither can ever be read back as a new message header; a host that wants a different shape for
its runtime's input passes its own `render` function to either participant, and that function then owns
quoting the summary too.

## `meterJournal`: metering a host's own selector or participant

Both `runtimeParticipant` and `runtimeSelector` wrap the `IExecutionJournal` they hand to a `ConversationAgent`
run with `meterJournal`, which is exported so a host writing its own agent runtime-backed selector or
participant gets the same guarantee without reimplementing it:

```typescript
import { meterJournal } from '@robota-sdk/agent-roundtable-robota';

const metered = meterJournal(myInnerJournal, execOptions.services);
await agent.run(prompt, { signal: execOptions.signal, executionJournal: metered });
```

Every `model-request` record is admitted through `services.admitModelCall` before it reaches the
inner journal — a rejected admission stops the call before it is dispatched, and a limit or unbounded-call rejection reaches the run as an `ExecutionRefusedError` carrying its code — and every
`model-failure`/`model-cache-hit` is reported through `services.recordUsage` once
it settles. A call that answered is reported when its `model-charge` record arrives, once its cost is final: the
tokens come from the response's committed usage, and `charge` is the billed or estimated amount in USD
micros, or absent when the cost is unknown (the call then keeps its bound under a cost budget). A `Session`-backed, checkpoint-resumable journal uses `meterRecoverableJournal` from
`@robota-sdk/agent-roundtable-robota/session` instead, which adds a passed-through `read`.

## `settledCallPricing`: storing the charge a call attests

```ts
import { settledCallPricing } from '@robota-sdk/agent-roundtable-robota';

createRoundtable({
  // ...participants, budget: { cost: { currency: 'USD', micros: '5000000' } }
  pricing: settledCallPricing({
    version: 'provider-prices-1',
    bound: (call) => myBoundPrice(call),
  }),
});
```

A pricing policy whose stored cost for a settled call is the `charge` its runtime attested, and none (an
unpriced call, never a free one) when the call attested none. The call's bound is set aside before any charge
exists, so the host prices it through `bound`. A host that pays other rates passes its own `PricePolicy`, which
may ignore the charge.

## Errors

`RuntimeParticipantError` (`unsupported-wait`, `identity-mismatch`, `checkpoint-invalid`,
`journal-missing`, `resource-reused`, `unmetered-caller`, `unbounded-call`, `invalid-config`,
`journal-not-durable`, `recovery-unsupported`, `invalid-response`) is
thrown by a participant's `runTurn`/`resumeTurn`/`openSession`; `invalid-config` is also thrown when a
participant, selector or `meterJournal` wrapper is created with an invalid `enforcement`.
`SelectorDecisionError` (`no-candidates`, `no-decision`, `multiple-decisions`, `invalid-decision`,
`unknown-participant`) is thrown by `runtimeSelector`'s `select`, which also throws
`RuntimeParticipantError('resource-reused')` if one selector instance is asked to decide for two
conversations at the same time, and `RuntimeParticipantError('unmetered-caller')` or
`RuntimeParticipantError('unbounded-call')` for a refused runtime (below).

## Refused callers

A runtime that reaches a provider by a path the turn journal never records, or that carries one
admitted call on to other models, is refused with `RuntimeParticipantError('unmetered-caller')` before
its first provider call, because no limit can count a call it never sees. The refused configurations
are a `Session` with a `permissionClassifier`, a provider that implements `resolveModelRoute` (a
fallback chain, for example), a managed-run provider, and a `prompt` or `agent` hook executor. The
check runs when the lease opens (for `runtimeSelector`, at the start of each `select`), before the
lease is claimed or a `Session` is constructed, so the turn fails before the refused runtime makes any
provider call, and an agent built for the refused open is destroyed. It applies whether or not the conversation has
limits.

A model-backed tool (an advisor, a subagent tool) is not refused, but its inner provider calls are
not journaled: an enforced participant must declare it in `paidTools` (an undeclared tool is
refused), and a metered participant counts only its effect, not those calls. Automatic compaction is
an allowed, metered caller for a metered (not enforced), non-durable participant, journaled under its own execution id.
A durable (`recovery`) participant routes approvals through conversation wait requests and refuses
`ask`, `permissionHandler` and `promptForApproval`, whose in-process wait a restart would lose.

## Enforced model calls

`sessionParticipant`, `runtimeParticipant` and `runtimeSelector` take an optional `enforcement` that
declares the participant `'enforced'`, so a budgeted conversation admits it:

```typescript
sessionParticipant({
  id: 'reviewer',
  runtime: { id: 'product/reviewer', version: '1' },
  enforcement: {
    providerAttempts: 2,
    requestOverheadTokens: 200,
    freeTools: ['read_file'],
    paidTools: { web_summary: { tokens: 4000 }, send_sms: { tokens: 0 } },
  },
  createSessionOptions: async () => ({
    /* ..., maxOutputTokens: 1024, autoCompactThreshold: false */
  }),
});
```

`providerAttempts` (a positive safe integer) and `requestOverheadTokens` (a non-negative safe integer)
have no defaults; `freeTools` names the tools whose effects spend no model tokens, each once, and
`paidTools` maps each tool that may cost money or model tokens to the most tokens one effect may
consume (`0` for a tool that only spends money). No tool may be both free and paid, and a bound is a
non-negative safe integer. An invalid
declaration throws `RuntimeParticipantError('invalid-config')` when the participant is created. A
selector's `enforcement` carries only the first two: its one decision tool is free.

The declaration is the host's word, proven when the lease opens, and every admission repeats the checks.
An enforced runtime is refused with `RuntimeParticipantError('unbounded-call')`, before its first call,
when it has no positive output cap (a `Session`'s `maxOutputTokens`, an agent's `defaultModel.maxTokens`),
when a `Session` may compact its history on its own (set `autoCompactThreshold: false`; a compaction
request carries no output cap), when its provider has hosted web tools enabled, or when a tool is in no
list. At each admission a request is
refused the same way if it has no positive output cap, carries a part that is not text, asks for hosted
web tools, has a bound beyond a safe integer, starts an undeclared tool effect, or arrives as a managed
frame. A cache hit stays admission-free.

The bound each call is admitted with comes from the request about to be sent: the input is the UTF-8
size of its messages, tools, response format and tool choice plus `requestOverheadTokens`, and the
output is its output cap, both times `providerAttempts`. A token costs at least one byte, so the encoded
size is a ceiling on billed input, while the overhead covers text the provider adds and the attempts cover
a client that bills retries inside one call. Cache reads and writes are part of input already, so a host
prices input at the highest input rate it may be charged. When `providerAttempts` is greater than one, usage
the provider attests settles as `partial`, not `reported`, because it may describe only one attempt: the
bound stays counted until the host settles the call with `reconcileUsage`.

A paid tool's effect is admitted before it starts, as a tool effect with the declared token bound, and
a rejection (`budget-limit`, or an effect a cost budget cannot price) means the effect never runs; a
denied approval starts no effect and charges nothing. The effect is settled when its result arrives:
as `reported` with zero tokens for a bound of `0`, otherwise as `unknown` and not final, so the bound
stays counted until the host settles the effect with `reconcileUsage`. Each admission takes a fresh
call id beginning `tool-effect:`, and an enforced runtime refuses a model call that takes that prefix.

## Provider SDK retries

A provider SDK's own automatic retry of a failed request is invisible to this package's metering: a
retried call still admits and reports as one call, because the adapter only ever sees the provider
call boundary agent-core journals, not the transport underneath it. A host that relies on call limits
alone should disable that provider SDK's automatic retries; a host that budgets declares the most it
may bill in `providerAttempts`, and the bound covers them.

## Version and compatibility

This package, `@robota-sdk/agent-roundtable`, `@robota-sdk/agent-core` and `@robota-sdk/agent-session`
are versioned independently. Its `peerDependencies` on the latter two are `workspace:^` in source and
publish as a `^` range of the version each had at publication, so a package manager also accepts a later
release of the same major line; `@robota-sdk/agent-session` is needed only when the host uses the
`/session` subpath, since that peer is optional.

That API version is separate from **checkpoint format compatibility**, which this package owns
independently of any of those three:

- `sessionParticipant`'s checkpoint is versioned `robota-session/1`; `runtimeParticipant`'s is
  `robota-agent/1`. Both decoders reject any other `version` string outright — there is no silent
  best-effort decode of an unrecognized or future format.
- A checkpoint format changes only by minting a new version string (e.g. a hypothetical
  `agent-session/2`), never by changing what `/1` means in place. An API-compatible minor or patch
  release of this package never changes what an existing checkpoint version decodes to.
- Restoring also re-validates identity: `sessionParticipant`'s `openSession` rejects a checkpoint
  built under a different `cwd`, and a parked wait's checkpoint is a receipt, not a substitute for the
  live session (or durable journal) that actually produced it — see "sessionParticipant" above.

A host that persists checkpoints across releases should track the checkpoint `version` string
alongside its own data, the same way `@robota-sdk/agent-roundtable`'s stored conversation state
carries its own `schemaVersion` (see that package's README).

## Borrowed provider lifetime

A host may configure `ConversationAgent` with
`providerOwnership: { [provider.name]: 'borrowed' }`, or return
`providerOwnership: 'borrowed'` from `createSessionOptions`. Releasing either adapter's lease then
destroys its runtime while leaving the provider open for the host to close after all borrowers finish.
The default remains owned. Providers, tools and sessions remain exclusive to one live lease through
teardown, including borrowed providers; reuse is allowed after release finishes. Configure or swap
resources before opening the lease and keep them fixed while it is live.
